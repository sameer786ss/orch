'use client'

import Link from 'next/link'
import { ArrowUpRight, ChevronDown, Menu } from 'lucide-react'
import { BrandLogo } from '@/components/brand-logo'
import { AndroidIcon, AppleIcon, WindowsIcon } from '@/components/icons'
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

export function SiteHeaderActions({
  navLinks,
}: {
  navLinks: ReadonlyArray<{ readonly href: string; readonly label: string }>
}) {
  return (
    <>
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
            {/* <DropdownMenuItem render={<a href={DOWNLOAD_LINKS.androidApk} />}>
              <AndroidIcon />
              <span>Android (ARM64 APK)</span>
            </DropdownMenuItem> */}
            <DropdownMenuItem disabled>
              <AndroidIcon />
              <span>Android (Coming Soon)</span>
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
            {navLinks.map((item) => (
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
            {/* <Button variant="secondary" nativeButton={false} render={<a href={DOWNLOAD_LINKS.androidApk} />}>
              <AndroidIcon />
              <span>Android (ARM64 APK)</span>
            </Button> */}
            <Button variant="secondary" disabled>
              <AndroidIcon />
              <span>Android (Coming Soon)</span>
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    </>
  )
}
