import { getApps, initializeApp } from 'firebase/app'
import { GoogleAuthProvider, getAuth, signInWithPopup } from 'firebase/auth'

function getCloudApiUrl(): string {
  const url = process.env.NEXT_PUBLIC_CLOUD_API_URL?.trim().replace(/\/+$/, '')
  if (!url) {
    throw new Error('NEXT_PUBLIC_CLOUD_API_URL configuration is missing.')
  }
  return url
}

const ALLOWED_REDIRECT_URIS = new Set([
  'orch://auth-callback',
  'https://code.orch.live/auth-callback',
  'http://localhost:1421/auth-callback',
  'http://localhost:1420/auth-callback',
])

export function validateRedirectUri(raw: string | null): string | null {
  if (!raw) return null
  const trimmed = raw.trim()
  return ALLOWED_REDIRECT_URIS.has(trimmed) ? trimmed : null
}

function getFirebaseAuth() {
  const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY?.trim()
  const authDomain = process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN?.trim()
  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim()
  const appId = process.env.NEXT_PUBLIC_FIREBASE_APP_ID?.trim()
  if (!apiKey || !authDomain || !projectId) {
    throw new Error('Firebase web configuration is missing.')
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

export async function signInWithGoogle(): Promise<SignedInSession> {
  const auth = getFirebaseAuth()
  const provider = new GoogleAuthProvider()
  provider.setCustomParameters({ prompt: 'select_account' })
  const cred = await signInWithPopup(auth, provider)
  const u = cred.user
  const idToken = await u.getIdToken(true)
  const refreshToken = u.refreshToken
  if (!refreshToken) {
    throw new Error('Authentication provider did not return a refresh token.')
  }
  return {
    idToken,
    refreshToken,
    user: {
      id: u.uid,
      email: u.email ?? null,
      displayName: u.displayName ?? null,
      photoUrl: u.photoURL ?? null,
    },
  }
}

export async function createAuthHandoff(
  session: SignedInSession,
  codeChallenge: string,
): Promise<string> {
  const resp = await fetch(`${getCloudApiUrl()}/auth/handoff`, {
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
    throw new Error(text.trim() || `Handoff failed (HTTP ${resp.status})`)
  }
  const data = (await resp.json()) as { code: string }
  if (!data?.code) {
    throw new Error('Handoff did not return an authorization code.')
  }
  return data.code
}
