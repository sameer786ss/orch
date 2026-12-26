import type { ReactNode } from 'react'
import Image from 'next/image'
import Link from 'next/link'
import { ArrowRight, Download } from 'lucide-react'
import { AndroidIcon, AppleIcon, PlatformLogo, WindowsIcon } from '@/components/icons'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CONNECTORS, DOWNLOAD_LINKS, PLATFORM_DOWNLOADS, THINKING_MODES } from '@/lib/content'

export function PageShell({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto w-full max-w-6xl space-y-12 px-4 py-10 sm:px-6 lg:px-8">
      {children}
    </main>
  )
}

export function PageHero({
  kicker,
  title,
  description,
  metrics,
  actions,
  footnote,
}: {
  kicker: string
  title: string
  description: ReactNode
  metrics: ReadonlyArray<readonly [string, string]>
  actions?: ReactNode
  footnote?: ReactNode
}) {
  return (
    <section className="max-w-3xl space-y-6">
      <p className="text-sm font-medium text-primary">{kicker}</p>
      <h1>{title}</h1>
      <p className="text-lg text-muted-foreground">{description}</p>

      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        {metrics.map(([value, label]) => (
          <div key={value} className="rounded-lg border bg-card px-4 py-3">
            <dt className="text-lg font-semibold text-foreground">{value}</dt>
            <dd className="text-sm text-muted-foreground">{label}</dd>
          </div>
        ))}
      </dl>

      {actions}

      {footnote && <div className="text-sm text-muted-foreground">{footnote}</div>}
    </section>
  )
}

export function PageSection({
  id,
  kicker,
  title,
  description,
  children,
}: {
  id?: string
  kicker: string
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <section id={id} className="scroll-mt-20 space-y-6 border-t pt-10">
      <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
        <div className="space-y-1.5">
          <p className="text-sm font-medium text-primary">{kicker}</p>
          <h2>{title}</h2>
        </div>
        {description && <p className="max-w-xl text-muted-foreground">{description}</p>}
      </div>
      {children}
    </section>
  )
}

export function LegalArticle({ children }: { children: ReactNode }) {
  return (
    <article className="space-y-8 text-muted-foreground lg:col-span-8 [&_a]:font-medium [&_a]:text-foreground [&_a]:underline [&_a]:underline-offset-4 [&_h2]:mb-3 [&_h2]:text-foreground [&_section]:space-y-3 [&_strong]:font-medium [&_strong]:text-foreground [&_ul]:list-disc [&_ul]:space-y-2 [&_ul]:pl-5">
      {children}
    </article>
  )
}

export function DownloadButtons({ includeMobile = true }: { includeMobile?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button size="lg" nativeButton={false} render={<a href={DOWNLOAD_LINKS.macArm64} />}>
        <AppleIcon />
        <span>macOS (Apple Silicon)</span>
      </Button>
      <Button size="lg" variant="outline" nativeButton={false} render={<a href={DOWNLOAD_LINKS.macX64} />}>
        <AppleIcon />
        <span>macOS (Intel)</span>
      </Button>
      <Button size="lg" variant="outline" nativeButton={false} render={<a href={DOWNLOAD_LINKS.windowsExe} />}>
        <WindowsIcon />
        <span>Windows (x64)</span>
      </Button>
      {includeMobile && (
        /* <Button size="lg" variant="secondary" nativeButton={false} render={<a href={DOWNLOAD_LINKS.androidApk} />}>
          <AndroidIcon />
          <span>Android (ARM64 APK)</span>
        </Button> */
        <Button size="lg" variant="secondary" disabled>
          <AndroidIcon />
          <span>Android (Coming Soon)</span>
        </Button>
      )}
    </div>
  )
}

