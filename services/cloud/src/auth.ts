import { OrchError, pgAuthHandoffs, pgVerifiedUsers } from "@orch/core";
import { ERROR_CODES, type AuthTokensResponseDto, type AuthUserDto } from "@orch/protocol";
import { eq, lt } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth, type DecodedIdToken } from "firebase-admin/auth";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { CloudConfig } from "./config.ts";

export interface VerifiedUser extends AuthUserDto {
  id: string;
}

const E164_RE = /^\+[1-9]\d{7,14}$/;
const HANDOFF_TTL_MS = 5 * 60 * 1000;
const MAX_VERIFIED_UID_CACHE = 4096;

export class CloudAuthService {
  private readonly verifiedUidCache = new Set<string>();

  constructor(
    private readonly config: CloudConfig,
    private readonly db: PostgresJsDatabase<Record<string, never>>,
  ) {
    if (getApps().length === 0) {
      initializeApp({ projectId: config.vertexProjectId });
    }
  }

  private get auth() {
    return getAuth();
  }

  private hashPhone(phoneE164: string): string {
    return createHash("sha256")
      .update(`orch-phone-v1:${this.config.vertexProjectId}:${phoneE164}`)
      .digest("hex");
  }

  private cacheVerifiedUid(uid: string): void {
    if (this.verifiedUidCache.size >= MAX_VERIFIED_UID_CACHE) {
      const oldest = this.verifiedUidCache.values().next().value;
      if (oldest) this.verifiedUidCache.delete(oldest);
    }
    this.verifiedUidCache.add(uid);
  }

  private async decodeAndValidateToken(rawHeaderOrToken: string): Promise<{
    decoded: DecodedIdToken;
    phoneNumber: string;
  }> {
    const raw = rawHeaderOrToken.replace(/^Bearer\s+/i, "").trim();
    if (!raw) {
      throw OrchError.unauthenticated("Missing Authorization Bearer token");
    }

    let decoded: DecodedIdToken;
    try {
      decoded = await this.auth.verifyIdToken(raw, false);
    } catch {
      throw OrchError.unauthenticated("Invalid or expired Firebase ID token");
    }

    const identities = (decoded.firebase?.identities ?? {}) as Record<string, unknown>;
    const hasGoogle =
      decoded.firebase?.sign_in_provider === "google.com" ||
      Array.isArray(identities["google.com"]);
    if (!hasGoogle) {
      throw OrchError.forbidden(
        "Google sign-in is required to access Orch",
        ERROR_CODES.GOOGLE_ACCOUNT_REQUIRED,
      );
    }

    const rawPhone =
      typeof decoded.phone_number === "string" ? decoded.phone_number.trim() : "";
    if (!E164_RE.test(rawPhone)) {
      throw OrchError.forbidden(
        "Verified phone number is required",
        ERROR_CODES.PHONE_VERIFICATION_REQUIRED,
      );
    }

    return { decoded, phoneNumber: rawPhone };
  }

  private async ensurePhoneUniqueness(uid: string, phoneNumber: string): Promise<void> {
    if (this.verifiedUidCache.has(uid)) return;

    const phoneHash = this.hashPhone(phoneNumber);
    const existing = await this.db
      .select()
      .from(pgVerifiedUsers)
      .where(eq(pgVerifiedUsers.phoneHash, phoneHash))
      .limit(1);

    const row = existing[0];
    if (row && row.firebaseUid !== uid) {
      await this.auth.deleteUser(uid).catch(() => undefined);
      throw OrchError.conflict(
        "This phone number is already linked to another Orch account.",
        ERROR_CODES.PHONE_ALREADY_USED,
      );
    }

    if (!row) {
      await this.db
        .insert(pgVerifiedUsers)
        .values({
          phoneHash,
          firebaseUid: uid,
          createdAt: new Date().toISOString(),
        })
        .onConflictDoNothing();
    }

    this.cacheVerifiedUid(uid);
  }

