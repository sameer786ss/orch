import { NextResponse } from 'next/server'

const REPO = 'sameer786ss/orch'
const APK_ASSET_NAME = 'Orch-arm64-v8a.apk'
const LATEST_MANIFEST_URL = `https://github.com/${REPO}/releases/download/app-latest/app-latest.json`
const LATEST_APK_URL = `https://github.com/${REPO}/releases/download/app-latest/${APK_ASSET_NAME}`

interface ReleaseManifest {
  apkUrl?: string
  tag?: string
}

export async function GET() {
  try {
    const res = await fetch(LATEST_MANIFEST_URL, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Orch-Web-Download/1.0',
      },
      next: { revalidate: 300 },
    })

    if (res.ok) {
      const manifest = (await res.json()) as ReleaseManifest
      if (typeof manifest.apkUrl === 'string' && manifest.apkUrl.startsWith('https://github.com/')) {
        return NextResponse.redirect(manifest.apkUrl, 307)
      }
      if (typeof manifest.tag === 'string' && manifest.tag.startsWith('app-v')) {
        return NextResponse.redirect(
          `https://github.com/${REPO}/releases/download/${encodeURIComponent(manifest.tag)}/${APK_ASSET_NAME}`,
          307
        )
      }
    }
  } catch {}

  return NextResponse.redirect(LATEST_APK_URL, 307)
}
