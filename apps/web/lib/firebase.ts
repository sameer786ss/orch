import { createOrchClient, toOrchHttpError } from '@orch/api-client'
import { DEFAULT_CLOUD_API_URL } from '@orch/protocol'
import { getApps, initializeApp } from 'firebase/app'
import { parsePhoneNumberFromString, type CountryCode } from 'libphonenumber-js'
import {
  GoogleAuthProvider,
  RecaptchaVerifier,
  deleteUser,
  getAuth,
  getRedirectResult,
  linkWithPhoneNumber,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type ConfirmationResult,
  type User,
} from 'firebase/auth'

export function getCloudApiUrl(): string {
  return DEFAULT_CLOUD_API_URL
}

const ANDROID_CALLBACK_URI = 'https://orch.live/auth/android-callback'

export function validateRedirectUri(
  raw: string | null,
  platform: 'web' | 'desktop' | 'mobile',
): string | null {
  if (platform === 'web') return null
  if (!raw) return null
  const trimmed = raw.trim()
  if (platform === 'mobile') {
    return trimmed === ANDROID_CALLBACK_URI ? trimmed : null
  }
  try {
    const parsed = new URL(trimmed)
    const port = Number.parseInt(parsed.port, 10)
    if (
      parsed.protocol === 'http:' &&
      parsed.hostname === '127.0.0.1' &&
      Number.isInteger(port) &&
      port >= 1024 &&
      port <= 65535 &&
      parsed.pathname === '/auth-callback' &&
      !parsed.search &&
      !parsed.hash
    ) {
      return parsed.toString()
    }
  } catch {
  }
  return null
}

export function normalizePhoneE164(raw: string, countryIso?: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const parsed = parsePhoneNumberFromString(
    trimmed,
    countryIso ? (countryIso.toUpperCase() as CountryCode) : undefined,
  )
  return parsed?.isValid() ? parsed.number : null
}

function resolveAuthDomain(): string {
  const configured = process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN!.trim()
  if (
    typeof window !== 'undefined' &&
    window.location.protocol === 'https:' &&
    window.location.hostname === 'orch.live'
  ) {
    return window.location.host
  }
  return configured
}

function getFirebaseAuth() {
  const app =
    getApps()[0] ??
    initializeApp({
      apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY!.trim(),
      authDomain: resolveAuthDomain(),
      projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID!.trim(),
      appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID!.trim(),
    })
  return getAuth(app)
}

export interface SignedInSession {
  idToken: string
  user: {
    id: string
    email: string | null
    displayName: string | null
    photoUrl: string | null
  }
}

export interface GoogleSignInResult {
  user: User
  hasLinkedPhone: boolean
}

function createGoogleProvider(): GoogleAuthProvider {
  const provider = new GoogleAuthProvider()
  provider.setCustomParameters({ prompt: 'select_account' })
  return provider
}

function toGoogleSignInResult(user: User): GoogleSignInResult {
  const hasLinkedPhone = Boolean(user.phoneNumber && normalizePhoneE164(user.phoneNumber))
  return { user, hasLinkedPhone }
}

export async function signInWithGoogleUser(): Promise<GoogleSignInResult> {
  const auth = getFirebaseAuth()
  const cred = await signInWithPopup(auth, createGoogleProvider())
  return toGoogleSignInResult(cred.user)
}

let redirectResultPromise: Promise<GoogleSignInResult | null> | null = null

export async function signInWithGoogleRedirect(): Promise<void> {
  redirectResultPromise = null
  const auth = getFirebaseAuth()
  await signInWithRedirect(auth, createGoogleProvider())
}

export function consumeGoogleRedirectResult(): Promise<GoogleSignInResult | null> {
  if (!redirectResultPromise) {
    const auth = getFirebaseAuth()
    redirectResultPromise = getRedirectResult(auth).then((cred) =>
      cred?.user ? toGoogleSignInResult(cred.user) : null,
    )
  }
  return redirectResultPromise
}

export function createPhoneRecaptcha(container: HTMLElement): RecaptchaVerifier {
  const auth = getFirebaseAuth()
  return new RecaptchaVerifier(auth, container, {
    size: 'invisible',
  })
}

