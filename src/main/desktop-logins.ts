import { setTimeout as sleep } from 'node:timers/promises'
import { clipboard, dialog, shell } from 'electron'
import { getAccount } from './db/accounts'
import type { Db } from './db/db'
import { client, loginSettings, saveLogin, savedGoogleId, serverLogin, type LoginSettings } from './google-session'
import { agentState, BrowserLogin, target, type LoginState as State, type Target } from './server/browser-login'
import type { Renewal } from './server/google'
import { Failure, hash } from './server/store'
import type { SyncScheduler } from './sync/scheduler'

interface Job {
  target: Target
  settings: LoginSettings
  previous?: Uint8Array
  local?: BrowserLogin
  state?: State
  relayId?: string
  cancelled: boolean
  syncing?: boolean
}

export class DesktopLogins {
  private jobs = new Map<string, Job>()
  constructor(
    private db: Db,
    private scheduler: SyncScheduler
  ) {}

  removed(id: number): void {
    for (const job of this.jobs.values()) {
      if (!job.target.accountId || job.target.accountId === id || job.settings.ownerAccountId === id)
        this.stop(job)
    }
  }

  cancel(caller?: string): void {
    for (const [id, job] of this.jobs) {
      if (caller && caller !== id) continue
      this.stop(job)
      this.jobs.delete(id)
    }
  }

  // Only the native tray can offer a link to the person at this PC.
  async showForOwner(caller: string): Promise<void> {
    const job = this.jobs.get(caller)
    const state = job?.local?.view() ?? job?.state
    const link = state?.link
    if (!job || !state || !link || state.status !== 'waiting' || Date.now() >= state.expiresAt) {
      await dialog.showMessageBox({ message: 'No Google sign-in is waiting. Check the original browser tab or start again.' })
      return
    }
    const local = state.via === 'local'
    const destination = state.via === 'ssh' ? 'Forward only loopback port ' + new URL(link).port + ' over SSH.' : new URL(link).origin
    const { response } = await dialog.showMessageBox({
      title: 'Busy Peasy',
      message: (state.accountId ? 'Reconnect Google account #' + state.accountId : 'Add Google Calendar') + ' on ' + job.settings.name,
      detail: 'Check request ' + state.requestId.slice(0, 12) + ' (' + state.via + ').\n' +
        (local ? 'Continue in your browser on this PC.' :
          destination + '\nUse only a private clipboard with history and cloud sync off. Never share the link in chat.'),
      buttons: ['Cancel', local ? 'Open browser' : 'Copy private link'],
      defaultId: 0,
      cancelId: 0
    })
    if (response !== 1 || this.jobs.get(caller) !== job || job.cancelled ||
        (job.local?.status ?? state.status) !== 'waiting' || Date.now() >= state.expiresAt) return
    if (local) await shell.openExternal(link)
    else clipboard.writeText(link)
  }

  private async stop(job: Job): Promise<void> {
    job.cancelled = true
    if (job.local) job.local.end('cancelled')
    else if (job.state && ['waiting', 'open'].includes(job.state.status)) {
      job.state.status = 'cancelled'
      job.state.link = undefined
      await serverLogin(job.settings, 'cancel', { requestId: job.relayId }).catch(() => {})
    }
  }

  private async save(job: Job, result: Renewal, check: () => void): Promise<number> {
    const id = await saveLogin(
      this.db,
      job.target.accountId,
      job.previous,
      result,
      job.settings,
      check
    )
    job.syncing = true
    void this.scheduler.syncAccount(id).finally(() => {
      job.syncing = false
    })
    return id
  }

