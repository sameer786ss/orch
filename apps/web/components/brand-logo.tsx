import Image from 'next/image'

export function BrandLogo({ className = 'size-8' }: { className?: string }) {
  return (
    <Image
      src="/icon-192.png"
      alt="Orch logo"
      width={32}
      height={32}
      priority
      className={`rounded-full object-contain ${className}`}
    />
  )
}