export function PlatformDownloadGrid() {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {PLATFORM_DOWNLOADS.map((item) => (
        <Card key={item.id} className="flex flex-col justify-between">
          <CardHeader>
            <div className="flex items-center justify-between gap-2">
              <span className="flex size-10 items-center justify-center rounded-lg border bg-muted text-foreground">
                <PlatformLogo platform={item.platform} className="size-5" />
              </span>
              {item.comingSoon ? (
                <Badge variant="secondary">Coming Soon</Badge>
              ) : (
                item.primary && <Badge variant="secondary">Recommended</Badge>
              )}
            </div>
            <CardTitle className="pt-2">{item.name}</CardTitle>
            <CardDescription>{item.subtitle}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <Separator />
            <dl className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">Format</dt>
                <dd className="font-medium text-foreground">{item.arch}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">Package</dt>
                <dd className="truncate font-mono text-xs text-foreground">{item.artifact}</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">System</dt>
                <dd className="text-right text-foreground">{item.requirement}</dd>
              </div>
            </dl>
          </CardContent>
          <CardFooter className="bg-transparent pt-2 pb-5">
            {item.comingSoon || !item.href ? (
              <Button className="w-full" variant="outline" disabled>
                <span>Coming Soon</span>
              </Button>
            ) : (
              <Button
                className="w-full"
                variant={item.primary ? 'default' : 'outline'}
                nativeButton={false}
                render={<a href={item.href} />}
              >
                <Download className="size-4" />
                <span>Download</span>
              </Button>
            )}
          </CardFooter>
        </Card>
      ))}
    </div>
  )
}

export function ConnectorGrid() {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {CONNECTORS.map((connector) => (
        <Card key={connector.id}>
          <CardHeader>
            <div className="flex items-center gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-background p-2">
                <Image
                  src={connector.icon}
                  alt={`${connector.name} logo`}
                  width={24}
                  height={24}
                  unoptimized
                  className="size-5 object-contain"
                />
              </span>
              <div className="min-w-0">
                <CardTitle>{connector.name}</CardTitle>
                <CardDescription className="truncate">{connector.scope}</CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <p className="text-sm text-muted-foreground">{connector.summary}</p>
          </CardContent>
        </Card>
      ))}
    </div>
  )
}

export function ThinkingTable() {
  return (
    <Tabs defaultValue="all" className="w-full">
      <TabsList className="mb-4 h-10 p-1">
        <TabsTrigger value="all" className="px-3">
          Compare All
        </TabsTrigger>
        {THINKING_MODES.map((m) => (
          <TabsTrigger key={m.mode} value={m.mode} className="px-3">
            {m.mode.replace(' Thinking', '')}
          </TabsTrigger>
        ))}
      </TabsList>

      <TabsContent value="all">
        <div className="grid gap-4 md:grid-cols-3">
          {THINKING_MODES.map((m) => (
            <Card key={m.mode}>
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <CardTitle>{m.mode}</CardTitle>
                  <Badge variant="outline">{m.budget}</Badge>
                </div>
                <CardDescription>Profile: {m.latency}</CardDescription>
              </CardHeader>
              <CardContent>
                <p className="text-sm text-muted-foreground">{m.bestFor}</p>
              </CardContent>
            </Card>
          ))}
        </div>
      </TabsContent>

      {THINKING_MODES.map((m) => (
        <TabsContent key={m.mode} value={m.mode}>
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle>{m.mode}</CardTitle>
                <div className="flex items-center gap-2">
                  <Badge variant="secondary">{m.budget}</Badge>
                  <Badge variant="outline">{m.latency}</Badge>
                </div>
              </div>
              <CardDescription>
                Optimized for calibrated reasoning inside your $20/month free compute grant.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <p className="text-muted-foreground">{m.bestFor}</p>
            </CardContent>
          </Card>
        </TabsContent>
      ))}
    </Tabs>
  )
}

