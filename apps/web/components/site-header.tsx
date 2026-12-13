import Link from 'next/link'
import { ArrowUpRight } from 'lucide-react'
import { BrandLogo } from '@/components/brand-logo'
import { ModeToggle } from '@/components/mode-toggle'
import { SiteHeaderActions } from '@/components/site-header-actions'
import { Button } from '@/components/ui/button'
import { DOWNLOAD_LINKS } from '@/lib/content'

const NAV_LINKS = [
  { href: '/orch-code', label: 'Desktop' },
  { href: '/mobile', label: 'Mobile' },
  { href: '/#connectors', label: 'Connectors' },
  { href: '/security', label: 'Security' },
  { href: '/about', label: 'About' },
] as const

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 w-full border-b bg-background/95 backdrop-blur-sm">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <div className="flex items-center gap-6">
          <Link
            href="/"
            aria-label="Orch Home"
            className="flex items-center gap-2.5 text-lg font-semibold tracking-tight"
          >
            <BrandLogo className="size-8" />
            <span>Orch</span>
          </Link>

          <nav aria-label="Primary navigation" className="hidden items-center gap-1 md:flex">
            {NAV_LINKS.map((item) => (
              <Button
                key={item.href}
                variant="ghost"
                nativeButton={false}
                render={<Link href={item.href} />}
              >
                {item.label}
              </Button>
            ))}
          </nav>
        </div>

        <div className="flex items-center gap-2">
          <ModeToggle />

          <Button
            variant="outline"
            className="hidden sm:inline-flex"
            nativeButton={false}
            render={<a href={DOWNLOAD_LINKS.cloudWeb} />}
          >
            <span>Open Web</span>
            <ArrowUpRight className="size-4" />
          </Button>

          <SiteHeaderActions navLinks={NAV_LINKS} />
        </div>
      </div>
    </header>
  )
}
