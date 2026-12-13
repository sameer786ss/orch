import { OrchError, pgAuthHandoffs, pgVerifiedUsers } from "@orch/core";
import { ERROR_CODES, type AuthExchangeResponseDto, type AuthUserDto } from "@orch/protocol";
import { eq, lt } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth, type DecodedIdToken } from "firebase-admin/auth";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { CloudConfig } from "./config.ts";

export interface VerifiedUser extends AuthUserDto {
  id: string;
}

export const SESSION_COOKIE_NAME = "__session";
export const SESSION_COOKIE_DOMAIN = ".orch.live";
const SESSION_COOKIE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
const E164_RE = /^\+[1-9]\d{7,14}$/;
const HANDOFF_TTL_MS = 5 * 60 * 1000;
const MAX_VERIFIED_UID_CACHE = 4096;

export function extractSessionCookie(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    if (name !== SESSION_COOKIE_NAME) continue;
    const rawVal = part.slice(idx + 1).trim();
    if (!rawVal) return null;
    try {
      return decodeURIComponent(rawVal);
    } catch {
      return rawVal;
    }
  }
  return null;
}

export function buildSessionSetCookie(value: string, maxAgeSecs: number): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}`,
    `Domain=${SESSION_COOKIE_DOMAIN}`,
    "Path=/",
    `Max-Age=${maxAgeSecs}`,
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
  ];
  return parts.join("; ");
}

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

  private assertGoogleAndPhone(decoded: DecodedIdToken): string {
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

    return rawPhone;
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

  private async finalizeDecoded(decoded: DecodedIdToken): Promise<VerifiedUser> {
    const phoneNumber = this.assertGoogleAndPhone(decoded);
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

  async verifyBearerToken(rawHeaderOrToken: string): Promise<VerifiedUser> {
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

    return this.finalizeDecoded(decoded);
  }

  async authenticateRequest(headers: {
    authorization?: string;
    cookie?: string;
  }): Promise<VerifiedUser> {
    const authHeader = headers.authorization?.trim() || "";
    if (authHeader) {
      return this.verifyBearerToken(authHeader);
    }

    const sessionCookie = extractSessionCookie(headers.cookie);
    if (!sessionCookie) {
      throw OrchError.unauthenticated("Authentication required");
    }

    let decoded: DecodedIdToken;
    try {
      decoded = await this.auth.verifySessionCookie(sessionCookie, true);
    } catch {
      throw OrchError.unauthenticated("Invalid or expired session");
    }

    return this.finalizeDecoded(decoded);
  }

  async createWebSessionCookie(rawBearerHeader: string): Promise<{
    cookieValue: string;
    maxAgeSecs: number;
    user: VerifiedUser;
  }> {
    const rawIdToken = rawBearerHeader.replace(/^Bearer\s+/i, "").trim();
    if (!rawIdToken) {
      throw OrchError.unauthenticated("Missing Authorization Bearer token");
    }

    const user = await this.verifyBearerToken(rawIdToken);
    if (!user.phoneNumber) {
      throw OrchError.forbidden(
        "Verified phone number is required",
        ERROR_CODES.PHONE_VERIFICATION_REQUIRED,
      );
    }
    await this.ensurePhoneUniqueness(user.id, user.phoneNumber);
    await this.auth
      .setCustomUserClaims(user.id, { orch_verified: true })
      .catch(() => undefined);

    const cookieValue = await this.auth.createSessionCookie(rawIdToken, {
      expiresIn: SESSION_COOKIE_MAX_AGE_MS,
    });

    return {
      cookieValue,
      maxAgeSecs: Math.floor(SESSION_COOKIE_MAX_AGE_MS / 1000),
      user,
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
  ): Promise<string> {
    if (!user.phoneNumber) {
      throw OrchError.forbidden(
        "Verified phone number is required",
        ERROR_CODES.PHONE_VERIFICATION_REQUIRED,
      );
    }
    await this.ensurePhoneUniqueness(user.id, user.phoneNumber);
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
      firebaseUid: user.id,
      expiresAt: new Date(now + HANDOFF_TTL_MS).toISOString(),
      createdAt: new Date(now).toISOString(),
    });
    return code;
  }

  async exchangeHandoffCode(
    code: string,
    codeVerifier: string,
  ): Promise<AuthExchangeResponseDto> {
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

    const record = await this.auth.getUser(pending.firebaseUid);
    const hasGoogle = record.providerData.some((p) => p.providerId === "google.com");
    if (!hasGoogle) {
      throw OrchError.forbidden(
        "Google sign-in is required to access Orch",
        ERROR_CODES.GOOGLE_ACCOUNT_REQUIRED,
      );
    }
    const rawPhone = record.phoneNumber?.trim() || "";
    if (!E164_RE.test(rawPhone)) {
      throw OrchError.forbidden(
        "Verified phone number is required",
        ERROR_CODES.PHONE_VERIFICATION_REQUIRED,
      );
    }

    const customToken = await this.auth.createCustomToken(record.uid, {
      orch_verified: true,
    });

    return {
      customToken,
      user: {
        id: record.uid,
        email: record.email ?? null,
        displayName: record.displayName ?? null,
        photoUrl: record.photoURL ?? null,
        phoneNumber: rawPhone,
      },
    };
  }
}
