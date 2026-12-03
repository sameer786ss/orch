import { NextResponse } from 'next/server'

const REPO = 'sameer786ss/orch'
const APK_ASSET_NAME = 'Orch-arm64-v8a.apk'
const RELEASES_API_URL = `https://api.github.com/repos/${REPO}/releases?per_page=100`
const RELEASES_PAGE_URL = `https://github.com/${REPO}/releases`

interface GithubRelease {
  tag_name?: string
  draft?: boolean
  prerelease?: boolean
}

export async function GET() {
  try {
    const res = await fetch(RELEASES_API_URL, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Orch-Web-Download/1.0',
      },
      next: { revalidate: 300 },
    })

    if (res.ok) {
      const releases = (await res.json()) as GithubRelease[]
      const latestApp = releases.find(
        (r) => !r.draft && !r.prerelease && typeof r.tag_name === 'string' && r.tag_name.startsWith('app-v')
      )
      if (latestApp?.tag_name) {
        return NextResponse.redirect(
          `https://github.com/${REPO}/releases/download/${encodeURIComponent(latestApp.tag_name)}/${APK_ASSET_NAME}`,
          307
        )
      }
    }
  } catch {}

  return NextResponse.redirect(RELEASES_PAGE_URL, 307)
}
