import { Notification } from 'electron'
import { createHash } from 'node:crypto'
import type { Account } from '../shared/api'

function noticeId(account: Account): string {
  // A removed account's numeric id can be reused.
  const hash = createHash('sha256')
    .update(account.provider)
    .update('\0')
    .update(account.email)
    .digest('hex')
    .slice(0, 16)
  return `sign-in-${account.id}-${hash}`
}

export function showSignInNotice(account: Account): void {
  if (!Notification.isSupported()) return
  new Notification({
    id: noticeId(account),
    title: 'Sign in again to keep your calendar up to date',
    body: `${account.email} is signed out. Its events and reminders may be out of date until you sign in.`,
    actions: [{ type: 'button', text: 'Sign in' }]
  }).show()
}

export function handleSignInNotices(
  accounts: () => Account[],
  signIn: (id: number) => void,
  open: () => void
): void {
  if (process.platform !== 'win32') return
  Notification.handleActivation((details) => {
    // Electron includes the notification id for button clicks.
    const tag = new URLSearchParams(details.arguments).get('tag')
    if (details.type === 'action' && details.actionIndex === 0 && tag) {
      const account = accounts().find((a) => a.status === 'needs-sign-in' && noticeId(a) === tag)
      if (account) return signIn(account.id)
    }
    open()
  })
}
