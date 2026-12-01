import type { Metadata } from 'next'
import Link from 'next/link'
import {
  AndroidIcon,
  AppleIcon,
  ConnectorGrid,
  DispatchBanner,
  JsonLd,
  PlatformDownloadGrid,
  ThinkingTable,
  WindowsIcon,
} from '../../components/ui'
import { DOWNLOAD_LINKS } from '../../lib/content'
import { buildBreadcrumbJsonLd, buildPageMetadata } from '../../lib/seo'

export const metadata: Metadata = buildPageMetadata({
  title: 'Orch Mobile — Download Android APK for Cloud Engineering Sessions',
  description:
    'Download Orch Mobile for Android (arm64-v8a APK). Launch cloud GitHub workspaces, steer autonomous coding sessions, connect Google Drive, Gmail, Jira, and Slack, and review diffs from your phone.',
  path: '/mobile',
  image: '/images/orch-mobile-cloud.jpg',
  imageAlt: 'Orch Mobile on Android managing cloud coding workspaces and reviewing pull requests',
  keywords: [
    'Orch Mobile',
    'Orch Android APK download',
    'mobile coding agent',
    'cloud coding sessions Android',
    'approve pull requests on phone',
  ],
})

const breadcrumbJsonLd = buildBreadcrumbJsonLd([
  { name: 'Orch', path: '/' },
  { name: 'Orch Mobile', path: '/mobile' },
])

export default function OrchMobilePage() {
  return (
    <main>
      <JsonLd data={breadcrumbJsonLd} />
      <div data-split="hero">
        <article>
          <span data-pill="ok">Available Now for Android (ARM64 APK) · Shared $20/mo Compute</span>
          <h1>Orch Mobile: Full-repository cloud engineering in your pocket.</h1>
          <p>
            <b>Orch Mobile</b> brings the complete Orch agentic workflow to Android. Connect your <b>GitHub</b>{' '}
            repositories, launch persistent cloud workspaces, pull context from <b>Google Drive</b>, <b>Gmail</b>,{' '}
            <b>Jira</b>, and <b>Slack</b>, and review multi-file diffs from anywhere.
          </p>
          <dl data-metrics="">
            <div>
              <dt>ARM64 APK</dt>
              <dd>signed Android 7.0+ release</dd>
            </div>
            <div>
              <dt>SHA-256</dt>
              <dd>verified in-app updater</dd>
            </div>
            <div>
              <dt>$20 / mo</dt>
              <dd>shared free compute balance</dd>
            </div>
          </dl>
          <menu>
            <a href={DOWNLOAD_LINKS.androidApk} data-btn="ok">
              <AndroidIcon />
              <span>Download Android APK (arm64-v8a)</span>
            </a>
            <Link href="/orch-code" data-btn="">
              <AppleIcon />
              <WindowsIcon />
              <span>Orch Desktop (macOS &amp; Windows)</span>
            </Link>
          </menu>
          <small>
            16 KB ELF page-aligned native Rust core · System-browser OAuth handoff via <code>orch://oauth/*</code>
          </small>
        </article>

        <figure>
          <img
            src="/images/orch-mobile-cloud.jpg"
            alt="Orch Mobile Android interface showing live cloud session progress and unified code diff approval"
            width={1376}
            height={768}
            fetchPriority="high"
          />
          <figcaption>
            <span>Orch Mobile for Android · Cloud Workspaces &amp; Diff Review</span>
            <span>arm64-v8a Native Core</span>
          </figcaption>
        </figure>
      </div>

      <div data-split="showcase">
        <article>
          <span data-pill="ok">Persistent Cloud Sessions</span>
          <h2>Your repository runs in the cloud—never on your phone’s battery.</h2>
          <p>
            Phones are built for fast communication and review, not compiling multi-gigabyte workspaces locally. Orch
            Mobile pairs a native Kotlin Compose + Rust client core with isolated cloud workspaces so your builds,
            tests, and multi-file edits execute at full server speed.
          </p>
          <ul>
            <li>
              <b>Disconnect-Resilient Execution:</b> Start a task, lock your phone, or walk through a tunnel—your cloud
              session keeps running and streams live progress the moment you reconnect.
            </li>
            <li>
              <b>Desktop &amp; Mobile Continuity:</b> Every cloud project, session history, GitHub connection, and
              workspace connector syncs automatically with Orch Desktop.
            </li>
            <li>
              <b>Voice &amp; Touch Steering:</b> Use voice recording or touch prompts to guide refactors, inspect file
              trees, and review diffs without fighting a tiny virtual keyboard.
            </li>
          </ul>
        </article>

        <article>
          <span data-pill="">Verified Android Distribution</span>
          <h2>Signed ARM64 APK with cryptographic in-app updates.</h2>
          <p>
            Orch Mobile is compiled with our shared Rust client core for <code>arm64-v8a</code> with full 16 KB page
            alignment for modern Android devices and built-in cryptographic update verification.
          </p>
          <ul>
            <li>
              <b>Direct Installation:</b> Download <code>Orch-arm64-v8a.apk</code> directly on your Android 7.0+ phone
              or tablet and open to install.
            </li>
            <li>
              <b>SHA-256 Verified Auto-Updates:</b> Orch Mobile checks our signed release manifest and verifies the
              full SHA-256 digest and package certificate before installing any update.
            </li>
            <li>
              <b>Stateless OAuth Deep Links:</b> Connecting GitHub or workspace connectors opens your system browser
              and hands control back to Orch Mobile automatically over the <code>orch://</code> scheme.
            </li>
          </ul>
          <menu>
            <a href={DOWNLOAD_LINKS.androidApk} data-btn="ok">
              <AndroidIcon />
              <span>Download Orch-arm64-v8a.apk</span>
            </a>
            <a href={DOWNLOAD_LINKS.githubReleases} data-btn="" rel="noopener noreferrer">
              View Release Manifests
            </a>
          </menu>
        </article>
      </div>

      <section data-band="">
        <header>
          <div>
            <small>Workspace Connectors on Mobile</small>
            <h2>Authorize GitHub, Drive, Gmail, Jira, and Slack from your phone</h2>
          </div>
          <p>
            Link or manage your workspace integrations directly inside Orch Mobile. Every connector uses system-browser
            OAuth 2.0 and stages external actions for your explicit review.
          </p>
        </header>
        <ConnectorGrid />
      </section>

      <section data-band="">
        <header>
          <div>
            <small>Reasoning Modes</small>
            <h2>Full Low, Medium, and High thinking control on Android</h2>
          </div>
          <p>
            Your $20/month complimentary compute credit works seamlessly across Orch Desktop and Orch Mobile. Choose the
            exact thinking depth for each turn right from the mobile composer.
          </p>
        </header>
        <ThinkingTable />
      </section>

      <section data-band="">
        <header>
          <div>
            <small>All Platforms</small>
            <h2>Download Orch for Desktop and Mobile</h2>
          </div>
          <p>Run Orch across your Mac, Windows workstation, and Android device with one unified account.</p>
        </header>
        <PlatformDownloadGrid />
      </section>

      <DispatchBanner />
    </main>
  )
}