  private async receive(job: Job, state: State): Promise<void> {
    const check = (): void => {
      if (job.cancelled || Date.now() >= state.expiresAt) throw new Failure(409, 'stale_request')
    }
    const requestId = job.relayId
    try {
      while (!job.cancelled) {
        await sleep(1500)
        check()
        let reply: State & { result?: Renewal }
        try {
          reply = await serverLogin(job.settings, 'poll', { requestId })
        } catch (e) {
          if (
            e instanceof TypeError ||
            (e instanceof Error && e.name === 'TimeoutError') ||
            (e instanceof Failure && e.status >= 500)
          )
            continue
          throw e
        }
        check()
        if (
          reply.requestId !== requestId ||
          reply.via !== job.target.via ||
          reply.accountId !== job.target.accountId
        )
          throw new Failure(409, 'wrong_destination')
        if (reply.status === 'waiting' || reply.status === 'open') {
          state.status = reply.status
          continue
        }
        state.link = undefined
        if (reply.status === 'done') {
          if (!reply.result?.grant.webClient) throw new Failure(409, 'delivery_expired')
          state.accountId = await this.save(job, reply.result, check)
          void serverLogin(job.settings, 'ack', { requestId }).catch(() => {})
        }
        state.status = reply.status
        state.error = reply.error
        return
      }
    } catch (e) {
      if (job.cancelled) return
      this.stop(job)
      state.status = Date.now() >= state.expiresAt ? 'expired' : 'failed'
      state.error = e instanceof Failure ? e.code : 'delivery_failed'
    }
  }

  async call(method: string, caller: string, body: Record<string, unknown>): Promise<object> {
    const old = this.jobs.get(caller)
    const current = old?.local?.view() ?? old?.state
    if (method !== 'startSignIn') {
      if (!old || !current || current.requestId !== body.requestId)
        throw new Error('request_not_found')
      if (method === 'cancelSignIn') {
        if (!['waiting', 'open'].includes(current.status)) throw new Error('stale_request')
        await this.stop(old)
        return agentState(old.local?.view() ?? current)
      }
      const account =
        current.status === 'done' && current.accountId
          ? getAccount(this.db, current.accountId)
          : null
      return { ...agentState(current), sync: old.syncing ? 'syncing' : account?.status }
    }
    const t = target(body)
    if (old && (!current || ['open', 'waiting'].includes(current.status))) {
      if (current && old.target.via === t.via && old.target.accountId === t.accountId)
        return agentState(current)
      throw new Error('sign_in_busy')
    }
    const settings = loginSettings()
    const previous = t.accountId && getAccount(this.db, t.accountId)
    if (t.accountId && (!previous || previous.provider !== 'google' || !previous.secret))
      throw new Error('account_not_found')
    const job: Job = {
      settings,
      target: t,
      previous: previous ? previous.secret! : undefined,
      cancelled: false
    }
    this.jobs.set(caller, job)
    try {
      if (settings.ownerAccountId) {
        settings.owner = await savedGoogleId(this.db, settings.ownerAccountId)
        if (job.cancelled) throw new Failure(409, 'stale_request')
      }
      if (t.via === 'ssh' || t.via === 'local') {
        if (!client.id || !client.secret) throw new Failure(409, 'google_not_configured')
        job.local = new BrowserLogin(
          t,
          settings.name,
          '',
          { clientId: client.id, clientSecret: client.secret, windows: true },
          settings.owner,
          () => !job.cancelled,
          (result, check) => this.save(job, result, check)
        )
        await job.local.listen()
        const state = job.local.view()
        if (t.via === 'ssh') return agentState(state)
        await shell.openExternal(state.link!)
        return { ...agentState(state), browserOpened: true }
      }
      const origin = t.via === 'private' ? settings.server : settings.public
      if (!origin || new URL(origin).origin !== origin || !origin.startsWith('https://'))
        throw new Failure(409, 'login_not_configured')
      const reply = await serverLogin<State>(settings, 'start', {
        ...body,
        callerId: hash(caller),
        name: settings.name,
        owner: settings.owner
      })
      if (!/^[0-9a-f]{64}$/.test(reply.requestId)) throw new Failure(409, 'invalid_login')
      job.relayId = reply.requestId
      const state: State = {
        requestId: hash(reply.requestId),
        via: reply.via,
        accountId: reply.accountId,
        status: reply.status,
        provider: 'google',
        link: reply.link,
        expiresAt: reply.expiresAt
      }
      job.state = state
      if (
        job.cancelled ||
        !Number.isFinite(state.expiresAt) ||
        state.via !== t.via ||
        state.accountId !== t.accountId ||
        state.status !== 'waiting' ||
        state.link !== origin + '/signin/' + job.relayId
      )
        throw new Failure(409, 'invalid_login')
      void this.receive(job, state)
      return agentState(state)
    } catch (e) {
      this.stop(job)
      if (this.jobs.get(caller) === job) this.jobs.delete(caller)
      throw new Error(e instanceof Failure ? e.code : 'login_unavailable', { cause: e })
    }
  }
}
