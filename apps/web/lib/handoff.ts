export type HandoffKind = 'signin' | 'connector' | 'github'
export type HandoffPlatform = 'desktop' | 'mobile' | 'web'

export type HandoffState =
  | { status: 'working' }
  | { status: 'done'; target: string }
  | { status: 'error'; message: string; target?: string }

const CONNECTOR_TARGET = 'orch://oauth/composio'
const GITHUB_TARGET = 'orch://oauth/github'
const SIGNIN_TARGET = 'orch://auth-callback'
const WEB_OAUTH_CALLBACK_URL = 'https://code.orch.live/oauth-complete.html'

export function resolveHandoffPlatform(search: string, userAgent?: string): HandoffPlatform {
  const normalizedSearch = search.startsWith('?') ? search : search ? `?${search}` : ''
  const params = new URLSearchParams(normalizedSearch)
  const rawPlatform = params.get('platform')?.trim().toLowerCase()
  if (rawPlatform === 'web') return 'web'
  if (rawPlatform === 'mobile') return 'mobile'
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

  if (kind === 'github') {
    const rawStatus = params.get('status')?.trim().toLowerCase()
    const status = rawStatus === 'success' ? 'success' : rawStatus === 'failed' ? 'failed' : null
    if (!status) {
      return {
        status: 'error',
        message: 'The GitHub authorization response was incomplete. Start it again from Orch.',
      }
    }
    const query = new URLSearchParams({ status })
    const login = params.get('login')?.trim()
    const message = params.get('message')?.trim()
    if (login) query.set('login', login)
    if (message) query.set('message', message)

    if (platform === 'web') {
      const webQuery = new URLSearchParams(query)
      webQuery.set('oauth', 'github')
      const target = `${WEB_OAUTH_CALLBACK_URL}?${webQuery.toString()}`
      if (status === 'success') {
        return { status: 'done', target }
      }
      return {
        status: 'error',
        message: message || 'GitHub connection was not completed. Start it again from Orch.',
        target,
      }
    }

    if (status === 'success') {
      return { status: 'done', target: `${GITHUB_TARGET}?${query.toString()}` }
    }
    return {
      status: 'error',
      message: message || 'GitHub connection was not completed. Start it again from Orch.',
      target: `${GITHUB_TARGET}?${query.toString()}`,
    }
  }

  if (kind === 'connector') {
    const rawStatus = params.get('status')?.trim().toLowerCase()
    const rawError = params.get('error_description')?.trim() || params.get('error')?.trim()
    const connectedId =
      params.get('connectedAccountId')?.trim() || params.get('connected_account_id')?.trim()

    if (rawStatus === 'success' || rawStatus === 'active' || (!rawStatus && !rawError && connectedId)) {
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

  const error = params.get('error')?.trim()
  const errorDescription = params.get('error_description')?.trim()
  if (error && error.length > 0) {
    return {
      status: 'error',
      message: errorDescription && errorDescription.length > 0 ? errorDescription : error,
      target: `${SIGNIN_TARGET}${normalizedSearch}`,
    }
  }

  const code = params.get('code')?.trim()
  if (code && code.length > 0) {
    return {
      status: 'done',
      target: `${SIGNIN_TARGET}${normalizedSearch}`,
    }
  }

  return {
    status: 'error',
    message: 'No authorization code was received. Initiate the sign-in flow from Orch Desktop.',
  }
}
