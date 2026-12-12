'use client'

import Link from 'next/link'
import { ArrowUpRight, ChevronDown, Menu } from 'lucide-react'
import { BrandLogo } from '@/components/brand-logo'
import { AndroidIcon, AppleIcon, WindowsIcon } from '@/components/icons'
import { ModeToggle } from '@/components/mode-toggle'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Separator } from '@/components/ui/separator'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet'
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

          <DropdownMenu>
            <DropdownMenuTrigger render={<Button className="hidden sm:inline-flex" />}>
              <span>Download</span>
              <ChevronDown className="size-4" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64 min-w-64">
              <DropdownMenuGroup>
                <DropdownMenuLabel>Desktop</DropdownMenuLabel>
                <DropdownMenuItem render={<a href={DOWNLOAD_LINKS.macArm64} />}>
                  <AppleIcon />
                  <span>macOS (Apple Silicon)</span>
                </DropdownMenuItem>
                <DropdownMenuItem render={<a href={DOWNLOAD_LINKS.macX64} />}>
                  <AppleIcon />
                  <span>macOS (Intel x64)</span>
                </DropdownMenuItem>
                <DropdownMenuItem render={<a href={DOWNLOAD_LINKS.windowsExe} />}>
                  <WindowsIcon />
                  <span>Windows (x64)</span>
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuLabel>Mobile</DropdownMenuLabel>
                <DropdownMenuItem render={<a href={DOWNLOAD_LINKS.androidApk} />}>
                  <AndroidIcon />
                  <span>Android (ARM64 APK)</span>
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>

          <Sheet>
            <SheetTrigger
              render={
                <Button
                  variant="outline"
                  size="icon"
                  className="md:hidden"
                  aria-label="Open navigation menu"
                />
              }
            >
              <Menu className="size-4" />
            </SheetTrigger>
            <SheetContent side="right" className="w-80">
              <SheetHeader>
                <SheetTitle className="flex items-center gap-2.5">
                  <BrandLogo className="size-7" />
                  <span>Orch</span>
                </SheetTitle>
                <SheetDescription>Agentic engineering across Desktop and Mobile.</SheetDescription>
              </SheetHeader>
              <Separator />
              <nav aria-label="Mobile navigation" className="flex flex-col gap-1 px-4">
                {NAV_LINKS.map((item) => (
                  <SheetClose
                    key={item.href}
                    render={
                      <Button
                        variant="ghost"
                        className="justify-start"
                        nativeButton={false}
                        render={<Link href={item.href} />}
                      />
                    }
                  >
                    {item.label}
                  </SheetClose>
                ))}
              </nav>
              <Separator />
              <div className="flex flex-col gap-2 px-4">
                <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Web &amp; Downloads</p>
                <Button variant="outline" nativeButton={false} render={<a href={DOWNLOAD_LINKS.cloudWeb} />}>
                  <span>Open Orch Web</span>
                  <ArrowUpRight className="size-4" />
                </Button>
                <Button nativeButton={false} render={<a href={DOWNLOAD_LINKS.macArm64} />}>
                  <AppleIcon />
                  <span>macOS (Apple Silicon)</span>
                </Button>
                <Button variant="outline" nativeButton={false} render={<a href={DOWNLOAD_LINKS.macX64} />}>
                  <AppleIcon />
                  <span>macOS (Intel x64)</span>
                </Button>
                <Button variant="outline" nativeButton={false} render={<a href={DOWNLOAD_LINKS.windowsExe} />}>
                  <WindowsIcon />
                  <span>Windows (x64)</span>
                </Button>
                <Button variant="secondary" nativeButton={false} render={<a href={DOWNLOAD_LINKS.androidApk} />}>
                  <AndroidIcon />
                  <span>Android (ARM64 APK)</span>
                </Button>
              </div>
            </SheetContent>
          </Sheet>
        </div>
      </div>
    </header>
  )
}
