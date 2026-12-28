import { cause, emailMatch, log, loginId } from '../log'
import type { OutlookToken } from '../providers/outlook/client'
import { hasBrowser, openBrowser, type Browser } from './browser'
import type { BrowserLogin } from './browser-login'
import type { Google } from './google'
import { outlookAccess, tokenLasts } from './outlook'
import { OutlookPage, PAGE_PORT, tailscale } from './outlook-page'
import { command, explain, Failure, type Store } from './store'

// One `busy-peasy login outlook`. The user signs in on Microsoft's page, which runs in a browser on this server.
export class OutlookLogin {
  readonly finished = new AbortController()
  status: BrowserLogin['status'] = 'open'
  error?: string
  message?: string
  savedId?: number
  firstSync?: AbortSignal
  // The account that signed in.
  email?: string
  closed: Promise<unknown> = Promise.resolve()
  // When the link stops working. After the end: when it ended.
  expiresAt = Date.now() + 10 * 60_000
  private logId = loginId()
  private browser?: Browser
  private token?: OutlookToken
  private timer?: NodeJS.Timeout
  private page = new OutlookPage(
    () => this.browser,
    (text) => this.note(text),
    () => this.open(),
    () =>
      this.end(
        'cancelled',
        undefined,
        'The sign-in was cancelled on the page. Nothing was saved.',
        'on the page'
      )
  )

  // wanted: only this account may sign in.
  constructor(
    private wanted: string | undefined,
    private store: Store,
    private google: Google
  ) {
    this.note('started with busy-peasy login outlook' + (wanted ? ', account ' + wanted : ''))
  }

  private note(text: string): void {
    log(`Login ${this.logId}: ${text}`)
  }

  get active(): boolean {
    return this.status === 'open'
  }

  // Returns the text with the link. Without a terminal the command ends after it.
  async start(say: (text: string) => void, terminal: boolean): Promise<string> {
    if (!hasBrowser()) say('Getting the browser (132 MB).\n')
    const browser = await openBrowser({
      onToken: (token) => this.signedIn(token),
      onFrame: (jpeg) => this.page.show(jpeg),
      onHost: (host) => {
        this.note('the browser shows ' + (host || 'an empty page'))
        this.page.at(host)
      }
    }).catch((error) => {
      this.end('failed', 'browser_unavailable', undefined, cause(error))
      throw new Failure(503, 'browser_unavailable')
    })
    this.browser = browser
    void browser.gone.then((why) =>
      this.end('failed', 'browser_unavailable', undefined, 'the browser ended ' + why)
    )
    // The command can stop while the browser starts.
    if (!this.active) {
      await browser.close()
      throw new Failure(409, this.error ?? this.status)
    }
    const link = await this.page.listen().catch((error) => {
      this.end('failed', 'callback_unavailable', undefined, cause(error))
      throw new Failure(503, 'callback_unavailable')
    })
    this.expiresAt = Date.now() + 10 * 60_000
    this.timer = setTimeout(() => this.end('expired'), 10 * 60_000)
    const where = tailscale()
    this.note(
      `link ready on port ${PAGE_PORT} ${where ? 'in Tailscale' : 'on 127.0.0.1'}, open for ten minutes`
    )
    return (
      (where
        ? 'Open this link in the browser on one of your devices in Tailscale:\n' + link
        : 'Open this link in your browser:\n' +
          link +
          '\nIs the browser on another computer? Run this there first, in a second terminal, with your own login:\n' +
          `ssh -N -L ${PAGE_PORT}:127.0.0.1:${PAGE_PORT} user@server`) +
      '\nIt works once, in one tab, for ten minutes. ' +
      (terminal
        ? 'Ctrl+C here stops the sign-in.\n'
        : `Cancel on the page stops the sign-in. To see the result, run: ${command} status\n`)
    )
  }

  private open(): void {
    this.browser!.open().catch((error) =>
      this.end(
        'failed',
        undefined,
        'Outlook did not open on this server. Nothing was saved.',
        cause(error)
      )
    )
  }

  private signedIn(token: OutlookToken): void {
    // Outlook sends it with each request.
    if (this.token || !this.active) return
    this.token = token
    this.save(token).catch((error) => {
      const { code, message } = error as Failure
      if (error instanceof Failure) this.end('failed', code, message)
      else
        this.end(
          'failed',
          'verification_failed',
          'The sign-in failed on this server. Nothing was saved. The log of Busy Peasy has the reason.',
          cause(error)
        )
    })
  }

  private async save(token: OutlookToken): Promise<void> {
    this.email = token.upn
    this.note(
      `Microsoft account ${token.upn}${emailMatch(token.upn, this.wanted)}, ${tokenLasts(token)}`
    )
    if (this.wanted && token.upn !== this.wanted)
      throw new Failure(
        409,
        'wrong_account',
        `You signed in as ${token.upn}, but this command is for ${this.wanted}. Nothing was saved.`
      )
    const cookies = await this.browser!.cookies()
    if (!this.active) return
    this.savedId = this.store.saveOutlook(token.upn, cookies)
    this.note(`saved account #${this.savedId} ${token.upn}`)
    this.firstSync = this.google.connect(this.savedId, outlookAccess(token), this.logId)
    this.end('done', undefined, 'You are signed in. The server reads the calendar now.')
  }

  // why: only for the log.
  end(
    status: 'done' | 'cancelled' | 'failed' | 'expired',
    error?: string,
    message?: string,
    why = error
  ): void {
    if (!this.active) return
    if (status !== 'done') this.note(status + (why ? ': ' + why : ''))
    this.status = status
    this.error = error
    this.message = message
    this.expiresAt = Date.now()
    clearTimeout(this.timer)
    this.closed = Promise.all([
      this.page.end((message ?? explain(error ?? status)) + ' You can close this tab.'),
      this.browser?.close()
    ])
    this.finished.abort()
  }
}