const FAQ_ITEMS = [
  {
    q: 'How does the $20/month complimentary compute credit work?',
    a: 'Every registered Orch account starts each month with $20.00 USD in model compute credit across Orch Desktop and Orch Mobile. You can switch between Low, Medium, and High thinking modes per turn to stretch credits across hundreds of tasks.',
  },
  {
    q: 'Does Orch train AI models on my private repositories or workspace data?',
    a: 'No. Orch enforces strict zero-training commitments on your source code, GitHub pull requests, Google Drive files, Gmail threads, Jira issues, and Slack messages.',
  },
  {
    q: 'How do OAuth sign-in and workspace connectors return to the app?',
    a: 'Authentication and connector consent always open in your default browser with passkey and 2FA support. Once authorized, you are returned directly to Orch Desktop or Orch Mobile.',
  },
  {
    q: 'Can I switch between Orch Desktop and Orch Mobile on the same project?',
    a: 'Yes. Cloud workspaces, GitHub connections, and authorized workspace connectors stay synced across macOS, Windows, and Android under your account.',
  },
] as const

export function FaqSection() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Frequently Asked Questions</CardTitle>
        <CardDescription>Key details about compute credits, OAuth security, and Desktop + Mobile sync.</CardDescription>
      </CardHeader>
      <CardContent>
        <Accordion>
          {FAQ_ITEMS.map((item, idx) => (
            <AccordionItem key={item.q} value={`faq-${idx}`}>
              <AccordionTrigger className="py-3.5 text-base font-medium">{item.q}</AccordionTrigger>
              <AccordionContent className="text-sm text-muted-foreground">{item.a}</AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      </CardContent>
    </Card>
  )
}

export function LegalHubList({ current }: { current?: string }) {
  const items = [
    ['privacy', 'Privacy Policy', 'Google API Limited Use, zero training & GDPR/CCPA rights', '/privacy'],
    ['terms', 'Terms of Service', 'Software license, 100% code ownership & $20/mo compute terms', '/terms'],
    ['cookies', 'Cookie Policy & Disclaimer', 'Zero third-party trackers & strict first-party policy', '/cookies'],
    ['security', 'Security & OAuth Governance', 'OAuth 2.0, credential protection & connector scope', '/security'],
    ['about', 'About & Contact', 'Mission, universal compute grant & direct contact desk', '/about'],
  ] as const

  return (
    <div className="flex flex-col gap-2">
      {items.map(([id, title, desc, href]) => {
        const active = current === id
        return (
          <Link
            key={id}
            href={href}
            aria-current={active ? 'page' : undefined}
            className={
              active
                ? 'flex items-start justify-between gap-3 rounded-lg border border-primary/50 bg-primary/5 p-3.5 transition-colors'
                : 'flex items-start justify-between gap-3 rounded-lg border bg-card p-3.5 transition-colors hover:bg-muted/60'
            }
          >
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-foreground">{title}</span>
                {active && <Badge variant="secondary">Current</Badge>}
              </div>
              <p className="text-sm text-muted-foreground">{desc}</p>
            </div>
            <ArrowRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          </Link>
        )
      })}
    </div>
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
    <Card className="border-primary/25 bg-muted/40">
      <CardContent className="flex flex-col justify-between gap-6 px-6 py-8 md:flex-row md:items-center">
        <div className="max-w-xl space-y-2">
          <h2>{heading}</h2>
          <p className="text-muted-foreground">{description}</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button size="lg" nativeButton={false} render={<a href={DOWNLOAD_LINKS.macArm64} />}>
            <AppleIcon />
            <span>macOS (ARM64)</span>
          </Button>
          <Button size="lg" variant="outline" nativeButton={false} render={<a href={DOWNLOAD_LINKS.macX64} />}>
            <AppleIcon />
            <span>macOS (Intel)</span>
          </Button>
          <Button size="lg" variant="outline" nativeButton={false} render={<a href={DOWNLOAD_LINKS.windowsExe} />}>
            <WindowsIcon />
            <span>Windows</span>
          </Button>
          {/* <Button size="lg" variant="secondary" nativeButton={false} render={<a href={DOWNLOAD_LINKS.androidApk} />}>
            <AndroidIcon />
            <span>Android</span>
          </Button> */}
          <Button size="lg" variant="secondary" disabled>
            <AndroidIcon />
            <span>Android (Coming Soon)</span>
          </Button>
        </div>
      </CardContent>
    </Card>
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
