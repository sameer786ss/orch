import type { Metadata } from 'next'
import Link from 'next/link'
import {
  AndroidIcon,
  AppleIcon,
  ConnectorGrid,
  DispatchBanner,
  DownloadButtons,
  PlatformDownloadGrid,
  ThinkingTable,
  WindowsIcon,
} from '../components/ui'
import { DOWNLOAD_LINKS } from '../lib/content'
import { buildPageMetadata } from '../lib/seo'

export const metadata: Metadata = buildPageMetadata({
  title: 'Orch — Native Agentic Engineering Workspace for Desktop & Mobile',
  description:
    'Download Orch for macOS (Apple Silicon & Intel), Windows, and Android. Connect GitHub, Google Drive, Gmail, Jira, and Slack with Low, Medium, and High thinking modes and $20/month in free compute.',
  path: '/',
})

export default function HomePage() {
  return (
    <main>
      <div data-split="hero">
        <article>
          <span data-pill="ok">$20 / Month Free Compute Included · Desktop &amp; Mobile</span>
          <h1>One agentic engineering workspace across Desktop and Mobile.</h1>
          <p>
            <b>Orch</b> pairs a fast native desktop application for <b>macOS</b> and <b>Windows</b> with a native{' '}
            <b>Android</b> app for cloud workspaces on the move. Link your <b>GitHub</b> repositories,{' '}
            <b>Google Drive</b> specs, <b>Gmail</b> threads, <b>Jira</b> issues, and <b>Slack</b> channels with
            calibrated <b>Low, Medium, and High</b> thinking modes.
          </p>
          <dl data-metrics="">
            <div>
              <dt>$20 / mo</dt>
              <dd>free compute for every user</dd>
            </div>
            <div>
              <dt>4 Platforms</dt>
              <dd>macOS ARM64/x64, Windows &amp; Android</dd>
            </div>
            <div>
              <dt>5 Connectors</dt>
              <dd>GitHub, Drive, Gmail, Jira &amp; Slack</dd>
            </div>
          </dl>
          <DownloadButtons />
          <small>
            Zero model training on private repositories · System-browser OAuth 2.0 ·{' '}
            <Link href="/security">Inspect Security &amp; OAuth Architecture →</Link>
          </small>
        </article>

        <figure>
          <img
            src="/images/orch-code-workspace.jpg"
            alt="Orch Desktop workspace inspecting multi-file code diffs with connected workspace context"
            width={1376}
            height={768}
            fetchPriority="high"
          />
          <figcaption>
            <span>Orch Desktop &amp; Cloud Workspaces · Local + Remote GitHub Repositories</span>
            <span>Low / Medium / High Thinking</span>
          </figcaption>
        </figure>
      </div>

      <section id="downloads" data-band="">
        <header>
          <div>
            <small>Official Platform Releases</small>
            <h2>Download Orch for your operating system</h2>
          </div>
          <p>
            Every installer is built and signed directly from our automated release pipeline with native auto-update
            verification and instant activation of your $20/month compute balance.
          </p>
        </header>
        <PlatformDownloadGrid />
      </section>

      <section id="connectors" data-band="">
        <header>
          <div>
            <small>Workspace Connector System</small>
            <h2>Ground every coding session in your real engineering tools</h2>
          </div>
          <p>
            Stop copying and pasting ticket descriptions, stack traces, and RFCs into chat boxes. Orch links directly
            to your source control and workspace tools through system-browser OAuth 2.0 and human-in-the-loop approval
            gates.
          </p>
        </header>
        <ConnectorGrid />
      </section>

      <div data-split="showcase">
        <article>
          <span data-pill="">Orch Desktop · macOS &amp; Windows</span>
          <h2>Full-repository engineering on your local machine or cloud workspaces.</h2>
          <p>
            Work directly on local repositories on your disk or switch to isolated cloud workspaces backed by your
            GitHub account. Orch indexes your project structure, runs terminal builds and tests, and presents clean
            multi-file diffs before any change is committed.
          </p>
          <ul>
            <li>
              <b>Apple Silicon, Intel &amp; Windows x64:</b> Native desktop performance with minimal memory overhead
              and OS keychain token storage.
            </li>
            <li>
              <b>Local &amp; Cloud Workspaces:</b> Seamlessly toggle between local directories and cloud-hosted GitHub
              branches inside the same interface.
            </li>
            <li>
              <b>Rich File &amp; Diff Inspection:</b> Inspect unified diffs, terminal test output, PDFs, spreadsheets,
              and architecture diagrams in place.
            </li>
          </ul>
          <menu>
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
            <Link href="/orch-code" data-btn="">
              Explore Desktop →
            </Link>
          </menu>
        </article>

        <article>
          <span data-pill="ok">Orch Mobile · Android ARM64</span>
          <h2>Steer cloud sessions, review diffs, and ship pull requests from your phone.</h2>
          <p>
            Orch Mobile connects to the same cloud workspaces, GitHub repositories, and OAuth connectors as Orch
            Desktop. Start a refactor at your desk, monitor test execution on your commute, and approve pull requests
            from anywhere.
          </p>
          <ul>
            <li>
              <b>Native Android ARM64 Build:</b> Signed 64-bit ARM APK with 16 KB page-size alignment and SHA-256
              verified in-app updates.
            </li>
            <li>
              <b>Persistent Cloud Workspaces:</b> Sessions continue running in the cloud even when your phone is locked
              or switching networks.
            </li>
            <li>
              <b>Voice &amp; Touch Steering:</b> Dictate architectural instructions, attach workspace context, and
              review file-by-file diffs on a touch-optimized layout.
            </li>
          </ul>
          <menu>
            <a href={DOWNLOAD_LINKS.androidApk} data-btn="ok">
              <AndroidIcon />
              <span>Download Android APK</span>
            </a>
            <Link href="/mobile" data-btn="">
              Explore Mobile →
            </Link>
          </menu>
        </article>
      </div>

      <section id="thinking" data-band="">
        <header>
          <div>
            <small>Calibrated Reasoning Depth · $20/Month Free Compute</small>
            <h2>Low, Medium, and High thinking modes built for real repository economics</h2>
          </div>
          <p>
            Every Orch user receives $20.00 USD in complimentary compute credit every month. Switch thinking depth on
            any turn so routine edits stay instant and deep architectural reasoning is deployed where it counts.
          </p>
        </header>
        <ThinkingTable />
      </section>

      <DispatchBanner />
    </main>
  )
}
