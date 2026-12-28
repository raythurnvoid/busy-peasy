import { setTimeout as sleep } from 'node:timers/promises'
import type { Account } from '../../shared/api'
import { cause, log, type SyncCount } from '../log'
import type { GoogleDeps } from '../providers/google/client'
import { OutlookAuthError, type OutlookToken } from '../providers/outlook/client'
import { syncOutlookAccount } from '../providers/outlook/sync'
import { openBrowser } from './browser'
import { Failure, type Store } from './store'

const LOGIN_HOSTS = new Set(['login.microsoftonline.com', 'login.microsoft.com', 'login.live.com'])

export interface OutlookAccess {
  token: OutlookToken
  renewAt: number
}

// Renew at half of the time. Microsoft ends some sessions that nobody used for a day, and a token can last longer.
export function outlookAccess(token: OutlookToken): OutlookAccess {
  return { token, renewAt: (Date.now() + token.exp) / 2 }
}

export const tokenLasts = ({ exp }: OutlookToken): string =>
  `token lasts ${Math.round((exp - Date.now()) / 1000)} s`

// Opens Outlook with the saved cookies. Outlook gets a new token without the user.
async function renew(
  store: Store,
  id: number,
  email: string,
  signal: AbortSignal
): Promise<OutlookAccess> {
  let found!: (token: OutlookToken) => void
  const answer = new Promise<OutlookToken>((resolve) => {
    found = resolve
  })
  const browser = await openBrowser({
    cookies: store.cookies(id),
    onToken: (token) => {
      if (token.upn === email) found(token)
    }
  })
  try {
    await browser.open()
    const token = await Promise.race([answer, browser.gone, sleep(60_000, undefined, { signal })])
    if (typeof token !== 'object') {
      if (LOGIN_HOSTS.has(browser.host())) throw new Failure(409, 'needs_sign_in')
      throw new Error(token === undefined ? 'Outlook did not respond' : 'The browser ended')
    }
    // Microsoft changes its cookies, so keep the saved ones fresh.
    store.keep(id, 'outlook', email, await browser.cookies())
    log(`Renewal ${email}: ok, ${tokenLasts(token)}`)
    return outlookAccess(token)
  } catch (error) {
    log(`Renewal ${email}: failed: ${cause(error)}, at ${browser.host() || 'an empty page'}`)
    throw error
  } finally {
    await browser.close()
  }
}

export async function syncOutlook(
  store: Store,
  { id, email }: Account,
  session: { outlook?: OutlookAccess },
  deps: Pick<GoogleDeps, 'fetch' | 'sleep'>,
  signal: AbortSignal
): Promise<SyncCount> {
  const refresh = async (): Promise<void> => {
    session.outlook = undefined
    session.outlook = await renew(store, id, email, signal)
  }
  const sync = (): Promise<SyncCount> =>
    syncOutlookAccount(
      {
        ...deps,
        db: store.db,
        now: Date.now,
        getToken: () => session.outlook?.token ?? null
      },
      id
    )
  if (!session.outlook || Date.now() >= session.outlook.renewAt) await refresh()
  try {
    return await sync()
  } catch (error) {
    if (!(error instanceof OutlookAuthError)) throw error
    log(`Renewal ${email}: Outlook refused the current token. Asking for a new one`)
    await refresh()
    return sync()
  }
}
