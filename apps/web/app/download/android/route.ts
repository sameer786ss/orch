import { NextResponse } from 'next/server'

const REPO = 'sameer786ss/orch'
const APK_ASSET_NAME = 'Orch-arm64-v8a.apk'
const FALLBACK_RELEASES_URL = `https://github.com/${REPO}/releases`

interface GithubReleaseItem {
  tag_name?: string
  draft?: boolean
  prerelease?: boolean
}

export async function GET() {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=50`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Orch-Web-Download/1.0',
      },
      next: { revalidate: 300 },
    })

    if (res.ok) {
      const releases = (await res.json()) as GithubReleaseItem[]
      const match = releases.find(
        (r) => !r.draft && !r.prerelease && typeof r.tag_name === 'string' && r.tag_name.startsWith('app-v')
      )
      if (match?.tag_name) {
        return NextResponse.redirect(
          `https://github.com/${REPO}/releases/download/${encodeURIComponent(match.tag_name)}/${APK_ASSET_NAME}`,
          307
        )
      }
    }
  } catch {
    // Fall back to GitHub releases page if upstream API is unreachable
  }

  return NextResponse.redirect(FALLBACK_RELEASES_URL, 307)
}