export async function sendPhoneLinkCode(
  user: User,
  phoneE164: string,
  verifier: RecaptchaVerifier,
): Promise<ConfirmationResult> {
  return linkWithPhoneNumber(user, phoneE164, verifier)
}

export async function confirmPhoneLinkCode(
  confirmation: ConfirmationResult,
  code: string,
): Promise<User> {
  const cred = await confirmation.confirm(code.trim())
  return cred.user
}

export async function buildSignedInSession(user: User): Promise<SignedInSession> {
  if (!user.phoneNumber || !normalizePhoneE164(user.phoneNumber)) {
    throw new Error('Phone verification is required to complete sign-in.')
  }
  const idToken = await user.getIdToken(true)
  return {
    idToken,
    user: {
      id: user.uid,
      email: user.email ?? null,
      displayName: user.displayName ?? null,
      photoUrl: user.photoURL ?? null,
    },
  }
}

export async function deleteUnverifiedUser(user: User): Promise<void> {
  const auth = getFirebaseAuth()
  try {
    await deleteUser(user)
  } finally {
    await signOut(auth).catch(() => undefined)
  }
}

export async function signOutFirebase(): Promise<void> {
  const auth = getFirebaseAuth()
  await signOut(auth).catch(() => undefined)
}

export function abandonUnverifiedUserKeepalive(idToken: string): void {
  if (!idToken) return
  void fetch(`${getCloudApiUrl()}/v1/auth/abandon`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
    keepalive: true,
  }).catch(() => undefined)
}

export async function createAuthHandoff(
  session: SignedInSession,
  codeChallenge: string,
): Promise<string> {
  const client = createOrchClient({
    baseUrl: getCloudApiUrl(),
    getToken: () => session.idToken,
  })
  const res = await client.POST('/v1/auth/handoff', {
    body: {
      codeChallenge,
    },
  })
  if (!res.response.ok || !res.data) {
    throw toOrchHttpError(res.response.status, res.error)
  }
  return res.data.code
}

export async function createWebAuthSession(session: SignedInSession): Promise<void> {
  const client = createOrchClient({
    baseUrl: getCloudApiUrl(),
    getToken: () => session.idToken,
    credentials: 'include',
  })
  const res = await client.POST('/v1/auth/session')
  if (!res.response.ok || !res.data) {
    throw toOrchHttpError(res.response.status, res.error)
  }
}

function getFirebaseErrorCode(err: unknown): string | null {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const code = (err as { code?: unknown }).code
    if (typeof code === 'string') return code
  }
  return null
}

export function isCredentialAlreadyInUse(err: unknown): boolean {
  const code = getFirebaseErrorCode(err)
  return (
    code === 'auth/credential-already-in-use' ||
    code === 'auth/account-exists-with-different-credential'
  )
}

export function formatAuthError(err: unknown): string {
  switch (getFirebaseErrorCode(err)) {
    case 'auth/credential-already-in-use':
    case 'auth/account-exists-with-different-credential':
      return 'This phone number is already linked to another Orch account. Please sign in with your original Google account.'
    case 'auth/invalid-phone-number':
      return 'Enter a valid phone number for the selected country.'
    case 'auth/missing-phone-number':
      return 'Enter your phone number to continue.'
    case 'auth/invalid-verification-code':
      return 'Invalid verification code. Check the 6-digit SMS code and try again.'
    case 'auth/code-expired':
      return 'Verification code expired. Request a new code.'
    case 'auth/too-many-requests':
      return 'Too many verification attempts. Please wait a moment and try again.'
    case 'auth/quota-exceeded':
      return 'SMS verification quota reached. Please try again later.'
    case 'auth/captcha-check-failed':
      return 'Verification check failed. Please try again.'
    case 'auth/popup-closed-by-user':
      return 'Google sign-in popup was closed before completing.'
    default:
      return err instanceof Error && err.message.trim()
        ? err.message.trim()
        : 'Unable to complete sign-in.'
  }
}

export type { ConfirmationResult, RecaptchaVerifier, User }
