'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { AlertCircle, ArrowRight, CheckCircle2, Loader2, Phone, ShieldCheck } from 'lucide-react'
import { BrandLogo } from '@/components/brand-logo'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { PhoneNumberInput } from '@/components/ui/phone-input'
import {
  DEFAULT_COUNTRY_ISO,
  detectBrowserCountryIso,
} from '@/lib/countries'
import {
  abandonUnverifiedUserKeepalive,
  buildSignedInSession,
  confirmPhoneLinkCode,
  consumeGoogleRedirectResult,
  createAuthHandoff,
  createPhoneRecaptcha,
  createWebAuthSession,
  deleteUnverifiedUser,
  formatAuthError,
  isCredentialAlreadyInUse,
  normalizePhoneE164,
  sendPhoneLinkCode,
  signInWithGoogleRedirect,
  signInWithGoogleUser,
  signOutFirebase,
  validateRedirectUri,
  type ConfirmationResult,
  type RecaptchaVerifier,
  type User,
} from '@/lib/firebase'
import { addWebBreadcrumb, captureWebError, captureWebMessage } from '@/lib/sentry'

type PlatformKind = 'web' | 'desktop' | 'mobile'
type PlatformLabel = 'Orch Web' | 'Orch Desktop' | 'Orch Mobile'
type SignInStep = 'google' | 'phone' | 'otp' | 'done'

function resolvePlatformKind(raw: string | null): PlatformKind {
  const value = raw?.trim().toLowerCase()
  if (value === 'android' || value === 'mobile') return 'mobile'
  if (value === 'desktop') return 'desktop'
  return 'web'
}

function resolvePlatformLabel(kind: PlatformKind): PlatformLabel {
  if (kind === 'mobile') return 'Orch Mobile'
  if (kind === 'desktop') return 'Orch Desktop'
  return 'Orch Web'
}

