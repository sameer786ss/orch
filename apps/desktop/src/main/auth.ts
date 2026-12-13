import { createOrchClient, toOrchHttpError } from "@orch/api-client";
import {
  DEFAULT_CLOUD_API_URL,
  DEFAULT_WEB_APP_URL,
  type AuthUserDto,
  type DesktopAuthTokens,
} from "@orch/protocol";
import * as Sentry from "@sentry/electron/main";
import { app, safeStorage, shell } from "electron";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

interface StoredVaultRecord {
  refreshToken: string;
  idToken: string;
  expiresAt: number;
  user: AuthUserDto;
}

export interface DesktopAuthEvents {
  onTokensChanged?: (tokens: DesktopAuthTokens | null) => void;
  onSignInError?: (message: string) => void;
}

const LOOPBACK_TIMEOUT_MS = 10 * 60 * 1000;

const LOOPBACK_HTML =
  "<!doctype html><html><head><meta charset='utf-8'><title>Orch</title></head>" +
  "<body style='background:#0a0909;color:#e7e5e4;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0'>" +
  "<p>Signed in to Orch. You can close this tab and return to the app.</p></body></html>";

function readFirebaseApiKey(): string {
  const apiKey = process.env.VITE_FIREBASE_API_KEY?.trim() || "";
  if (!apiKey) {
    throw new Error("Missing VITE_FIREBASE_API_KEY for desktop auth");
  }
  return apiKey;
}

function parseExpiresAt(expiresInRaw: string | undefined): number {
  const secs = Number.parseInt(expiresInRaw || "3600", 10);
  const validSecs = Number.isFinite(secs) && secs > 0 ? secs : 3600;
  return Date.now() + validSecs * 1000;
}

async function signInWithCustomTokenRest(
  apiKey: string,
  customToken: string,
): Promise<{ idToken: string; refreshToken: string; expiresAt: number }> {
  const res = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: customToken, returnSecureToken: true }),
    },
  );
  const body = (await res.json()) as {
    idToken?: string;
    refreshToken?: string;
    expiresIn?: string;
    error?: { message?: string };
  };
  if (!res.ok || !body.idToken || !body.refreshToken) {
    throw new Error(body.error?.message || `Firebase sign-in failed (${res.status})`);
  }
  return {
    idToken: body.idToken,
    refreshToken: body.refreshToken,
    expiresAt: parseExpiresAt(body.expiresIn),
  };
}

