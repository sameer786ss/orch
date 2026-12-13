import { createOrchClient, toOrchHttpError } from "@orch/api-client";
import {
  DEFAULT_CLOUD_API_URL,
  DEFAULT_WEB_APP_URL,
  type AuthTokensResponseDto,
  type DesktopAuthTokens,
} from "@orch/protocol";
import * as Sentry from "@sentry/electron/main";
import { app, safeStorage, shell } from "electron";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

interface PendingPkce {
  verifier: string;
  state: string;
  createdAt: number;
}

function toDesktopTokens(data: AuthTokensResponseDto): DesktopAuthTokens {
  return {
    idToken: data.idToken,
    refreshToken: data.refreshToken,
    expiresAt: Date.now() + (data.expiresIn || 3600) * 1000,
    user: data.user,
  };
}

export class DesktopAuthVault {
  private readonly vaultPath: string;
  private readonly cloudClient: ReturnType<typeof createOrchClient>;
  private cached: DesktopAuthTokens | null = null;
  private pendingPkce: PendingPkce | null = null;
  private inflightRefresh: Promise<DesktopAuthTokens | null> | null = null;

  constructor(
    readonly cloudApiUrl = process.env.VITE_CLOUD_API_URL?.trim() || DEFAULT_CLOUD_API_URL,
    readonly webAppUrl = process.env.VITE_WEB_APP_URL?.trim() || DEFAULT_WEB_APP_URL,
  ) {
    this.vaultPath = path.join(app.getPath("userData"), "orch-auth.bin");
    this.cloudClient = createOrchClient({
      baseUrl: this.cloudApiUrl.replace(/\/+$/, ""),
      getToken: async () => null,
    });
    this.cached = this.loadFromDisk();
  }

  getTokens(): DesktopAuthTokens | null {
    return this.cached;
  }

  async getValidIdToken(): Promise<string | null> {
    if (!this.cached) return null;
    if (this.cached.expiresAt - Date.now() < 60_000) {
      const refreshed = await this.refresh().catch(() => null);
      return refreshed?.idToken ?? null;
    }
    return this.cached.idToken;
  }

  async openSignIn(): Promise<void> {
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = randomBytes(16).toString("base64url");
    this.pendingPkce = { verifier, state, createdAt: Date.now() };

    const url = new URL("/signin", this.webAppUrl);
    url.searchParams.set("platform", "desktop");
    url.searchParams.set("redirect_uri", "orch://auth-callback");
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("state", state);

    await shell.openExternal(url.toString());
  }

  async completeCallback(rawUrl: string): Promise<DesktopAuthTokens> {
    const parsed = new URL(rawUrl);
    const errMsg = parsed.searchParams.get("error");
    if (errMsg) {
      throw new Error(errMsg);
    }
    const code = parsed.searchParams.get("code")?.trim();
    const state = parsed.searchParams.get("state")?.trim();
    if (!code || !state || !this.pendingPkce) {
      throw new Error("Invalid authentication callback state");
    }
    if (state !== this.pendingPkce.state) {
      throw new Error("Authentication callback state mismatch");
    }
    const verifier = this.pendingPkce.verifier;
    this.pendingPkce = null;

    const { data, error, response } = await this.cloudClient.POST("/v1/auth/exchange", {
      body: { code, codeVerifier: verifier },
    });
    if (error || !data) {
      throw toOrchHttpError(response.status, error);
    }
    const tokens = toDesktopTokens(data);
    this.save(tokens);
    return tokens;
  }

  async refresh(): Promise<DesktopAuthTokens | null> {
    if (this.inflightRefresh) {
      return this.inflightRefresh;
    }
    const run = this.performRefresh().finally(() => {
      if (this.inflightRefresh === run) {
        this.inflightRefresh = null;
      }
    });
    this.inflightRefresh = run;
    return run;
  }

  private async performRefresh(): Promise<DesktopAuthTokens | null> {
    if (!this.cached?.refreshToken) return null;
    try {
      const { data, error, response } = await this.cloudClient.POST("/v1/auth/refresh", {
        body: { refreshToken: this.cached.refreshToken },
      });
      if (error || !data) {
        if (response.status === 401 || response.status === 403) {
          this.clear();
        } else {
          Sentry.withScope((scope) => {
            scope.setTag("orch.area", "auth");
            scope.setTag("orch.action", "vault_refresh");
            scope.setTag("http.status_code", String(response.status));
            Sentry.captureException(toOrchHttpError(response.status, error));
          });
        }
        return null;
      }
      const tokens = toDesktopTokens(data);
      this.save(tokens);
      return tokens;
    } catch (err) {
      Sentry.withScope((scope) => {
        scope.setTag("orch.area", "auth");
        scope.setTag("orch.action", "vault_refresh");
        Sentry.captureException(err instanceof Error ? err : new Error(String(err)));
      });
      return null;
    }
  }

  save(tokens: DesktopAuthTokens): void {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error("OS credential encryption (safeStorage) is required to persist auth tokens");
    }
    this.cached = tokens;
    const raw = JSON.stringify(tokens);
    mkdirSync(path.dirname(this.vaultPath), { recursive: true });
    const bytes = safeStorage.encryptString(raw);
    writeFileSync(this.vaultPath, bytes, { mode: 0o600 });
  }

  clear(): void {
    this.cached = null;
    this.pendingPkce = null;
    if (existsSync(this.vaultPath)) {
      try {
        unlinkSync(this.vaultPath);
      } catch {
        // ignore
      }
    }
  }

  private loadFromDisk(): DesktopAuthTokens | null {
    if (!existsSync(this.vaultPath)) return null;
    if (!safeStorage.isEncryptionAvailable()) {
      return null;
    }
    try {
      const buf = readFileSync(this.vaultPath);
      const raw = safeStorage.decryptString(buf);
      const parsed = JSON.parse(raw) as DesktopAuthTokens;
      return parsed?.idToken && parsed?.refreshToken ? parsed : null;
    } catch (err) {
      Sentry.withScope((scope) => {
        scope.setTag("orch.area", "auth");
        scope.setTag("orch.action", "vault_decrypt");
        Sentry.captureException(err instanceof Error ? err : new Error(String(err)));
      });
      return null;
    }
  }
}
