import { createOrchClient } from '@orch/api-client'
import { DEFAULT_CLOUD_API_URL } from '@orch/protocol'
import { NextResponse } from 'next/server'

export async function GET() {
  const baseUrl = (process.env.NEXT_PUBLIC_CLOUD_API_URL || DEFAULT_CLOUD_API_URL)
    .trim()
    .replace(/\/+$/, '')

  const client = createOrchClient({
    baseUrl,
    getToken: () => null,
  })

  const { data, response } = await client.GET('/v1/releases/android')
  if (!response.ok || !data?.downloadUrl) {
    return NextResponse.json(
      { error: 'Latest Android release is temporarily unavailable' },
      { status: 503 },
    )
  }

  return NextResponse.redirect(data.downloadUrl, 307)
}
