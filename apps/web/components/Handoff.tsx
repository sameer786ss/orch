'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import {
  resolveHandoff,
  resolveHandoffPlatform,
  type HandoffKind,
  type HandoffPlatform,
  type HandoffState,
} from '../lib/handoff'

function getCopy(kind: HandoffKind, platform: HandoffPlatform) {
  const appName = platform === 'mobile' ? 'Orch Mobile' : 'Orch Desktop'
  const appHref = platform === 'mobile' ? '/mobile' : '/orch-code'

  if (kind === 'github') {
    return {
      appName,
      appHref,
      badge: 'Orch GitHub OAuth Handoff',
      method: 'GitHub OAuth',
      storage: 'Encrypted cloud vault token storage',
      title: {
        working: 'Connecting your GitHub account…',
        done: 'GitHub account linked',
        error: 'GitHub connection failed',
      },
      lede: {
        working: `Returning to ${appName} to refresh your GitHub accounts and repositories.`,
        done: `Your GitHub account is linked in ${appName}. You can close this tab.`,
        error: `There was a problem linking your GitHub account to ${appName}.`,
      },
      steps: [
        ['01', 'Consent', 'GitHub completes OAuth authorization and seals your token on Orch Cloud'],
        ['02', 'Scrub', 'Browser history parameters are scrubbed immediately via replaceState'],
        ['03', appName, `${appName} receives the completion callback and refreshes your repositories`],
      ],
    } as const
  }

  if (kind === 'connector') {
    return {
      appName,
      appHref,
      badge: 'Orch Workspace Connector Handoff',
      method: 'OAuth 2.0',
      storage: 'Scoped workspace connector handoff',
      title: {
        working: 'Connecting workspace integration…',
        done: 'Workspace connector linked',
        error: 'Connector handoff failed',
      },
      lede: {
        working: `Opening ${appName} to activate your Google Drive, Gmail, Jira, or Slack integration.`,
        done: `Your workspace connector is active inside ${appName}. You can close this tab.`,
        error: `There was a problem linking your workspace connector to ${appName}.`,
      },
      steps: [
        ['01', 'Consent', 'Workspace provider completes scoped OAuth authorization'],
        ['02', 'Scrub', 'Browser history parameters are scrubbed immediately via replaceState'],
        ['03', appName, `${appName} receives completion status and activates the connector`],
      ],
    } as const
  }

  return {
    appName: 'Orch Desktop',
    appHref: '/orch-code',
    badge: 'Orch Desktop Authentication Handoff',
    method: 'OAuth 2.0',
    storage: 'OS keychain refresh token storage',
    title: {
      working: 'Signing you in to Orch Desktop…',
      done: 'Signed in to Orch Desktop',
      error: 'Sign-in handoff failed',
    },
    lede: {
      working: 'Forwarding your OAuth authorization code to Orch Desktop.',
      done: 'Your authorization code has been handed off to Orch Desktop. You can close this tab.',
      error: 'We could not complete the sign-in callback handoff to your Orch Desktop installation.',
    },
    steps: [
      ['01', 'Consent', 'Google completes authentication and redirects to the Orch callback route'],
      ['02', 'Scrub', 'Browser history parameters are scrubbed immediately via replaceState'],
      ['03', 'Keychain', 'Orch Desktop exchanges the code and seals your refresh token in OS keychain'],
    ],
  } as const
}

export function Handoff({ kind }: { kind: HandoffKind }) {
  const [state, setState] = useState<HandoffState>({ status: 'working' })
  const [platform, setPlatform] = useState<HandoffPlatform>('desktop')
  const once = useRef(false)

  useEffect(() => {
    if (once.current) return
    once.current = true
    const search = window.location.search
    const detectedPlatform =
      kind === 'signin'
        ? 'desktop'
        : resolveHandoffPlatform(search, typeof navigator !== 'undefined' ? navigator.userAgent : undefined)
    setPlatform(detectedPlatform)

    const next = resolveHandoff(kind, search)
    if (search) {
      window.history.replaceState(null, '', window.location.pathname)
    }
    if ('target' in next && next.target) {
      window.location.href = next.target
    }
    setState(next)
  }, [kind])

  const copy = getCopy(kind, platform)

  return (
    <main aria-live="polite">
      <div data-split="hero">
        <article>
          <span data-pill="ok">{copy.badge}</span>
          <h1>{copy.title[state.status]}</h1>
          <p>{copy.lede[state.status]}</p>

          {state.status === 'error' && (
            <output role="alert">
              <span>
                <b>Callback diagnostic:</b> {state.message}
              </span>
            </output>
          )}

          <dl data-metrics="">
            <div>
              <dt>{copy.method}</dt>
              <dd>{copy.badge}</dd>
            </div>
            <div>
              <dt>Stateless</dt>
              <dd>{copy.storage}</dd>
            </div>
            <div>
              <dt>Target App</dt>
              <dd>{copy.appName}</dd>
            </div>
          </dl>

          <menu>
            {state.status === 'done' && (
              <a href={state.target} data-btn="hot">
                Open {copy.appName}
              </a>
            )}
            {state.status === 'error' && state.target && (
              <a href={state.target} data-btn="hot">
                Return to {copy.appName}
              </a>
            )}
            <Link href={copy.appHref} data-btn="">
              {copy.appName} Downloads
            </Link>
            <Link href="/" data-btn="">
              Orch Home
            </Link>
          </menu>
        </article>

        <aside>
          <h2>How Orch OAuth Handoff works</h2>
          <p>
            The Orch web tier acts strictly as a stateless browser callback relay for Orch Desktop and Orch Mobile. Query
            parameters are scrubbed from browser history before handing control back to the native app.
          </p>
          <ol data-steps="">
            {copy.steps.map(([num, label, text]) => (
              <li key={num}>
                <small>{num}</small>
                <b>{label}</b>
                <span>{text}</span>
              </li>
            ))}
          </ol>
          <small>
            Need help with OAuth callbacks? Email <a href="mailto:sameer@orch.live">sameer@orch.live</a> or review our{' '}
            <Link href="/security">Security &amp; OAuth documentation</Link>.
          </small>
        </aside>
      </div>
    </main>
  )
}
