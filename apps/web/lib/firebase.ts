import { createOrchClient, toOrchHttpError } from '@orch/api-client'
import { DEFAULT_CLOUD_API_URL } from '@orch/protocol'
import { getApps, initializeApp } from 'firebase/app'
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
  return (process.env.NEXT_PUBLIC_CLOUD_API_URL || DEFAULT_CLOUD_API_URL)
    .trim()
    .replace(/\/+$/, '')
}

const ALLOWED_REDIRECT_URIS = new Set([
  'orch://auth-callback',
  'https://code.orch.live/auth-callback',
  'http://localhost:5173/auth-callback',
])

const E164_REGEX = /^\+[1-9]\d{7,14}$/

export function validateRedirectUri(raw: string | null): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  return ALLOWED_REDIRECT_URIS.has(trimmed) ? trimmed : null
}

export function normalizePhoneE164(raw: string): string | null {
  const compact = raw.trim().replace(/[\s\-()]/g, '')
  return E164_REGEX.test(compact) ? compact : null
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
  refreshToken: string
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
  const refreshToken = user.refreshToken
  if (!refreshToken) {
    throw new Error('Authentication provider did not return a refresh token.')
  }
  return {
    idToken,
    refreshToken,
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
      refreshToken: session.refreshToken,
    },
  })
  if (!res.response.ok || !res.data) {
    throw toOrchHttpError(res.response.status, res.error)
  }
  return res.data.code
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
