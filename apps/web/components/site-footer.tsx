import Link from 'next/link'
import { BrandLogo } from '@/components/brand-logo'
import { Separator } from '@/components/ui/separator'
import { DOWNLOAD_LINKS } from '@/lib/content'

export function SiteFooter() {
  return (
    <footer className="border-t bg-muted/30">
      <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 lg:px-8">
        <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-3">
            <Link href="/" className="inline-flex items-center gap-2.5 text-lg font-semibold tracking-tight">
              <BrandLogo className="size-7" />
              <span>Orch</span>
            </Link>
            <p className="text-sm text-muted-foreground">
              Native agentic software engineering workspace for macOS, Windows, and Android. Connect GitHub, Google
              Drive, Gmail, Jira, and Slack with $20/month in complimentary compute credit.
            </p>
            <p className="text-sm text-muted-foreground">
              Contact:{' '}
              <a
                href="mailto:sameer@orch.live"
                className="font-medium text-foreground underline-offset-4 hover:underline"
              >
                sameer@orch.live
              </a>
            </p>
          </div>

          <nav aria-label="Direct platform downloads" className="flex flex-col gap-2 text-sm">
            <span className="font-semibold text-foreground">Downloads</span>
            <a href={DOWNLOAD_LINKS.macArm64} className="text-muted-foreground transition-colors hover:text-foreground">
              macOS (Apple Silicon DMG)
            </a>
            <a href={DOWNLOAD_LINKS.macX64} className="text-muted-foreground transition-colors hover:text-foreground">
              macOS (Intel DMG)
            </a>
            <a href={DOWNLOAD_LINKS.windowsExe} className="text-muted-foreground transition-colors hover:text-foreground">
              Windows (x64 Setup)
            </a>
            {/* <a href={DOWNLOAD_LINKS.androidApk} className="text-muted-foreground transition-colors hover:text-foreground">
              Android (ARM64 APK)
            </a> */}
            <span className="text-muted-foreground/70">
              Android (Coming Soon)
            </span>
          </nav>

          <nav aria-label="Product and workspace pages" className="flex flex-col gap-2 text-sm">
            <span className="font-semibold text-foreground">Product</span>
            <Link href="/orch-code" className="text-muted-foreground transition-colors hover:text-foreground">
              Orch Desktop
            </Link>
            <Link href="/mobile" className="text-muted-foreground transition-colors hover:text-foreground">
              Orch Mobile
            </Link>
            <Link href="/#connectors" className="text-muted-foreground transition-colors hover:text-foreground">
              Workspace Connectors
            </Link>
            <Link href="/#thinking" className="text-muted-foreground transition-colors hover:text-foreground">
              Thinking Modes
            </Link>
            <a
              href={DOWNLOAD_LINKS.githubReleases}
              rel="noopener noreferrer"
              className="text-muted-foreground transition-colors hover:text-foreground"
            >
              Release Archives
            </a>
          </nav>

          <nav aria-label="Legal, privacy, and compliance" className="flex flex-col gap-2 text-sm">
            <span className="font-semibold text-foreground">Legal &amp; Trust</span>
            <Link href="/privacy" className="text-muted-foreground transition-colors hover:text-foreground">
              Privacy Policy
            </Link>
            <Link href="/terms" className="text-muted-foreground transition-colors hover:text-foreground">
              Terms of Service
            </Link>
            <Link href="/cookies" className="text-muted-foreground transition-colors hover:text-foreground">
              Cookie Policy
            </Link>
            <Link href="/security" className="text-muted-foreground transition-colors hover:text-foreground">
              Security &amp; OAuth
            </Link>
            <Link href="/about" className="text-muted-foreground transition-colors hover:text-foreground">
              About &amp; Contact
            </Link>
          </nav>
        </div>

        <Separator className="my-6" />

        <div className="flex flex-col justify-between gap-2 text-sm text-muted-foreground sm:flex-row sm:items-center">
          <span>© 2026 Orch. All rights reserved.</span>
          <span>Google API Services User Data Policy (Limited Use) compliant · Zero model training on user code</span>
        </div>
      </div>
    </footer>
  )
}