  async verifyBearerToken(rawHeaderOrToken: string): Promise<VerifiedUser> {
    const { decoded, phoneNumber } = await this.decodeAndValidateToken(rawHeaderOrToken);

    // Fast path: skip Postgres roundtrip once UID has verified custom claim or is in cache
    if (decoded.orch_verified !== true) {
      await this.ensurePhoneUniqueness(decoded.uid, phoneNumber);
    }

    return {
      id: decoded.uid,
      email: typeof decoded.email === "string" ? decoded.email : null,
      displayName: typeof decoded.name === "string" ? decoded.name : null,
      photoUrl: typeof decoded.picture === "string" ? decoded.picture : null,
      phoneNumber,
    };
  }

  async abandonUnverifiedAccount(rawHeaderOrToken: string): Promise<void> {
    const raw = rawHeaderOrToken.replace(/^Bearer\s+/i, "").trim();
    if (!raw) return;
    const decoded = await this.auth.verifyIdToken(raw, false).catch(() => null);
    if (!decoded) return;
    const hasPhone =
      typeof decoded.phone_number === "string" &&
      E164_RE.test(decoded.phone_number.trim());
    if (!hasPhone) {
      await this.auth.deleteUser(decoded.uid).catch(() => undefined);
    }
  }

  async createHandoffCode(
    user: VerifiedUser,
    codeChallenge: string,
    refreshToken: string,
  ): Promise<string> {
    if (!user.phoneNumber) {
      throw OrchError.forbidden(
        "Verified phone number is required",
        ERROR_CODES.PHONE_VERIFICATION_REQUIRED,
      );
    }
    await this.ensurePhoneUniqueness(user.id, user.phoneNumber);
    // Stamp custom claim once at handoff so future ID tokens verify statelessly
    await this.auth
      .setCustomUserClaims(user.id, { orch_verified: true })
      .catch(() => undefined);

    const now = Date.now();
    await this.db
      .delete(pgAuthHandoffs)
      .where(lt(pgAuthHandoffs.expiresAt, new Date(now).toISOString()));
    const code = randomBytes(24).toString("base64url");
    await this.db.insert(pgAuthHandoffs).values({
      code,
      codeChallenge,
      refreshToken,
      expiresAt: new Date(now + HANDOFF_TTL_MS).toISOString(),
      createdAt: new Date(now).toISOString(),
    });
    return code;
  }

  async exchangeHandoffCode(
    code: string,
    codeVerifier: string,
  ): Promise<AuthTokensResponseDto> {
    const rows = await this.db
      .delete(pgAuthHandoffs)
      .where(eq(pgAuthHandoffs.code, code))
      .returning();
    const pending = rows[0];
    if (!pending) {
      throw OrchError.unauthenticated("Invalid or expired authorization code");
    }

    if (Date.now() > Date.parse(pending.expiresAt)) {
      throw OrchError.unauthenticated("Authorization code expired");
    }

    const expected = Buffer.from(pending.codeChallenge, "utf8");
    const actual = Buffer.from(
      createHash("sha256").update(codeVerifier).digest("base64url"),
      "utf8",
    );
    if (
      expected.length !== actual.length ||
      !timingSafeEqual(expected, actual)
    ) {
      throw OrchError.unauthenticated("Invalid PKCE code verifier");
    }

    return this.refreshIdToken(pending.refreshToken);
  }

  async refreshIdToken(refreshToken: string): Promise<AuthTokensResponseDto> {
    const endpoint = `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(
      this.config.firebaseApiKey,
    )}`;
    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    });
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    if (!resp.ok) {
      throw OrchError.unauthenticated("Refresh token rejected by Firebase");
    }
    const data = (await resp.json()) as {
      id_token?: string;
      refresh_token?: string;
      expires_in?: string;
    };
    if (!data.id_token || !data.refresh_token) {
      throw OrchError.unauthenticated("Incomplete token response from Firebase");
    }
    const verified = await this.verifyBearerToken(data.id_token);
    return {
      idToken: data.id_token,
      refreshToken: data.refresh_token,
      expiresIn: Number.parseInt(data.expires_in || "3600", 10) || 3600,
      user: verified,
    };
  }
}
