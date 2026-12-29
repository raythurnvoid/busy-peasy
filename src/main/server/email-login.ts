import { once } from 'node:events'
import type { Socket } from 'node:net'
import type { Interface } from 'node:readline/promises'
import { findAccount, getAccount } from '../db/accounts'
import { cause, log } from '../log'
import { BrowserLogin } from './browser-login'
import type { Google, OAuthClient } from './google'
import { OutlookLogin } from './outlook-login'
import { explain, Failure, loginCommand, type Store } from './store'
import type { Request, Say } from './terminal'

// The sign-ins that are open or ended a short time ago.
export class Logins {
  // The last one of `busy-peasy login outlook`.
  outlook?: OutlookLogin
  // One Google sign-in per email. The empty key is the account chooser.
  readonly emails = new Map<string, BrowserLogin>()
  // The chooser has no account ID until Google answers.
  readonly disconnected = new Set<string>()

  // The service stops. Its open logins end with it.
  stop(): void {
    const why = 'the service stopped'
    this.outlook?.end('cancelled', undefined, undefined, why)
    for (const login of this.emails.values()) login.cancel(why)
  }

  // Keep the result briefly so a second command can explain a used or expired link.
  sweep(): void {
    const old = Date.now() - 10 * 60_000
    if (this.outlook && !this.outlook.active && this.outlook.expiresAt <= old)
      this.outlook = undefined
    for (const [email, login] of this.emails) if (login.expiresAt <= old) this.emails.delete(email)
  }

  removed(id: number, googleEmail?: string): void {
    if (googleEmail && this.emails.get('')?.active) this.disconnected.add(googleEmail)
    for (const [email, login] of this.emails) {
      if (login.target.accountId !== id && login.savedId !== id) continue
      login.cancel('an account was removed')
      this.emails.delete(email)
    }
  }
}

