export type HandoffKind = 'signin' | 'connector'
export type HandoffPlatform = 'desktop' | 'mobile' | 'web'

export type HandoffState =
  | { status: 'working' }
  | { status: 'done'; target: string }
  | { status: 'error'; message: string; target?: string }

const CONNECTOR_TARGET = 'orch://oauth/composio'
const SIGNIN_TARGET = 'orch://auth-callback'
const WEB_OAUTH_CALLBACK_URL = 'https://code.orch.live/'
const WEB_SIGNIN_CALLBACK_URL = 'https://code.orch.live/auth-callback'

export function resolveHandoffPlatform(search: string, userAgent?: string): HandoffPlatform {
  const normalizedSearch = search.startsWith('?') ? search : search ? `?${search}` : ''
  const params = new URLSearchParams(normalizedSearch)
  const rawPlatform = params.get('platform')?.trim().toLowerCase()
  if (rawPlatform === 'web') return 'web'
  if (rawPlatform === 'mobile' || rawPlatform === 'android') return 'mobile'
  if (rawPlatform === 'desktop') return 'desktop'
  if (userAgent && /android|iphone|ipad|ipod|mobile/i.test(userAgent)) {
    return 'mobile'
  }
  return 'desktop'
}

export function resolveHandoff(
  kind: HandoffKind,
  search: string,
  platform: HandoffPlatform = 'desktop',
): HandoffState {
  const normalizedSearch = search.startsWith('?') ? search : search ? `?${search}` : ''
  const params = new URLSearchParams(normalizedSearch)

  if (kind === 'connector') {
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
      if (platform === 'web') {
        const webQuery = new URLSearchParams({ oauth: 'connector', status: 'failed' })
        if (rawError) webQuery.set('message', rawError)
        return {
          status: 'error',
          message: rawError || 'The workspace connector authorization was not completed. Start it again from Orch.',
          target: `${WEB_OAUTH_CALLBACK_URL}?${webQuery.toString()}`,
        }
      }
      return {
        status: 'error',
        message: rawError || 'The workspace connector authorization was not completed. Start it again from Orch.',
        target: `${CONNECTOR_TARGET}?status=failed`,
      }
    }

    return {
      status: 'error',
      message: 'The connection response was missing its status. Start it again from Orch.',
    }
  }

  const targetBase = platform === 'web' ? WEB_SIGNIN_CALLBACK_URL : SIGNIN_TARGET

  const error = params.get('error')?.trim()
  const errorDescription = params.get('error_description')?.trim()
  if (error && error.length > 0) {
    return {
      status: 'error',
      message: errorDescription && errorDescription.length > 0 ? errorDescription : error,
      target: `${targetBase}${normalizedSearch}`,
    }
  }

  const code = params.get('code')?.trim()
  if (code && code.length > 0) {
    return {
      status: 'done',
      target: `${targetBase}${normalizedSearch}`,
    }
  }

  return {
    status: 'error',
    message: `No authorization code was received. Initiate the sign-in flow from ${
      platform === 'web' ? 'Orch Web' : platform === 'mobile' ? 'Orch Mobile' : 'Orch Desktop'
    }.`,
  }
}