export function SignInClient() {
  const params = useSearchParams()
  const platformKind = resolvePlatformKind(params.get('platform'))
  const platform = resolvePlatformLabel(platformKind)
  const redirectUri = useMemo(
    () => validateRedirectUri(params.get('redirect_uri'), platformKind),
    [params, platformKind],
  )
  const codeChallenge = params.get('code_challenge')?.trim() || ''
  const state = params.get('state')?.trim() || ''
  const hasValidRequest =
    platformKind === 'web'
      ? true
      : Boolean(redirectUri && codeChallenge.length >= 43 && state.length >= 8)

  const [step, setStep] = useState<SignInStep>('google')
  const [busy, setBusy] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [callbackUrl, setCallbackUrl] = useState<string | null>(null)

  const [pendingUser, setPendingUser] = useState<User | null>(null)
  const [countryIso, setCountryIso] = useState<string>(DEFAULT_COUNTRY_ISO)
  const [nationalNumber, setNationalNumber] = useState('')
  const [verifiedPhoneTarget, setVerifiedPhoneTarget] = useState('')
  const [otpInput, setOtpInput] = useState('')
  const [confirmation, setConfirmation] = useState<ConfirmationResult | null>(null)

  const recaptchaContainerRef = useRef<HTMLDivElement | null>(null)
  const recaptchaRef = useRef<RecaptchaVerifier | null>(null)
  const pendingAbandonTokenRef = useRef<string | null>(null)

  const clearRecaptcha = () => {
    if (recaptchaRef.current) {
      try {
        recaptchaRef.current.clear()
      } catch {}
      recaptchaRef.current = null
    }
    if (recaptchaContainerRef.current) {
      recaptchaContainerRef.current.replaceChildren()
    }
  }

  useEffect(() => {
    setCountryIso(detectBrowserCountryIso())
    const onPageHide = () => {
      const token = pendingAbandonTokenRef.current
      if (token) {
        pendingAbandonTokenRef.current = null
        abandonUnverifiedUserKeepalive(token)
      }
    }
    window.addEventListener('pagehide', onPageHide)
    return () => {
      window.removeEventListener('pagehide', onPageHide)
      clearRecaptcha()
    }
  }, [])

  const completeHandoff = async (user: User) => {
    addWebBreadcrumb('auth', 'Completing auth sign-in', { platform })
    const session = await buildSignedInSession(user)

    if (platformKind === 'web') {
      await createWebAuthSession(session)
      pendingAbandonTokenRef.current = null
      setPendingUser(null)
      setConfirmation(null)
      clearRecaptcha()
      const target = 'https://code.orch.live/'
      setCallbackUrl(target)
      setStep('done')
      window.location.replace(target)
      return
    }

    if (!redirectUri) return
    const code = await createAuthHandoff(session, codeChallenge)
    pendingAbandonTokenRef.current = null
    setPendingUser(null)
    setConfirmation(null)
    clearRecaptcha()

    const sep = redirectUri.includes('?') ? '&' : '?'
    const target = `${redirectUri}${sep}code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`
    setCallbackUrl(target)
    setStep('done')
    addWebBreadcrumb('auth', 'Redirecting back to client app', { platform })
    window.location.replace(target)
  }

  const resetAndDeletePending = async (userToDelete: User | null, nextError: string | null) => {
    pendingAbandonTokenRef.current = null
    clearRecaptcha()
    setConfirmation(null)
    setNationalNumber('')
    setOtpInput('')
    setVerifiedPhoneTarget('')
    setPendingUser(null)
    if (userToDelete) {
      try {
        await deleteUnverifiedUser(userToDelete)
      } catch {
        await signOutFirebase()
      }
    } else {
      await signOutFirebase()
    }
    setStep('google')
    setErrorMessage(nextError)
  }

  useEffect(() => {
    if (!hasValidRequest && (params.get('redirect_uri') || params.get('platform'))) {
      captureWebMessage('Invalid sign-in request parameters', {
        area: 'auth',
        action: 'invalid_signin_request',
        tags: { platform },
        extra: {
          hasRedirectUri: Boolean(redirectUri),
          codeChallengeLen: codeChallenge.length,
          stateLen: state.length,
        },
      })
    }
  }, [hasValidRequest, params, platform, redirectUri, codeChallenge.length, state.length])

  useEffect(() => {
    if (!hasValidRequest || !redirectUri || platform !== 'Orch Mobile') return
    let active = true
    setBusy(true)
    addWebBreadcrumb('auth', 'Checking mobile Google redirect result', { platform })
    void consumeGoogleRedirectResult()
      .then(async (result) => {
        if (!active || !result) return
        addWebBreadcrumb('auth', 'Consumed mobile Google redirect result', {
          platform,
          hasLinkedPhone: result.hasLinkedPhone,
        })
        if (result.hasLinkedPhone) {
          await completeHandoff(result.user)
          return
        }
        const unverifiedToken = await result.user.getIdToken()
        if (!active) return
        pendingAbandonTokenRef.current = unverifiedToken
        setPendingUser(result.user)
        setNationalNumber('')
        setOtpInput('')
        setConfirmation(null)
        setStep('phone')
      })
      .catch(async (err) => {
        if (!active) return
        captureWebError(err, {
          area: 'auth',
          action: 'google_redirect_consume',
          tags: { platform },
        })
        await signOutFirebase()
        setErrorMessage(formatAuthError(err))
        setStep('google')
      })
      .finally(() => {
        if (active) setBusy(false)
      })
    return () => {
      active = false
    }
  }, [hasValidRequest, redirectUri, platform])

  const handleGoogleSignIn = async () => {
    if (!hasValidRequest || busy) return
    if (platformKind !== 'web' && !redirectUri) return
    setBusy(true)
    setErrorMessage(null)
    let redirecting = false
    try {
      addWebBreadcrumb('auth', 'Starting Google sign-in', { platform })
      if (platform === 'Orch Mobile') {
        redirecting = true
        await signInWithGoogleRedirect()
        return
      }
      const { user, hasLinkedPhone } = await signInWithGoogleUser()
      addWebBreadcrumb('auth', 'Google sign-in succeeded', { platform, hasLinkedPhone })
      if (hasLinkedPhone) {
        await completeHandoff(user)
        return
      }
      const unverifiedToken = await user.getIdToken()
      pendingAbandonTokenRef.current = unverifiedToken
      setPendingUser(user)
      setNationalNumber('')
      setOtpInput('')
      setConfirmation(null)
      setStep('phone')
    } catch (err) {
      redirecting = false
      const errCode = (err as { code?: string } | null)?.code
      if (errCode !== 'auth/popup-closed-by-user' && errCode !== 'auth/cancelled-popup-request') {
        captureWebError(err, {
          area: 'auth',
          action: 'google_signin',
          tags: { platform },
        })
      }
      await signOutFirebase()
      setErrorMessage(formatAuthError(err))
      setStep('google')
    } finally {
      if (!redirecting) setBusy(false)
    }
  }

  const handleSendCode = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!pendingUser || busy) return
    const normalized = normalizePhoneE164(nationalNumber, countryIso)
    if (!normalized) {
      setErrorMessage('Enter a valid phone number for the selected country.')
      return
    }
    const container = recaptchaContainerRef.current
    if (!container) {
      setErrorMessage('Verification container is not ready. Reload the page and try again.')
      return
    }

    setBusy(true)
    setErrorMessage(null)
    clearRecaptcha()
    const mountNode = document.createElement('div')
    container.replaceChildren(mountNode)
    try {
      addWebBreadcrumb('auth', 'Sending phone link SMS code', { platform, countryIso })
      const verifier = createPhoneRecaptcha(mountNode)
      recaptchaRef.current = verifier
      const result = await sendPhoneLinkCode(pendingUser, normalized, verifier)
      setConfirmation(result)
      setVerifiedPhoneTarget(normalized)
      setOtpInput('')
      setStep('otp')
    } catch (err) {
      const errCode = (err as { code?: string } | null)?.code
      if (errCode !== 'auth/invalid-phone-number') {
        captureWebError(err, {
          area: 'auth',
          action: 'phone_send_code',
          tags: { platform, countryIso },
        })
      }
      if (isCredentialAlreadyInUse(err)) {
        await resetAndDeletePending(pendingUser, formatAuthError(err))
      } else {
        clearRecaptcha()
        setErrorMessage(formatAuthError(err))
      }
    } finally {
      setBusy(false)
    }
  }

  const handleVerifyOtp = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!pendingUser || !confirmation || busy) return
    const cleanedCode = otpInput.replace(/\D/g, '')
    if (cleanedCode.length !== 6) {
      setErrorMessage('Enter the 6-digit verification code sent by SMS.')
      return
    }

    setBusy(true)
    setErrorMessage(null)
    try {
      addWebBreadcrumb('auth', 'Confirming phone OTP code', { platform })
      const linkedUser = await confirmPhoneLinkCode(confirmation, cleanedCode)
      try {
        await completeHandoff(linkedUser)
      } catch (handoffErr) {
        captureWebError(handoffErr, {
          area: 'auth',
          action: 'post_phone_handoff',
          tags: { platform },
        })
        pendingAbandonTokenRef.current = null
        clearRecaptcha()
        setConfirmation(null)
        setPendingUser(null)
        setNationalNumber('')
        setOtpInput('')
        setVerifiedPhoneTarget('')
        await signOutFirebase()
        setStep('google')
        setErrorMessage(formatAuthError(handoffErr))
      }
    } catch (err) {
      const errCode = (err as { code?: string } | null)?.code
      if (errCode !== 'auth/invalid-verification-code' && errCode !== 'auth/code-expired') {
        captureWebError(err, {
          area: 'auth',
          action: 'phone_verify_otp',
          tags: { platform },
        })
      }
      if (isCredentialAlreadyInUse(err)) {
        await resetAndDeletePending(pendingUser, formatAuthError(err))
      } else {
        setErrorMessage(formatAuthError(err))
      }
    } finally {
      setBusy(false)
    }
  }

  const handleCancelPhoneStep = async () => {
    if (busy) return
    setBusy(true)
    try {
      await resetAndDeletePending(pendingUser, null)
    } finally {
      setBusy(false)
    }
  }

  const handleChangePhone = () => {
    if (busy) return
    clearRecaptcha()
    setConfirmation(null)
    setOtpInput('')
    setErrorMessage(null)
    setStep('phone')
  }

  const title =
    step === 'done'
      ? `Returning to ${platform}`
      : step === 'phone'
        ? 'Verify your phone number'
        : step === 'otp'
          ? 'Enter verification code'
          : `Sign in to ${platform}`

  const description = !hasValidRequest
    ? 'Start sign-in directly from Orch Web, Orch Desktop, or Orch Mobile.'
    : step === 'done'
      ? `Your account is verified. Redirecting back to ${platform}.`
      : step === 'phone'
        ? `Signed in as ${pendingUser?.email ?? 'your Google account'}. Link your phone number once to finish creating your account — future sign-ins only need Google.`
        : step === 'otp'
          ? `Enter the 6-digit SMS code sent to ${verifiedPhoneTarget}.`
          : `Continue with your Google account to sign in to ${platform}.`

  return (
    <main aria-live="polite" className="mx-auto flex min-h-[65vh] max-w-md items-center px-4 py-12 sm:px-6">
      <Card className="w-full">
        <CardHeader className="space-y-3">
          <div className="flex items-center gap-3">
            <BrandLogo className="size-8" />
            {step === 'done' && <CheckCircle2 className="size-4 text-primary" />}
            {(step === 'phone' || step === 'otp') && <ShieldCheck className="size-4 text-primary" />}
          </div>
          <CardTitle className="text-2xl">{title}</CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          {errorMessage && (
            <Alert variant="destructive">
              <AlertCircle className="size-4" />
              <AlertTitle>Sign-in failed</AlertTitle>
              <AlertDescription>{errorMessage}</AlertDescription>
            </Alert>
          )}

          {hasValidRequest ? (
            <>
              {step === 'google' && (
                <Button
                  size="lg"
                  className="w-full"
                  disabled={busy}
                  onClick={handleGoogleSignIn}
                >
                  {busy ? (
                    <>
                      <Loader2 className="size-4 animate-spin" />
                      <span>Signing in…</span>
                    </>
                  ) : (
                    <>
                      <span>Continue with Google</span>
                      <ArrowRight className="size-4" />
                    </>
                  )}
                </Button>
              )}

              {step === 'phone' && (
                <form className="space-y-3" onSubmit={handleSendCode}>
                  <div className="space-y-1.5">
                    <label htmlFor="orch-phone-input" className="text-xs font-medium text-foreground">
                      Phone number
                    </label>
                    <PhoneNumberInput
                      id="orch-phone-input"
                      countryIso={countryIso}
                      onCountryChange={setCountryIso}
                      nationalNumber={nationalNumber}
                      onNationalNumberChange={setNationalNumber}
                      autoFocus
                      required
                      disabled={busy}
                      placeholder="Phone number"
                    />
                    <p className="text-xs text-muted-foreground">
                      Each phone number can only be linked to one Orch account. Canceling removes the unverified sign-in.
                    </p>
                  </div>
                  <Button type="submit" size="lg" className="w-full" disabled={busy}>
                    {busy ? (
                      <>
                        <Loader2 className="size-4 animate-spin" />
                        <span>Sending code…</span>
                      </>
                    ) : (
                      <>
                        <Phone className="size-4" />
                        <span>Send verification code</span>
                      </>
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="w-full"
                    disabled={busy}
                    onClick={handleCancelPhoneStep}
                  >
                    Cancel sign-in
                  </Button>
                </form>
              )}

              {step === 'otp' && (
                <form className="space-y-3" onSubmit={handleVerifyOtp}>
                  <div className="space-y-1.5">
                    <label htmlFor="orch-otp-input" className="text-xs font-medium text-foreground">
                      6-digit SMS code
                    </label>
                    <Input
                      id="orch-otp-input"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      autoFocus
                      required
                      maxLength={6}
                      disabled={busy}
                      placeholder="123456"
                      value={otpInput}
                      onChange={(e) => setOtpInput(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      className="h-11 px-3.5 text-center font-mono text-lg tracking-[0.35em]"
                    />
                  </div>
                  <Button type="submit" size="lg" className="w-full" disabled={busy}>
                    {busy ? (
                      <>
                        <Loader2 className="size-4 animate-spin" />
                        <span>Verifying…</span>
                      </>
                    ) : (
                      <>
                        <span>Verify &amp; complete sign-in</span>
                        <ArrowRight className="size-4" />
                      </>
                    )}
                  </Button>
                  <div className="flex items-center justify-between gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={handleChangePhone}
                    >
                      Change number
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={handleCancelPhoneStep}
                    >
                      Cancel sign-in
                    </Button>
                  </div>
                </form>
              )}

              {step === 'done' && callbackUrl && (
                <Button
                  size="lg"
                  className="w-full"
                  nativeButton={false}
                  render={<a href={callbackUrl} />}
                >
                  <span>Open {platform}</span>
                  <ArrowRight className="size-4" />
                </Button>
              )}

              <div ref={recaptchaContainerRef} />
            </>
          ) : (
            <Button
              size="lg"
              className="w-full"
              nativeButton={false}
              render={<a href="https://code.orch.live" />}
            >
              <span>Continue to Orch Web</span>
              <ArrowRight className="size-4" />
            </Button>
          )}
        </CardContent>

        <CardFooter className="flex flex-wrap gap-2 bg-transparent pt-2 pb-5">
          <Button variant="ghost" size="sm" nativeButton={false} render={<Link href="/" />}>
            Orch Home
          </Button>
          <Button variant="outline" size="sm" nativeButton={false} render={<Link href="/security" />}>
            Security
          </Button>
        </CardFooter>
      </Card>
    </main>
  )
}
