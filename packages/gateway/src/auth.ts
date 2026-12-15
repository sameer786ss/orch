import {
  ERROR_CODES,
  OrchError,
  type AuthExchangeResponseDto,
  type AuthUserDto,
} from "@orch/protocol";
import type { CloudGatewayStorage } from "@orch/storage";
import { getApps, initializeApp } from "firebase-admin/app";
import { getAuth, type DecodedIdToken } from "firebase-admin/auth";
import type { Context } from "hono";
import { getCookie } from "hono/cookie";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export interface VerifiedUser extends AuthUserDto {
  id: string;
}

export interface GatewayAuthConfig {
  vertexProjectId: string;
  actionTokenSecret: string;
}

export const SESSION_COOKIE_NAME = "__session";
export const SESSION_COOKIE_DOMAIN = ".orch.live";
const SESSION_COOKIE_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
export const SESSION_COOKIE_MAX_AGE_SECS = Math.floor(SESSION_COOKIE_MAX_AGE_MS / 1000);
const E164_RE = /^\+[1-9]\d{7,14}$/;
const HANDOFF_TTL_MS = 5 * 60 * 1000;
const ACTION_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_VERIFIED_UID_CACHE = 4096;

export const SESSION_COOKIE_OPTIONS = {
  domain: SESSION_COOKIE_DOMAIN,
  path: "/",
  httpOnly: true,
  secure: true,
  sameSite: "Lax" as const,
};

export class CloudAuthService {
  private readonly verifiedUidCache = new Set<string>();

  constructor(
    private readonly config: GatewayAuthConfig,
    private readonly storage: CloudGatewayStorage,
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

  signInteractionActionToken(interactionId: string, userId: string): string {
    const exp = Date.now() + ACTION_TOKEN_TTL_MS;
    const payload = Buffer.from(JSON.stringify({ iid: interactionId, uid: userId, exp })).toString(
      "base64url",
    );
    const sig = createHmac("sha256", this.config.actionTokenSecret)
      .update(payload)
      .digest("base64url");
    return `${payload}.${sig}`;
  }

  verifyInteractionActionToken(interactionId: string, token: string): AuthUserDto | null {
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    const [payload, sig] = parts as [string, string];
    const expected = createHmac("sha256", this.config.actionTokenSecret)
      .update(payload)
      .digest("base64url");
    const a = Buffer.from(sig, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    try {
      const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
        iid?: string;
        uid?: string;
        exp?: number;
      };
      if (
        parsed.iid !== interactionId ||
        typeof parsed.uid !== "string" ||
        typeof parsed.exp !== "number" ||
        Date.now() > parsed.exp
      ) {
        return null;
      }
      return { id: parsed.uid };
    } catch {
      return null;
    }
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
    const existing = await this.storage.getVerifiedUserByPhoneHash(phoneHash);
    if (existing && existing.firebaseUid !== uid) {
      await this.auth.deleteUser(uid).catch(() => undefined);
      throw OrchError.conflict(
        "This phone number is already linked to another Orch account.",
        ERROR_CODES.PHONE_ALREADY_USED,
      );
    }
    if (!existing) {
      await this.storage.insertVerifiedUser(phoneHash, uid);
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

  async authenticateCookieValue(sessionCookie: string | undefined): Promise<VerifiedUser> {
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

  async authenticateHonoContext(c: Context): Promise<VerifiedUser> {
    const authHeader = c.req.header("authorization")?.trim() || "";
    if (authHeader) {
      return this.verifyBearerToken(authHeader);
    }
    return this.authenticateCookieValue(getCookie(c, SESSION_COOKIE_NAME));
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
      maxAgeSecs: SESSION_COOKIE_MAX_AGE_SECS,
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

  async createHandoffCode(user: VerifiedUser, codeChallenge: string): Promise<string> {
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
    await this.storage.cleanupExpiredHandoffs(new Date(now).toISOString());
    const code = randomBytes(24).toString("base64url");
    await this.storage.createAuthHandoff({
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
    const pending = await this.storage.consumeAuthHandoff(code);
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
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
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
