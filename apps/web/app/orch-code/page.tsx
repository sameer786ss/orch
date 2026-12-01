import type { Metadata } from 'next'
import Link from 'next/link'
import {
  AndroidIcon,
  AppleIcon,
  ConnectorGrid,
  DispatchBanner,
  DownloadButtons,
  JsonLd,
  PlatformDownloadGrid,
  ThinkingTable,
  WindowsIcon,
} from '../../components/ui'
import { DOWNLOAD_LINKS } from '../../lib/content'
import { buildBreadcrumbJsonLd, buildPageMetadata } from '../../lib/seo'

export const metadata: Metadata = buildPageMetadata({
  title: 'Orch Desktop — Download for macOS (Apple Silicon & Intel) & Windows',
  description:
    'Download Orch Desktop for macOS (Apple Silicon ARM64 & Intel x64) and Windows (x64). Native agentic software engineering workspace with GitHub, Drive, Gmail, Jira, and Slack connectors and $20/month free compute.',
  path: '/orch-code',
  image: '/images/orch-code-workspace.jpg',
  imageAlt: 'Orch Desktop workspace interface on macOS and Windows',
  keywords: [
    'download Orch Desktop',
    'Orch macOS Apple Silicon DMG',
    'Orch macOS Intel DMG',
    'Orch Windows Setup exe',
    'agentic IDE desktop download',
  ],
})

const breadcrumbJsonLd = buildBreadcrumbJsonLd([
  { name: 'Orch', path: '/' },
  { name: 'Orch Desktop', path: '/orch-code' },
])

export default function OrchDesktopPage() {
  return (
    <main>
      <JsonLd data={breadcrumbJsonLd} />
      <div data-split="hero">
        <article>
          <span data-pill="ok">macOS (Apple Silicon &amp; Intel) · Windows x64 · $20/mo Free Compute</span>
          <h1>Orch Desktop: Native agentic engineering for local and cloud repositories.</h1>
          <p>
            Built for engineers who work across real multi-file repositories. <b>Orch Desktop</b> runs natively on{' '}
            <b>macOS</b> and <b>Windows</b>, combining local filesystem execution and remote cloud workspaces with{' '}
            <b>Low, Medium, and High</b> thinking modes and user-authorized connectors for <b>GitHub</b>,{' '}
            <b>Google Drive</b>, <b>Gmail</b>, <b>Jira</b>, and <b>Slack</b>.
          </p>
          <dl data-metrics="">
            <div>
              <dt>$20 / mo</dt>
              <dd>complimentary compute credit</dd>
            </div>
            <div>
              <dt>3 Desktop Builds</dt>
              <dd>macOS ARM64, macOS x64 &amp; Windows</dd>
            </div>
            <div>
              <dt>Keychain</dt>
              <dd>native OS credential protection</dd>
            </div>
          </dl>
          <DownloadButtons includeMobile={false} />
          <small>
            Looking for Android? <Link href="/mobile">Download Orch Mobile for Android (arm64-v8a) →</Link>
          </small>
        </article>

        <figure>
          <img
            src="/images/orch-code-workspace.jpg"
            alt="Orch Desktop running a multi-file refactor with diff review and connector context"
            width={1376}
            height={768}
            fetchPriority="high"
          />
          <figcaption>
            <span>Orch Desktop · Local &amp; Cloud Workspaces</span>
            <span>macOS &amp; Windows</span>
          </figcaption>
        </figure>
      </div>

      <section data-band="">
        <header>
          <div>
            <small>Direct Installers</small>
            <h2>Choose your desktop or mobile build</h2>
          </div>
          <p>
            Download the signed installer for your machine. Once installed, sign in via your system browser to seal
            your session token in your operating system keychain and activate your $20/month compute balance.
          </p>
        </header>
        <PlatformDownloadGrid />
      </section>

      <div data-split="showcase">
        <article>
          <span data-pill="">Local &amp; Cloud Execution</span>
          <h2>Work on local directories or cloud GitHub branches without switching tools.</h2>
          <p>
            Open any local repository on your macOS or Windows filesystem for immediate indexing, terminal command
            execution, and multi-file editing—or launch a cloud workspace connected to your GitHub repositories that
            stays accessible from both Orch Desktop and Orch Mobile.
          </p>
          <ul>
            <li>
              <b>Interactive Multi-File Diffs:</b> Review every proposed insertion, deletion, and file rename before
              applying or committing changes.
            </li>
            <li>
              <b>Integrated Terminal &amp; Build Loops:</b> Let Orch run compilers, test suites, and linters to verify
              its own changes before presenting the final patch.
            </li>
            <li>
              <b>Document &amp; Media Inspection:</b> Preview PDFs, Word docs, spreadsheets, slide decks, and images
              directly inside your workspace panes.
            </li>
          </ul>
        </article>

        <article>
          <span data-pill="ok">System-Browser OAuth Handoff</span>
          <h2>Hardware-2FA friendly authentication and OS keychain isolation.</h2>
          <p>
            Orch Desktop never embeds insecure login webviews or asks for raw passwords. Account sign-in, GitHub
            authorization, and workspace connector flows always run in your default system browser.
          </p>
          <ul>
            <li>
              <b>Account Sign-In:</b> Completes OAuth 2.0 in your browser and seals your refresh token inside macOS
              Keychain or Windows Credential Locker.
            </li>
            <li>
              <b>GitHub OAuth:</b> Links your GitHub account for repository cloning, branch creation, and pull request
              workflows.
            </li>
            <li>
              <b>Workspace Connectors:</b> Grants scoped access to Google Drive, Gmail, Jira, and Slack over the
              registered <code>orch://</code> protocol with one-click revocation at any time.
            </li>
          </ul>
          <menu>
            <Link href="/security" data-btn="">
              Read Security &amp; OAuth Architecture →
            </Link>
          </menu>
        </article>
      </div>

      <section data-band="">
        <header>
          <div>
            <small>Connected Engineering Context</small>
            <h2>Five native connectors built into your desktop workflow</h2>
          </div>
          <p>
            Pull specifications from Google Drive, customer bug reports from Gmail, acceptance criteria from Jira, and
            team context from Slack directly into your coding session.
          </p>
        </header>
        <ConnectorGrid />
      </section>

      <section data-band="">
        <header>
          <div>
            <small>Reasoning Control</small>
            <h2>Switch between Low, Medium, and High thinking on any turn</h2>
          </div>
          <p>
            Match reasoning depth to task complexity so your complimentary $20/month compute balance powers hundreds of
            engineering turns every month.
          </p>
        </header>
        <ThinkingTable />
      </section>

      <DispatchBanner
        heading="Ready to install Orch Desktop?"
        description="Download Orch for macOS or Windows, or pair it with Orch Mobile on Android."
      />
    </main>
  )
}
