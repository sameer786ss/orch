import {
  DEFAULT_CLOUD_API_URL,
  DEFAULT_WEB_APP_URL,
  type DesktopAuthTokens,
} from "@orch/protocol";
import { app, safeStorage, shell } from "electron";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

interface PendingPkce {
  verifier: string;
  state: string;
  createdAt: number;
}

interface AuthTokenPayload {
  idToken: string;
  refreshToken: string;
  expiresIn: number;
  user: DesktopAuthTokens["user"];
}

export class DesktopAuthVault {
  private readonly vaultPath: string;
  private cached: DesktopAuthTokens | null = null;
  private pendingPkce: PendingPkce | null = null;
  private inflightRefresh: Promise<DesktopAuthTokens | null> | null = null;

  constructor(
    readonly cloudApiUrl = process.env.VITE_CLOUD_API_URL?.trim() || DEFAULT_CLOUD_API_URL,
    readonly webAppUrl = process.env.VITE_WEB_APP_URL?.trim() || DEFAULT_WEB_APP_URL,
  ) {
    this.vaultPath = path.join(app.getPath("userData"), "orch-auth.bin");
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

  private async postAuthEndpoint(
    endpointPath: string,
    payload: unknown,
  ): Promise<{ ok: true; tokens: DesktopAuthTokens } | { ok: false; status: number; detail: string }> {
    const resp = await fetch(`${this.cloudApiUrl.replace(/\/+$/, "")}${endpointPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      const detail = await resp.text().catch(() => "");
      return { ok: false, status: resp.status, detail };
    }
    const data = (await resp.json()) as AuthTokenPayload;
    const tokens: DesktopAuthTokens = {
      idToken: data.idToken,
      refreshToken: data.refreshToken,
      expiresAt: Date.now() + (data.expiresIn || 3600) * 1000,
      user: data.user,
    };
    return { ok: true, tokens };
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

    const result = await this.postAuthEndpoint("/v1/auth/exchange", {
      code,
      codeVerifier: verifier,
    });
    if (!result.ok) {
      throw new Error(result.detail || `Auth exchange failed (${result.status})`);
    }
    this.save(result.tokens);
    return result.tokens;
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
    const result = await this.postAuthEndpoint("/v1/auth/refresh", {
      refreshToken: this.cached.refreshToken,
    });
    if (!result.ok) {
      if (result.status === 401 || result.status === 403) {
        this.clear();
      }
      return null;
    }
    this.save(result.tokens);
    return result.tokens;
  }

  save(tokens: DesktopAuthTokens): void {
    this.cached = tokens;
    const raw = JSON.stringify(tokens);
    mkdirSync(path.dirname(this.vaultPath), { recursive: true });
    const bytes = safeStorage.isEncryptionAvailable()
      ? safeStorage.encryptString(raw)
      : Buffer.from(raw, "utf8");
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
    try {
      const buf = readFileSync(this.vaultPath);
      const raw = safeStorage.isEncryptionAvailable()
        ? safeStorage.decryptString(buf)
        : buf.toString("utf8");
      const parsed = JSON.parse(raw) as DesktopAuthTokens;
      return parsed?.idToken && parsed?.refreshToken ? parsed : null;
    } catch {
      return null;
    }
  }
}
