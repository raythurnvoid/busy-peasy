import { clipboard, dialog, shell } from 'electron'
import { getAccount } from './db/accounts'
import type { Db } from './db/db'
import { client, loginName, saveLogin } from './google-session'
import { agentName, cause, firstSyncs } from './log'
import { BrowserLogin, target } from './server/browser-login'
import type { Renewal } from './server/google'
import { Failure } from './server/store'
import type { SyncScheduler } from './sync/scheduler'

interface Job {
  name: string
  previous?: Uint8Array
  login: BrowserLogin
  syncing?: boolean
}

export class DesktopLogins {
  private jobs = new Map<string, Job>()
  constructor(
    private db: Db,
    private scheduler: SyncScheduler
  ) {}

  removed(id: number): void {
    for (const { login } of this.jobs.values()) {
      if (!login.target.accountId || login.target.accountId === id)
        login.cancel('an account was removed')
    }
  }

  // why: only for the log.
  cancel(caller?: string, why = 'the agent or its access changed'): void {
    for (const [id, job] of this.jobs) {
      if (caller && caller !== id) continue
      job.login.cancel(why)
      this.jobs.delete(id)
    }
  }

  // The tray offers the same link to the person at this PC.
  async showLink(caller: string): Promise<void> {
    const job = this.jobs.get(caller)
    const state = job?.login.view()
    const link = state?.link
    if (!job || !link || Date.now() >= state.expiresAt) {
      await dialog.showMessageBox({ message: 'No Google sign-in is waiting. Check the original browser tab or start again.' })
      return
    }
    const local = state.via === 'local'
    const { response } = await dialog.showMessageBox({
      title: 'Busy Peasy',
      message: (state.accountId ? 'Reconnect Google account #' + state.accountId : 'Add Google Calendar') + ' on ' + job.name,
      detail: 'Check request ' + state.requestId.slice(0, 12) + ' (' + state.via + ').\n' +
        (local ? 'Continue in your browser on this PC.' : 'Forward only loopback port ' + new URL(link).port + ' over SSH.'),
      buttons: ['Cancel', local ? 'Open browser' : 'Copy link'],
      defaultId: 0,
      cancelId: 0
    })
    if (response !== 1 || job.login.status !== 'waiting' || Date.now() >= state.expiresAt) return
    if (local) await shell.openExternal(link)
    else clipboard.writeText(link)
  }

  private async save(job: Job, result: Renewal, check: () => void): Promise<number> {
    const { login, previous } = job
    const id = await saveLogin(this.db, login.target.accountId, previous, result, check)
    firstSyncs.set(id, login.logId)
    job.syncing = true
    void this.scheduler.syncAccount(id).finally(() => {
      job.syncing = false
    })
    return id
  }

  async call(method: string, caller: string, body: Record<string, unknown>): Promise<object> {
    const old = this.jobs.get(caller)
    const current = old?.login.view()
    if (method !== 'startSignIn') {
      if (!old || !current || current.requestId !== body.requestId)
        throw new Error('request_not_found')
      if (method === 'cancelSignIn') {
        if (!old.login.active) throw new Error('stale_request')
        old.login.cancel('by its caller')
        return old.login.view()
      }
      const account =
        current.status === 'done' && current.accountId
          ? getAccount(this.db, current.accountId)
          : null
      return { ...current, sync: old.syncing ? 'syncing' : account?.status }
    }
    const t = target(body)
    if (old?.login.active) {
      if (old.login.target.via === t.via && old.login.target.accountId === t.accountId) return current!
      throw new Error('sign_in_busy')
    }
    const name = loginName()
    const previous = t.accountId ? getAccount(this.db, t.accountId) : undefined
    if (t.accountId && (!previous || previous.provider !== 'google' || !previous.secret))
      throw new Error('account_not_found')
    if (!client.id || !client.secret) throw new Error('google_not_configured')
    const login = new BrowserLogin(
      t,
      name,
      { clientId: client.id, clientSecret: client.secret, windows: true },
      (result, check) => this.save(job, result, check)
    )
    const job: Job = { name, previous: previous?.secret ?? undefined, login }
    this.jobs.set(caller, job)
    login.started(`agent ${agentName.getStore() ?? ''} (${caller}) over ${t.via}`, previous?.email)
    try {
      await login.listen()
      const state = login.view()
      if (t.via === 'ssh') return state
      await shell.openExternal(state.link!)
      return { ...state, browserOpened: true }
    } catch (e) {
      login.cancel('could not open it: ' + cause(e))
      if (this.jobs.get(caller) === job) this.jobs.delete(caller)
      throw new Error(e instanceof Failure ? e.code : 'login_unavailable', { cause: e })
    }
  }
}
