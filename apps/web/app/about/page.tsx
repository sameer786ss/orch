import type { Metadata } from 'next'
import Link from 'next/link'
import { DispatchBanner, DownloadButtons, JsonLd, LegalHubList } from '../../components/ui'
import { buildBreadcrumbJsonLd, buildPageMetadata } from '../../lib/seo'

export const metadata: Metadata = buildPageMetadata({
  title: 'About Orch — Agentic Engineering Workspace for Desktop & Mobile',
  description:
    'Learn about Orch, our native agentic software engineering workspace for macOS, Windows, and Android, our $20/month universal developer compute commitment, and our privacy governance.',
  path: '/about',
  keywords: [
    'About Orch',
    'Sameer Orch',
    'Orch mission',
    'agentic software engineering workspace',
  ],
})

const breadcrumbJsonLd = buildBreadcrumbJsonLd([
  { name: 'Orch', path: '/' },
  { name: 'About Orch', path: '/about' },
])

export default function AboutPage() {
  return (
    <main>
      <JsonLd data={breadcrumbJsonLd} />
      <div data-split="hero">
        <article>
          <span data-pill="ok">Independent Software Engineering Organization</span>
          <h1>We build Orch for engineers shipping across Desktop and Mobile.</h1>
          <p>
            Orch is an independent software engineering organization founded by Sameer. We build <b>Orch</b>—a native
            agentic software engineering workspace for <b>macOS</b>, <b>Windows</b>, and <b>Android</b> that connects
            directly to your repositories and collaboration tools.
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
            Direct Contact &amp; Inquiries: <a href="mailto:sameer@orch.live">sameer@orch.live</a>
          </small>
        </article>

        <aside>
          <h2>Core Commitments</h2>
          <ul>
            <li>
              <b>Native Performance Across Devices:</b> Orch is engineered from a shared Rust core for macOS (Apple
              Silicon &amp; Intel), Windows (x64), and Android (ARM64).
            </li>
            <li>
              <b>Universal Developer Access ($20/Month Free):</b> Every registered Orch user receives $20.00 USD of
              complimentary compute credit every month at zero cost.
            </li>
            <li>
              <b>Uncompromising Data Privacy:</b> Your proprietary source code, documents, and communications belong
              exclusively to you. Orch never trains generalized AI models on your private workspace data.
            </li>
            <li>
              <b>Full Regulatory &amp; Platform Compliance:</b> Orch adheres strictly to the Google API Services User
              Data Policy (Limited Use), GDPR, CCPA/CPRA, and zero-ad-tracker delivery across our website and apps.
            </li>
          </ul>
        </aside>
      </div>

      <div data-split="legal">
        <article>
          <h2>1. Why We Built Orch</h2>
          <p>
            Modern software engineering spans local repositories, cloud branches, design documents, issue trackers, and
            team channels. Yet most developer tools trap you inside a single desktop editor or require constant manual
            copy-pasting between browser tabs and chat windows.
          </p>
          <p>
            Orch unifies local and cloud engineering into one cohesive workspace across <b>Orch Desktop</b> (macOS &amp;
            Windows) and <b>Orch Mobile</b> (Android). Whether you are refactoring a local codebase at your desk or
            reviewing diffs and shipping a pull request from your phone, your projects, connectors, and sessions stay in
            sync.
          </p>

          <h2>2. The $20/Month Universal Compute Grant</h2>
          <p>
            Orch combines a structured multi-file engineering environment with calibrated <b>Low, Medium, and High</b>{' '}
            thinking modes and user-authorized connectors for <b>GitHub, Google Drive, Gmail, Jira, and Slack</b>.
          </p>
          <p>
            We believe every software engineer, student, and independent builder should be able to run an agentic
            workspace on real repositories without financial friction. That is why Orch provides every user with $20.00
            USD of complimentary monthly compute credit at zero cost. By pairing transparent token accounting with
            per-turn thinking modes, Orch enables developers to complete hundreds of real engineering tasks each month
            within their free allocation.
          </p>

          <h2>3. Governance, Privacy &amp; Industry Compliance</h2>
          <p>
            Building software that connects to a developer’s source control, issue trackers, documents, and email
            requires the highest level of institutional trust. Orch is structured from the ground up around strict
            compliance and data minimization:
          </p>
          <ul>
            <li>
              <b>Google OAuth &amp; Limited Use Compliance:</b> Whenever a user links Google Workspace services (such as
              Google Drive or Gmail) to Orch, access is governed by explicit user consent and adheres strictly to the
              Google API Services User Data Policy, including all Limited Use requirements. Workspace data is never used
              for advertising, never sold to third parties, and never used to train AI models.
            </li>
            <li>
              <b>Zero Ad Scripts &amp; Strict CSP:</b> Both our public website and our desktop and mobile applications
              run without third-party advertising scripts, behavioral tracking pixels, or data brokers.
            </li>
            <li>
              <b>Global Privacy Rights:</b> We honor data access, portability, correction, and erasure requests from
              users worldwide under GDPR, UK GDPR, CCPA/CPRA, and applicable international privacy laws.
            </li>
          </ul>

          <h2 id="contact">4. Contacting Orch</h2>
          <p>
            We welcome direct communication from developers, security auditors, and engineering teams. Every message
            sent to our official contact address is reviewed directly by our core team:
          </p>
          <ul>
            <li>
              <b>General Inquiries, Support &amp; Feedback:</b>{' '}
              <a href="mailto:sameer@orch.live">sameer@orch.live</a>
            </li>
            <li>
              <b>Privacy, Data Protection (DPO) &amp; OAuth Compliance:</b>{' '}
              <a href="mailto:sameer@orch.live">sameer@orch.live</a>
            </li>
            <li>
              <b>Security Advisories &amp; Responsible Disclosure:</b>{' '}
              <a href="mailto:sameer@orch.live">sameer@orch.live</a>
            </li>
          </ul>
        </article>

        <aside>
          <h2>Organization Details</h2>
          <p>
            <b>Name:</b> Orch
          </p>
          <p>
            <b>Founder &amp; Lead:</b> Sameer
          </p>
          <p>
            <b>Contact Desk:</b> <a href="mailto:sameer@orch.live">sameer@orch.live</a>
          </p>
          <p>
            <b>Applications:</b> Orch Desktop (macOS &amp; Windows) &amp; Orch Mobile (Android)
          </p>
          <h2>Legal &amp; Compliance Hub</h2>
          <LegalHubList current="about" />
        </aside>
      </div>

      <DispatchBanner />
    </main>
  )
}
