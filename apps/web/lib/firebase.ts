import { getApps, initializeApp } from 'firebase/app'
import {
  GoogleAuthProvider,
  RecaptchaVerifier,
  deleteUser,
  getAuth,
  linkWithPhoneNumber,
  signInWithPopup,
  signOut,
  type ConfirmationResult,
  type User,
} from 'firebase/auth'

function getCloudApiUrl(): string {
  const url = process.env.NEXT_PUBLIC_CLOUD_API_URL?.trim().replace(/\/+$/, '')
  if (!url) {
    throw new Error('Sign-in service is not configured.')
  }
  return url
}

const ALLOWED_REDIRECT_URIS = new Set([
  'orch://auth-callback',
  'https://code.orch.live/auth-callback',
  'http://localhost:5173/auth-callback',
  'http://localhost:1421/auth-callback',
  'http://localhost:1420/auth-callback',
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

function getFirebaseAuth() {
  const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY?.trim()
  const authDomain = process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN?.trim()
  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim()
  const appId = process.env.NEXT_PUBLIC_FIREBASE_APP_ID?.trim()
  if (!apiKey || !authDomain || !projectId) {
    throw new Error('Sign-in configuration is missing.')
  }
  const app = getApps()[0] ?? initializeApp({ apiKey, authDomain, projectId, appId })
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

export async function signInWithGoogleUser(): Promise<GoogleSignInResult> {
  const auth = getFirebaseAuth()
  const provider = new GoogleAuthProvider()
  provider.setCustomParameters({ prompt: 'select_account' })
  const cred = await signInWithPopup(auth, provider)
  const user = cred.user
  const hasLinkedPhone = Boolean(user.phoneNumber && normalizePhoneE164(user.phoneNumber))
  return { user, hasLinkedPhone }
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
  const url = process.env.NEXT_PUBLIC_CLOUD_API_URL?.trim().replace(/\/+$/, '')
  if (!url || !idToken) return
  void fetch(`${url}/v1/auth/abandon`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
    },
    keepalive: true,
  }).catch(() => undefined)
}

function parseCloudErrorMessage(raw: string, status: number): string {
  const trimmed = raw.trim()
  if (trimmed) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: unknown; message?: unknown }
      if (typeof parsed.error === 'string' && parsed.error.trim()) {
        return parsed.error.trim()
      }
      if (typeof parsed.message === 'string' && parsed.message.trim()) {
        return parsed.message.trim()
      }
    } catch {
      return trimmed
    }
  }
  return `Sign-in failed (HTTP ${status})`
}

export async function createAuthHandoff(
  session: SignedInSession,
  codeChallenge: string,
): Promise<string> {
  const resp = await fetch(`${getCloudApiUrl()}/v1/auth/handoff`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${session.idToken}`,
    },
    body: JSON.stringify({
      codeChallenge,
      refreshToken: session.refreshToken,
      user: session.user,
    }),
  })
  if (!resp.ok) {
    const text = await resp.text().catch(() => '')
    throw new Error(parseCloudErrorMessage(text, resp.status))
  }
  const data = (await resp.json()) as { code: string }
  if (!data?.code) {
    throw new Error('Sign-in did not return an authorization code.')
  }
  return data.code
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
