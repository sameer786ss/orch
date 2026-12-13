'use client'

import { useEffect } from 'react'
import { initWebSentry } from '@/lib/sentry'

export function SentryInit() {
  useEffect(() => {
    initWebSentry()
  }, [])

  return null
}