// The address of the last page. A chat can add quotes, spaces and line breaks to it.
function paste(login: BrowserLogin, text: string): Promise<void> {
  const clean = text.replace(/[\s"'`<>“”‘’]/g, '')
  if (!clean) throw login.refuse(400, 'empty_address')
  const url = URL.parse(/^https?:/i.test(clean) ? clean : 'http://' + clean)
  if (url && /(^|\.)google\.[a-z.]+$/.test(url.hostname)) throw login.refuse(400, 'google_address')
  if (url?.hostname !== '127.0.0.1') throw login.refuse(400, 'other_address')
  return login.reply(url.searchParams, url.origin + url.pathname)
}

// Serves `busy-peasy login google [EMAIL] [ADDRESS]`. Without an address it makes a new link. The sign-in stays
// open here for ten minutes, so a second command can finish it.
// `busy-peasy login outlook [EMAIL]` has no second command. In a terminal it runs until the user has signed in.
// `busy-peasy disconnect [outlook] EMAIL` removes an account.
export async function emailLogin(
  request: Request,
  input: Interface,
  socket: Socket,
  say: Say,
  logins: Logins,
  client: OAuthClient,
  store: Store,
  google: Google
): Promise<void> {
  let email = request.email?.toLowerCase() ?? ''
  let remember = false
  const again = (): string => loginCommand(request.outlook ? 'outlook' : 'google', email)
  const fail = (text: string, retry = false): void =>
    say(text + (retry ? '\nNew link: ' + again() : '') + '\n', { code: 1 })

  function report(login: BrowserLogin | OutlookLogin): void {
    if (!login.savedId)
      return fail(
        login.message ?? explain(login.error ?? login.status)!,
        login.error !== 'replaced'
      )
    const saved = getAccount(store.db, login.savedId)
    if (!saved) return fail('The account was removed.')
    if (remember) {
      try {
        store.change((policy) => {
          policy.outlookAccount = saved.id
        })
      } catch {
        say('Could not remember the email for next time.\n')
      }
    }
    say(`Connected ${saved.email}. Your calendar is syncing in the background.\n`, { code: 0 })
  }

  try {
    // The log shows the email. An address of the last page pasted without a space must not pass.
    if ((email || request.command !== 'login') && !/^[^\s@:/?%=]+@[^\s@:/?%=&'"]+\.[^\s@:/?%=&'"]+$/.test(email))
      throw new Failure(400, 'invalid_email')
    if (request.command === 'disconnect') {
      const provider =
        !request.outlook && findAccount(store.db, 'google', email) ? 'google' : 'outlook'
      const id = findAccount(store.db, provider, email)?.id
      if (!id) return fail(email + ' is not connected.')
      store.remove(id)
      log(`Account #${id} ${email}: removed with busy-peasy disconnect`)
      google.invalidate(id, 'removed')
      logins.removed(id, provider === 'google' ? email : undefined)
      const where = provider === 'outlook' ? 'Outlook' : 'Google'
      return say(
        `Disconnected ${email} (${where}). Its calendars and login are deleted here.\n`,
        { code: 0 }
      )
    }
    if (request.outlook) {
      if (request.terminal) {
        const id = store.policy.outlookAccount
        const saved = id && getAccount(store.db, id)?.email
        if (saved && !email) {
          say(`Fill in ${saved}? [Enter] Yes, [n] Another account, [f] Forget this email\n`, { ask: true })
          const choice = await input.question('')
          if (!choice || choice === 'y') email = saved
          if (choice === 'f') store.change((policy) => delete policy.outlookAccount)
        } else if (!saved || email !== saved) {
          say('Remember the email for next time if you sign in? [y/N]\n', { ask: true })
          remember = (await input.question('')) === 'y'
        }
        if (socket.destroyed) return
      }
      const login = new OutlookLogin(email || undefined, store, google)
      logins.outlook?.end('cancelled', 'replaced', undefined, 'replaced by a newer login')
      const { closed } = logins.outlook ?? {}
      logins.outlook = login
      if (request.terminal)
        socket.once('close', () => login.end('cancelled', undefined, undefined, 'the command stopped'))
      // There is one page, so the older one must be closed.
      await closed
      const text = await login.start(say, request.terminal)
      // The user often sees what an agent's command prints only after it has ended.
      if (!request.terminal) return say(text, { code: 0 })
      say(text)
      if (login.active) await once(login.finished.signal, 'abort')
      return report(login)
    }
    const accountId = email ? findAccount(store.db, 'google', email)?.id : undefined
    const last = logins.emails.get(email)
    if (request.address !== undefined) {
      if (!last) {
        const target = email || 'Google'
        log('Login for ' + target + ': address refused, no login is open')
        return fail('No sign-in is open for ' + target + '.', true)
      }
      if (last.savedId) {
        last.note('address refused: used_address')
        throw new Failure(409, 'used_address')
      }
      if (!last.active) last.note('address refused: the login has ended')
      try {
        await paste(last, request.address)
      } catch (error) {
        // The sign-in is still open after a wrong paste. A shell cuts an address without quotes.
        const { code, message } = error as Failure
        if (last.active)
          return fail(message + (code === 'cut_address' ? ' Put it in single quotes.' : ''))
      }
      return report(last)
    }
    last?.end('cancelled', 'replaced', undefined, 'replaced by a newer login')
    if (!email) logins.disconnected.clear()
    const login = new BrowserLogin(
      { via: 'local', accountId },
      '',
      client,
      async ({ grant, access }) => {
        if (email && grant.email !== email)
          throw new Failure(
            409,
            'wrong_account',
            `You logged in as ${grant.email}, but this command is for ${email}. Nothing was saved.`
          )
        if (!email && logins.disconnected.has(grant.email))
          throw new Failure(409, 'account_removed', 'This account was disconnected during sign-in. Nothing was saved.')
        const target = email ? accountId : findAccount(store.db, 'google', grant.email)?.id
        const id = store.save(grant, target)
        google.connect(id, access, login.logId)
        return id
      }
    )
    login.started('busy-peasy login', email)
    logins.emails.set(email, login)
    const { link, port } = await login.direct(email)
    const text =
      'Open this link in any browser:\n' +
      link +
      `\nBrowser on another computer? If port ${port} is not forwarded, run this there in a second terminal:\n` +
      `ssh -N -L ${port}:127.0.0.1:${port} user@server\n` +
      'If the last page does not load, copy its address'
    if (!request.terminal)
      return say(
        text +
          `. Then run this within ten minutes:\n${again()} '<address>'\n` +
          'Keep the address private. Use - in place of the address to read it from standard input.\n',
        { code: 0 }
      )
    say(text + ' and paste it here:\n', { ask: true })
    input.on('line', async (line) => {
      try {
        await paste(login, line)
      } catch (error) {
        if (login.active) say((error as Error).message + '\n', { ask: true })
      }
    })
    // A paste or a reply from the browser.
    if (login.active) await once(login.finished.signal, 'abort')
    report(login)
  } catch (error) {
    // The other failures have a line with the ID of their login.
    if (!(error instanceof Failure)) log(`Login refused for ${email}: ${cause(error)}`)
    else if (error.code === 'invalid_email') log('Login refused: ' + cause(error))
    fail(error instanceof Failure ? error.message : explain('verification_failed')!)
  }
}
