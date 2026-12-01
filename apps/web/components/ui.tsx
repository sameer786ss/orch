import Link from 'next/link'
import { CONNECTORS, DOWNLOAD_LINKS, PLATFORM_DOWNLOADS, THINKING_MODES } from '../lib/content'

export function AppleIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="currentColor">
      <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.97 6.33c.64-.78 1.08-1.86.96-2.94-.93.04-2.06.62-2.72 1.4-.58.68-1.1 1.79-.96 2.84 1.04.08 2.08-.52 2.72-1.3" />
    </svg>
  )
}

export function WindowsIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
      <path d="M2 3.75 10.8 2.5v8.75H2V3.75zm9.95-1.4L22 1v10.25H11.95V2.35zM2 12.5h8.8v8.75L2 20v-7.5zm9.95 0H22V23l-10.05-1.4v-9.1z" />
    </svg>
  )
}

export function AndroidIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="17" height="17" fill="currentColor">
      <path d="M17.6 9.48l1.84-3.18c.16-.31.04-.69-.26-.85a.637.637 0 0 0-.83.22l-1.88 3.24a11.463 11.463 0 0 0-8.94 0L5.65 5.67a.643.643 0 0 0-.87-.2c-.28.18-.37.54-.22.83L6.4 9.48A10.78 10.78 0 0 0 1 18h22a10.78 10.78 0 0 0-5.4-8.52zM7 15.25a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5zm10 0a1.25 1.25 0 1 1 0-2.5 1.25 1.25 0 0 1 0 2.5z" />
    </svg>
  )
}

export function GithubIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="15" height="15" fill="currentColor">
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.09 3.29 9.4 7.86 10.92.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.7-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.68-1.28-1.68-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.26.45-2.28 1.18-3.09-.12-.29-.51-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11.02 11.02 0 0 1 5.78 0c2.2-1.49 3.16-1.18 3.16-1.18.63 1.59.23 2.76.12 3.05.74.81 1.18 1.83 1.18 3.09 0 4.41-2.69 5.38-5.26 5.67.41.36.78 1.06.78 2.14 0 1.55-.01 2.79-.01 3.17 0 .31.21.67.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z" />
    </svg>
  )
}

export function PlatformLogo({ platform }: { platform: 'apple' | 'windows' | 'android' }) {
  if (platform === 'apple') return <AppleIcon />
  if (platform === 'windows') return <WindowsIcon />
  return <AndroidIcon />
}

export function DownloadButtons({ includeMobile = true }: { includeMobile?: boolean }) {
  return (
    <menu aria-label="Download Orch for Desktop and Mobile">
      <a href={DOWNLOAD_LINKS.macArm64} data-btn="hot">
        <AppleIcon />
        <span>macOS (Apple Silicon)</span>
      </a>
      <a href={DOWNLOAD_LINKS.macX64} data-btn="">
        <AppleIcon />
        <span>macOS (Intel)</span>
      </a>
      <a href={DOWNLOAD_LINKS.windowsExe} data-btn="">
        <WindowsIcon />
        <span>Windows (x64)</span>
      </a>
      {includeMobile && (
        <a href={DOWNLOAD_LINKS.androidApk} data-btn="ok">
          <AndroidIcon />
          <span>Android (ARM64 APK)</span>
        </a>
      )}
    </menu>
  )
}

export function PlatformDownloadGrid() {
  return (
    <div data-platforms="">
      {PLATFORM_DOWNLOADS.map((item) => (
        <article key={item.id} data-platform-card={item.platform}>
          <header>
            <span data-platform-icon={item.platform}>
              <PlatformLogo platform={item.platform} />
            </span>
            <div>
              <h3>{item.name}</h3>
              <small>{item.arch}</small>
            </div>
          </header>
          <p>{item.subtitle}</p>
          <dl>
            <div>
              <dt>Package</dt>
              <dd>
                <code>{item.artifact}</code>
              </dd>
            </div>
            <div>
              <dt>System</dt>
              <dd>{item.requirement}</dd>
            </div>
          </dl>
          <a
            href={item.href}
            data-btn={item.platform === 'android' ? 'ok' : item.primary ? 'hot' : ''}
          >
            <PlatformLogo platform={item.platform} />
            <span>Download {item.name}</span>
          </a>
        </article>
      ))}
    </div>
  )
}

export function ConnectorGrid() {
  return (
    <div data-connectors="">
      {CONNECTORS.map((c) => (
        <article key={c.id}>
          <header>
            <img src={c.icon} alt={`${c.name} official logo`} width={24} height={24} />
            <div>
              <h3>{c.name}</h3>
              <small>{c.scope}</small>
            </div>
          </header>
          <p>{c.summary}</p>
        </article>
      ))}
    </div>
  )
}

export function ThinkingTable() {
  return (
    <div data-modes="">
      {THINKING_MODES.map((m) => (
        <article key={m.mode}>
          <header>
            <h3>{m.mode}</h3>
            <small>{m.budget}</small>
          </header>
          <p>{m.bestFor}</p>
          <small>Profile: {m.latency}</small>
        </article>
      ))}
    </div>
  )
}

export function LegalHubList({ current }: { current?: string }) {
  const items = [
    ['privacy', 'Privacy Policy', 'Google API Limited Use, zero training & GDPR/CCPA rights', '/privacy'],
    ['terms', 'Terms of Service', 'Software license, 100% code ownership & $20/mo compute terms', '/terms'],
    ['cookies', 'Cookie Policy & Disclaimer', 'Zero third-party trackers & strict first-party CSP', '/cookies'],
    ['security', 'Security & OAuth Governance', 'System-browser OAuth 2.0, OS keychain & connector isolation', '/security'],
    ['about', 'About & Contact', 'Mission, universal compute grant & direct contact desk', '/about'],
  ] as const

  return (
    <ol data-legal-nav="">
      {items.map(([id, title, desc, href]) => (
        <li key={id} aria-current={current === id ? 'page' : undefined}>
          <small>{id.toUpperCase()}</small>
          <b>
            <Link href={href}>{title}</Link>
          </b>
          <span>{desc}</span>
        </li>
      ))}
    </ol>
  )
}

export function DispatchBanner({
  heading = 'Build with Orch on Desktop and Mobile.',
  description = 'Download Orch for macOS, Windows, or Android and activate your $20/month complimentary compute credit.',
}: {
  heading?: string
  description?: string
}) {
  return (
    <aside aria-label="Download Orch">
      <div>
        <h2>{heading}</h2>
        <p>{description}</p>
      </div>
      <menu>
        <a href={DOWNLOAD_LINKS.macArm64} data-btn="hot">
          <AppleIcon />
          <span>macOS</span>
        </a>
        <a href={DOWNLOAD_LINKS.windowsExe} data-btn="">
          <WindowsIcon />
          <span>Windows</span>
        </a>
        <a href={DOWNLOAD_LINKS.androidApk} data-btn="ok">
          <AndroidIcon />
          <span>Android</span>
        </a>
      </menu>
    </aside>
  )
}

export function JsonLd({ data }: { data: Record<string, unknown> }) {
  return (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data) }}
    />
  )
}
