export const DOWNLOAD_LINKS = {
  cloudWeb: 'https://code.orch.live',
  macArm64: 'https://github.com/sameer786ss/orch/releases/latest/download/Orch-macOS-arm64.dmg',
  macX64: 'https://github.com/sameer786ss/orch/releases/latest/download/Orch-macOS-x64.dmg',
  windowsExe: 'https://github.com/sameer786ss/orch/releases/latest/download/Orch-Windows-Setup.exe',
  // androidApk: 'https://github.com/sameer786ss/orch/releases/download/android-latest/Orch.apk',
  githubReleases: 'https://github.com/sameer786ss/orch/releases',
} as const

export type PlatformId = 'macos-arm64' | 'macos-x64' | 'windows-x64' | 'android-arm64'

export interface PlatformDownload {
  id: PlatformId
  platform: 'apple' | 'windows' | 'android'
  name: string
  subtitle: string
  arch: string
  artifact: string
  requirement: string
  href?: string
  primary?: boolean
  comingSoon?: boolean
}

export const PLATFORM_DOWNLOADS: readonly PlatformDownload[] = [
  {
    id: 'macos-arm64',
    platform: 'apple',
    name: 'macOS (Apple Silicon)',
    subtitle: 'Orch Desktop for M-series Macs',
    arch: 'arm64 · Disk Image',
    artifact: 'Orch-macOS-arm64.dmg',
    requirement: 'macOS 15.0+ (Apple Silicon)',
    href: DOWNLOAD_LINKS.macArm64,
    primary: true,
  },
  {
    id: 'macos-x64',
    platform: 'apple',
    name: 'macOS (Intel)',
    subtitle: 'Orch Desktop for Intel x64 Macs',
    arch: 'x64 · Disk Image',
    artifact: 'Orch-macOS-x64.dmg',
    requirement: 'macOS 15.0+ (Intel x64)',
    href: DOWNLOAD_LINKS.macX64,
  },
  {
    id: 'windows-x64',
    platform: 'windows',
    name: 'Windows',
    subtitle: 'Orch Desktop for Windows 11 & 10',
    arch: 'x64 · Desktop Installer',
    artifact: 'Orch-Windows-Setup.exe',
    requirement: 'Windows 10 / 11 (64-bit)',
    href: DOWNLOAD_LINKS.windowsExe,
    primary: true,
  },
  {
    id: 'android-arm64',
    platform: 'android',
    name: 'Android',
    subtitle: 'Orch Mobile for Android phones & tablets',
    arch: 'arm64-v8a · Signed APK',
    artifact: 'Orch.apk',
    requirement: 'Android 12+ (64-bit ARM)',
    // href: DOWNLOAD_LINKS.androidApk,
    comingSoon: true,
  },
] as const

export const CONNECTORS = [
  {
    id: 'github',
    name: 'GitHub',
    icon: '/connectors/github.svg',
    scope: 'Repositories, Branches & Pull Requests',
    summary:
      'Connect your GitHub account via system-browser OAuth to clone cloud repositories, inspect commit history, review multi-file diffs, and push verified branches and pull requests.',
  },
  {
    id: 'drive',
    name: 'Google Drive',
    icon: '/connectors/drive.svg',
    scope: 'Docs, RFCs & Architecture Specs',
    summary:
      'Ground engineering runs in your team’s actual RFCs, technical specifications, and spreadsheets with user-authorized OAuth scoping.',
  },
  {
    id: 'gmail',
    name: 'Gmail',
    icon: '/connectors/gmail.svg',
    scope: 'Customer Bug Threads & Alerts',
    summary:
      'Pull bug reports, stack traces, and production incident threads straight into your debugging session without manual copy-pasting.',
  },
  {
    id: 'jira',
    name: 'Jira',
    icon: '/connectors/jira.svg',
    scope: 'Issues, Epics & Acceptance Criteria',
    summary:
      'Read ticket requirements, link branch commits to issue keys, and stage ticket status transitions behind human approval gates.',
  },
  {
    id: 'slack',
    name: 'Slack',
    icon: '/connectors/slack.svg',
    scope: 'Engineering Channels & Threads',
    summary:
      'Turn incident discussion threads into reproducible test cases and post release summaries once verification passes.',
  },
] as const

export const THINKING_MODES = [
  {
    mode: 'Low Thinking',
    budget: 'Fast Turnaround',
    latency: 'Instant interactive',
    bestFor:
      'Single-file edits, UI adjustments, quick terminal diagnostics, and rapid iteration while conserving your $20/month compute balance.',
  },
  {
    mode: 'Medium Thinking',
    budget: 'Balanced Reasoning',
    latency: 'Multi-step execution',
    bestFor:
      'Multi-file feature implementation, pulling context across GitHub, Jira, and Google Drive connectors, and test-driven refactoring.',
  },
  {
    mode: 'High Thinking',
    budget: 'Deep Architecture',
    latency: 'Thorough verification',
    bestFor:
      'Complex concurrency debugging, cross-module architecture migrations, root-cause fault isolation, and security-critical code reviews.',
  },
] as const
