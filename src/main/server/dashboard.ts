import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getAccount, listAccounts } from '../db/accounts'
import { cause, log } from '../log'
import { warnings } from './api'
import type { Google } from './google'
import { id, type Body, type SignIns } from './sign-in'
import { Failure, hash, randomToken, requireValid, type Device, type Store } from './store'

export function forbidden(): never {
  throw new Failure(403, 'forbidden')
}

export function removeAccount(
  store: Store,
  google: Google,
  signs: SignIns,
  id: number,
  how: string
): void {
  const email = getAccount(store.db, id)?.email
  store.remove(id)
  log(`Account #${id} ${email}: removed ${how}`)
  google.invalidate(id, 'removed')
  signs.removed(id)
}

export class Dashboard {
  private pairFile: string
  private pairing?: {
    code: string
    expires: number
  }

  constructor(
    private store: Store,
    private google: Google,
    private signs: SignIns,
    runtime: string,
    private version: string
  ) {
    this.pairFile = join(runtime, 'pair-code')
    this.clear()
  }

  clear(): void {
    this.pairing = undefined
    rmSync(this.pairFile, { force: true })
  }

  generate(): string {
    this.clear()
    const code = randomToken(16)
    this.pairing = { code, expires: Date.now() + 600_000 }
    writeFileSync(this.pairFile, code + '\n', { flag: 'wx', mode: 0o600 })
    log('Browser pairing: new code, open until ' + new Date(this.pairing.expires).toISOString())
    return code
  }

  sweep(): void {
    if (this.pairing && this.pairing.expires <= Date.now()) this.clear()
    this.signs.sweep()
  }

  private pair(body: Body): object {
    this.sweep()
    const pending = this.pairing
    // Other local users must not be able to cancel the 128-bit code.
    if (!pending || pending.code !== body.code) {
      log('Browser pairing: refused, ' + (pending ? 'wrong code' : 'no code is open'))
      forbidden()
    }
    this.clear()
    const id = randomToken(6)
    const key = randomToken()
    const expiresAt = Date.now() + (body.remember === true ? 30 * 24 : 12) * 3600_000
    this.store.change((policy) => {
      policy.devices = policy.devices.filter((d) => d.expiresAt > Date.now())
      policy.devices.push({ id, digest: hash(key), expiresAt })
    })
    log(`Browser pairing: browser ${id} paired until ${new Date(expiresAt).toISOString()}`)
    return { key, expiresAt }
  }

  private device(key?: string): Device {
    const device = this.store.policy.devices.find((d) => d.digest === hash(key ?? ''))
    if (!device || device.expiresAt <= Date.now()) forbidden()
    return device
  }

  async handle(path: string, method: string, key: string | undefined, body: Body): Promise<object> {
    if (path === '/pair' && method === 'POST') return this.pair(body)
    const device = this.device(key)
    const { policy } = this.store
    if (method === 'GET' && path === '/state') {
      return {
        access: policy.access,
        version: this.version,
        routes: this.signs.routes,
        device: device.id,
        accounts: listAccounts(this.store.db),
        missing: this.store.missing(),
        warnings: warnings(this.store, this.google),
        requests: this.signs.list(),
        clients: policy.clients.map(({ id, name, level, program }) => ({
          id,
          name,
          level,
          program
        })),
        devices: policy.devices.map(({ id, expiresAt }) => ({ id, expiresAt }))
      }
    }
    if (method !== 'POST') forbidden()
    if (path === '/devices/code') return { code: this.generate() }
    if (path === '/sign-in' || path.startsWith('/sign-in/'))
      return this.signs.dashboard(device.id, path, body).catch((error) => {
        if (path === '/sign-in') log('Login refused on the private page: ' + cause(error))
        throw error
      })
    if (path === '/calendars/forget') {
      if (
        !this.store.db.prepare('DELETE FROM missing_calendars WHERE id=?').run(id(body.id)).changes
      )
        throw new Failure(409, 'calendar_changed')
    } else if (path === '/accounts/remove') {
      removeAccount(this.store, this.google, this.signs, id(body.id), 'on the private page')
    } else {
      let line = ''
      this.store.change((next) => {
        if (path === '/access') {
          requireValid(body.access === 'off' || body.access === 'read')
          next.access = body.access
          line = 'Access for all agents and apps: ' + body.access
        } else if (path === '/devices/remove') {
          requireValid(next.devices.some((d) => d.id === body.id))
          next.devices = next.devices.filter((d) => d.id !== body.id)
          this.clear()
          line = `Browser ${body.id}: removed`
        } else if (path === '/agents/level' || path === '/agents/remove') {
          const client = next.clients.find((c) => c.id === body.id)
          if (!client || body.program !== client.program) throw new Failure(409, 'stale_client')
          line = `${client.program ? 'App' : 'Agent'} ${client.name} (${client.id}): `
          if (path === '/agents/remove') {
            next.clients = next.clients.filter((c) => c !== client)
            line += 'removed'
          } else if (body.level === 'off') {
            line += client.level === 'pending' ? 'denied' : 'turned off'
            client.level = 'off'
          } else {
            const level = client.program ? 'calendar' : 'read'
            if (client.level !== 'pending' || body.level !== level || next.access !== 'read')
              throw new Failure(409, 'stale_client')
            client.level = level
            line += 'allowed, ' + (client.program ? 'summaries' : 'read only')
          }
        } else throw new Failure(404, 'unknown_method')
      })
      log(line)
    }
    this.sweep()
    return { saved: true }
  }
}