async function refreshIdTokenRest(
  apiKey: string,
  refreshToken: string,
): Promise<{
  idToken: string;
  refreshToken: string;
  expiresAt: number;
  revoked?: boolean;
}> {
  const res = await fetch(
    `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      }),
    },
  );
  const body = (await res.json()) as {
    id_token?: string;
    refresh_token?: string;
    expires_in?: string;
    error?: { message?: string };
  };
  if (!res.ok || !body.id_token || !body.refresh_token) {
    const code = body.error?.message || "";
    const revoked =
      res.status === 400 &&
      /(INVALID_REFRESH_TOKEN|TOKEN_EXPIRED|USER_DISABLED|USER_NOT_FOUND)/i.test(code);
    const err = new Error(code || `Token refresh failed (${res.status})`) as Error & {
      revoked?: boolean;
    };
    err.revoked = revoked;
    throw err;
  }
  return {
    idToken: body.id_token,
    refreshToken: body.refresh_token,
    expiresAt: parseExpiresAt(body.expires_in),
  };
}

export class DesktopAuthVault {
  private readonly vaultPath: string;
  private readonly apiKey: string;
  private readonly cloudClient: ReturnType<typeof createOrchClient>;
  private readonly readyPromise: Promise<void>;
  private stored: StoredVaultRecord | null = null;
  private inflightRefresh: Promise<DesktopAuthTokens | null> | null = null;
  private loopbackServer: Server | null = null;
  private loopbackTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly events: DesktopAuthEvents = {},
    readonly cloudApiUrl = DEFAULT_CLOUD_API_URL,
    readonly webAppUrl = DEFAULT_WEB_APP_URL,
  ) {
    this.vaultPath = path.join(app.getPath("userData"), "orch-auth.bin");
    this.apiKey = readFirebaseApiKey();
    this.cloudClient = createOrchClient({
      baseUrl: this.cloudApiUrl.replace(/\/+$/, ""),
      getToken: async () => null,
    });

    this.readyPromise = this.loadFromDisk();
  }

  private toTokens(record: StoredVaultRecord | null): DesktopAuthTokens | null {
    if (!record) return null;
    return {
      idToken: record.idToken,
      expiresAt: record.expiresAt,
      user: record.user,
    };
  }

  private async loadFromDisk(): Promise<void> {
    if (!existsSync(this.vaultPath) || !safeStorage.isEncryptionAvailable()) {
      this.stored = null;
      return;
    }
    try {
      const encrypted = readFileSync(this.vaultPath);
      const raw = safeStorage.decryptString(encrypted);
      const parsed = JSON.parse(raw) as Partial<StoredVaultRecord> | null;
      if (
        parsed &&
        typeof parsed.refreshToken === "string" &&
        typeof parsed.idToken === "string" &&
        typeof parsed.expiresAt === "number" &&
        parsed.user
      ) {
        this.stored = parsed as StoredVaultRecord;
      } else {
        this.stored = null;
      }
    } catch {
      this.stored = null;
    }
  }

  private saveToDisk(record: StoredVaultRecord): void {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error("OS credential encryption (safeStorage) is required to persist auth tokens");
    }
    mkdirSync(path.dirname(this.vaultPath), { recursive: true });
    const encrypted = safeStorage.encryptString(JSON.stringify(record));
    writeFileSync(this.vaultPath, encrypted, { mode: 0o600 });
    this.stored = record;
  }

  private deleteDiskVault(): void {
    this.stored = null;
    if (existsSync(this.vaultPath)) {
      try {
        unlinkSync(this.vaultPath);
      } catch {
      }
    }
  }

  async ready(): Promise<void> {
    await this.readyPromise;
  }

  getTokens(): DesktopAuthTokens | null {
    return this.toTokens(this.stored);
  }

  async getValidIdToken(): Promise<string | null> {
    await this.readyPromise;
    if (!this.stored) return null;
    if (this.stored.expiresAt - Date.now() >= 60_000) {
      return this.stored.idToken;
    }
    const refreshed = await this.refresh();
    return refreshed?.idToken ?? null;
  }

  private closeLoopback(): void {
    if (this.loopbackTimer) {
      clearTimeout(this.loopbackTimer);
      this.loopbackTimer = null;
    }
    if (this.loopbackServer) {
      try {
        this.loopbackServer.close();
      } catch {
      }
      this.loopbackServer = null;
    }
  }

  dispose(): void {
    this.closeLoopback();
  }

  async openSignIn(): Promise<void> {
    this.closeLoopback();

    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const state = randomBytes(16).toString("base64url");

    const server = createServer((req, res) => {
      const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
      if (reqUrl.pathname !== "/auth-callback") {
        res.writeHead(404);
        res.end();
        return;
      }

      const errMsg = reqUrl.searchParams.get("error");
      const code = reqUrl.searchParams.get("code")?.trim();
      const returnedState = reqUrl.searchParams.get("state")?.trim();

      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(LOOPBACK_HTML);
      this.closeLoopback();

      void this.completeLoopbackCallback({
        errMsg,
        code,
        returnedState,
        expectedState: state,
        verifier,
      });
    });

    this.loopbackServer = server;

    const port = await new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address() as AddressInfo | null;
        if (!addr) {
          reject(new Error("Loopback server failed to bind"));
          return;
        }
        resolve(addr.port);
      });
    });

    this.loopbackTimer = setTimeout(() => {
      this.closeLoopback();
    }, LOOPBACK_TIMEOUT_MS);
    this.loopbackTimer.unref();

    const redirectUri = `http://127.0.0.1:${port}/auth-callback`;
    const url = new URL("/signin", this.webAppUrl);
    url.searchParams.set("platform", "desktop");
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("state", state);

    await shell.openExternal(url.toString());
  }

  private async completeLoopbackCallback(params: {
    errMsg: string | null;
    code: string | undefined;
    returnedState: string | undefined;
    expectedState: string;
    verifier: string;
  }): Promise<void> {
    try {
      if (params.errMsg) {
        throw new Error(params.errMsg);
      }
      if (!params.code || !params.returnedState || params.returnedState !== params.expectedState) {
        throw new Error("Invalid authentication callback state");
      }

      const { data, error, response } = await this.cloudClient.POST("/v1/auth/exchange", {
        body: { code: params.code, codeVerifier: params.verifier },
      });
      if (error || !data) {
        throw toOrchHttpError(response.status, error);
      }

      const session = await signInWithCustomTokenRest(this.apiKey, data.customToken);
      const next: StoredVaultRecord = {
        refreshToken: session.refreshToken,
        idToken: session.idToken,
        expiresAt: session.expiresAt,
        user: data.user,
      };
      this.saveToDisk(next);
      this.events.onTokensChanged?.(this.toTokens(next));
    } catch (err) {
      const message = err instanceof Error ? err.message : "Sign-in failed";
      Sentry.withScope((scope) => {
        scope.setTag("orch.area", "auth");
        scope.setTag("orch.action", "loopback_callback");
        Sentry.captureException(err instanceof Error ? err : new Error(message));
      });
      this.events.onSignInError?.(message);
    }
  }

  async refresh(force = false): Promise<DesktopAuthTokens | null> {
    await this.readyPromise;
    const current = this.stored;
    if (!current) return null;
    if (!force && current.expiresAt - Date.now() >= 60_000) {
      return this.toTokens(current);
    }
    if (this.inflightRefresh) {
      return this.inflightRefresh;
    }
    const run = (async (): Promise<DesktopAuthTokens | null> => {
      try {
        const refreshed = await refreshIdTokenRest(this.apiKey, current.refreshToken);
        const next: StoredVaultRecord = {
          refreshToken: refreshed.refreshToken,
          idToken: refreshed.idToken,
          expiresAt: refreshed.expiresAt,
          user: current.user,
        };
        this.saveToDisk(next);
        const tokens = this.toTokens(next);
        this.events.onTokensChanged?.(tokens);
        return tokens;
      } catch (err) {
        const revoked = Boolean((err as { revoked?: boolean } | null)?.revoked);
        if (revoked) {
          this.deleteDiskVault();
          this.events.onTokensChanged?.(null);
          return null;
        }
        Sentry.withScope((scope) => {
          scope.setTag("orch.area", "auth");
          scope.setTag("orch.action", "firebase_get_id_token");
          Sentry.captureException(err instanceof Error ? err : new Error(String(err)));
        });
        return this.toTokens(this.stored);
      }
    })().finally(() => {
      if (this.inflightRefresh === run) {
        this.inflightRefresh = null;
      }
    });
    this.inflightRefresh = run;
    return run;
  }

  async clear(): Promise<void> {
    this.closeLoopback();
    this.deleteDiskVault();
  }
}
