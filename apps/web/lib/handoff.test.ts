import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { resolveHandoff, resolveHandoffPlatform } from './handoff'

describe('resolveHandoffPlatform', () => {
  it('resolves explicit mobile and desktop query parameters', () => {
    assert.equal(resolveHandoffPlatform('?platform=mobile&status=success'), 'mobile')
    assert.equal(resolveHandoffPlatform('?platform=MOBILE'), 'mobile')
    assert.equal(resolveHandoffPlatform('?platform=desktop'), 'desktop')
  })

  it('falls back to user-agent when platform query param is absent', () => {
    assert.equal(
      resolveHandoffPlatform('?status=failed', 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36'),
      'mobile'
    )
    assert.equal(
      resolveHandoffPlatform('?status=failed', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7)'),
      'desktop'
    )
  })
})

describe('resolveHandoff', () => {
  it('resolves desktop sign-in callbacks preserving full query parameters', () => {
    const ok = resolveHandoff('signin', '?code=4/0AeanS0_abc&scope=email+profile&authuser=0')
    assert.deepEqual(ok, {
      status: 'done',
      target: 'orch://auth-callback?code=4/0AeanS0_abc&scope=email+profile&authuser=0',
    })

    const err = resolveHandoff('signin', '?error=access_denied&error_description=User+cancelled')
    assert.deepEqual(err, {
      status: 'error',
      message: 'User cancelled',
      target: 'orch://auth-callback?error=access_denied&error_description=User+cancelled',
    })

    const missing = resolveHandoff('signin', '')
    assert.equal(missing.status, 'error')
    assert.equal('target' in missing ? missing.target : undefined, undefined)
  })

  it('resolves github OAuth callbacks for both desktop and mobile', () => {
    const ok = resolveHandoff('github', '?status=success&platform=mobile&login=sameer786ss')
    assert.deepEqual(ok, {
      status: 'done',
      target: 'orch://oauth/github?status=success&login=sameer786ss',
    })

    const fail = resolveHandoff('github', '?status=failed&platform=desktop&message=State+expired')
    assert.deepEqual(fail, {
      status: 'error',
      message: 'State expired',
      target: 'orch://oauth/github?status=failed&message=State+expired',
    })
  })

  it('resolves workspace connector callbacks for both desktop and mobile', () => {
    const ok = resolveHandoff('connector', '?status=success&platform=mobile')
    assert.deepEqual(ok, {
      status: 'done',
      target: 'orch://oauth/composio?status=success',
    })

    const active = resolveHandoff('connector', '?status=ACTIVE&connectedAccountId=ca_99')
    assert.deepEqual(active, {
      status: 'done',
      target: 'orch://oauth/composio?status=success',
    })

    const failed = resolveHandoff('connector', '?status=failed&platform=desktop')
    assert.deepEqual(failed, {
      status: 'error',
      message: 'The workspace connector authorization was not completed. Start it again from Orch.',
      target: 'orch://oauth/composio?status=failed',
    })
  })
})
