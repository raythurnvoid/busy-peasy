import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { Account } from '../shared/api'
import { handleSignInNotices, showSignInNotice } from './sign-in-notice'

const { notification, activate } = vi.hoisted(() => {
  const show = vi.fn()
  return {
    notification: vi.fn<(_options: Electron.NotificationConstructorOptions) => { show: () => void }>(
      function () {
        return { show }
      }
    ),
    activate: vi.fn()
  }
})

vi.mock('electron', () => ({
  Notification: Object.assign(notification, { isSupported: () => true, handleActivation: activate })
}))

const outlook: Account = {
  id: 1,
  provider: 'outlook',
  email: 'me@example.com',
  status: 'needs-sign-in',
  lastSyncAt: null,
  lastError: null
}
const google: Account = { ...outlook, id: 2, provider: 'google' }

function setup(): {
  signIn: Mock
  open: Mock
  notice: Electron.NotificationConstructorOptions
  click: () => void
  setAccounts: (accounts: Account[]) => void
} {
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
  const signIn = vi.fn()
  const open = vi.fn()
  let accounts = [outlook, google]
  handleSignInNotices(() => accounts, signIn, open)
  showSignInNotice(outlook)
  const notice = notification.mock.lastCall![0]
  const click = (): void =>
    activate.mock.lastCall![0]({
      type: 'action',
      actionIndex: 0,
      arguments: new URLSearchParams({ type: 'action', action: '0', tag: notice.id! }).toString()
    })
  return { signIn, open, notice, click, setAccounts: (next: Account[]) => (accounts = next) }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('sign-in notification', () => {
  it('opens the account on the notice when two accounts need to sign in', () => {
    const { click, notice, open, signIn } = setup()
    expect(notice.actions).toEqual([{ type: 'button', text: 'Sign in' }])
    click()
    expect(signIn).toHaveBeenCalledExactlyOnceWith(outlook.id)
    expect(open).not.toHaveBeenCalled()
  })

  it.each([
    ['already signed in', { ...outlook, status: 'ok' } as const],
    ['replaced by another account', { ...outlook, email: 'another@example.com' }]
  ])('does not start a sign-in when the account was %s', (_, account) => {
    const { click, open, setAccounts, signIn } = setup()
    setAccounts([account, google])
    click()
    expect(signIn).not.toHaveBeenCalled()
    expect(open).toHaveBeenCalledOnce()
  })
})
