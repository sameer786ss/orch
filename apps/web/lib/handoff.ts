export type HandoffPlatform = 'desktop' | 'mobile' | 'web'

export type HandoffState =
  | { status: 'working' }
  | { status: 'done'; target: string }
  | { status: 'error'; message: string; target?: string }

const CONNECTOR_TARGET = 'orch://oauth/composio'
const WEB_OAUTH_CALLBACK_URL = 'https://code.orch.live/'

export function resolveHandoffPlatform(search: string): HandoffPlatform | null {
  const normalizedSearch = search.startsWith('?') ? search : search ? `?${search}` : ''
  const params = new URLSearchParams(normalizedSearch)
  const rawPlatform = params.get('platform')?.trim().toLowerCase()
  if (rawPlatform === 'web') return 'web'
  if (rawPlatform === 'mobile' || rawPlatform === 'android') return 'mobile'
  if (rawPlatform === 'desktop') return 'desktop'
  return null
}

export function resolveConnectorHandoff(
  search: string,
  platform: HandoffPlatform | null,
): HandoffState {
  if (!platform) {
    return {
      status: 'error',
      message: 'Missing required platform parameter. Start the integration flow again from Orch.',
    }
  }

  const normalizedSearch = search.startsWith('?') ? search : search ? `?${search}` : ''
  const params = new URLSearchParams(normalizedSearch)
  const rawStatus = params.get('status')?.trim().toLowerCase()
  const rawError = params.get('error_description')?.trim() || params.get('error')?.trim()
  const connectedId =
    params.get('connectedAccountId')?.trim() || params.get('connected_account_id')?.trim()

  if (
    rawStatus === 'success' ||
    rawStatus === 'connected' ||
    rawStatus === 'active' ||
    (!rawStatus && !rawError && connectedId)
  ) {
    if (platform === 'web') {
      return { status: 'done', target: `${WEB_OAUTH_CALLBACK_URL}?oauth=connector&status=success` }
    }
    return { status: 'done', target: `${CONNECTOR_TARGET}?status=success` }
  }

  if (rawStatus === 'failed' || rawStatus === 'error' || rawError) {
    const query = new URLSearchParams(
      platform === 'web'
        ? { oauth: 'connector', status: 'failed' }
        : { status: 'failed' },
    )
    if (rawError) query.set('message', rawError)
    const base = platform === 'web' ? WEB_OAUTH_CALLBACK_URL : CONNECTOR_TARGET
    return {
      status: 'error',
      message:
        rawError ||
        'The workspace connector authorization was not completed. Start it again from Orch.',
      target: `${base}?${query.toString()}`,
    }
  }

  return {
    status: 'error',
    message: 'The connection response was missing its status. Start it again from Orch.',
  }
}
