import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { listAccounts } from '../db/accounts'
import { warnings } from './api'
import type { Google } from './google'
import { id, type Body, type SignIns } from './sign-in'
import { Failure, hash, randomToken, requireValid, type Device, type Store } from './store'

export function forbidden(): never {
  throw new Failure(403, 'forbidden')
}

export class Owner {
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
    return code
  }

  sweep(): void {
    if (this.pairing && this.pairing.expires <= Date.now()) this.clear()
    this.signs.sweep()
  }

  private pair(body: Body): object {
    this.sweep()
    const pending = this.pairing
    // Other local users must not be able to cancel the owner's 128-bit code.
    if (!pending || pending.code !== body.code) forbidden()
    this.clear()
    const key = randomToken()
    const expiresAt = Date.now() + (body.remember === true ? 30 * 24 : 12) * 3600_000
    this.store.change((policy) => {
      policy.devices = policy.devices.filter((d) => d.expiresAt > Date.now())
      policy.devices.push({ id: randomToken(6), digest: hash(key), expiresAt })
    })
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
      const accounts = listAccounts(this.store.db)
      return {
        access: policy.access,
        version: this.version,
        routes: this.signs.routes,
        ownerSet: !!policy.owner,
        ownerId: policy.owner &&
          accounts.find((a) => this.store.grant(a.id).sub === policy.owner)?.id,
        device: device.id,
        accounts,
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
    if (path === '/accounts/owner') {
      const previous = body.previousId === undefined
        ? undefined
        : this.store.grant(id(body.previousId)).sub
      if (previous !== policy.owner) throw new Failure(409, 'stale_owner')
      const { sub } = this.store.grant(id(body.id))
      this.store.change((next) => { next.owner = sub })
      this.sweep()
      return { saved: true }
    }
    if (path === '/sign-in' || path.startsWith('/sign-in/'))
      return this.signs.owner(device.id, path, body)
    if (path === '/calendars/forget') {
      if (
        !this.store.db.prepare('DELETE FROM missing_calendars WHERE id=?').run(id(body.id)).changes
      )
        throw new Failure(409, 'calendar_changed')
    } else if (path === '/accounts/remove') {
      const account = id(body.id)
      this.store.remove(account)
      this.google.invalidate(account)
      this.signs.removed(account)
    } else {
      this.store.change((next) => {
        if (path === '/access') {
          requireValid(body.access === 'off' || body.access === 'read')
          next.access = body.access
        } else if (path === '/devices/remove') {
          requireValid(next.devices.some((d) => d.id === body.id))
          next.devices = next.devices.filter((d) => d.id !== body.id)
          this.clear()
        } else if (path === '/agents/level' || path === '/agents/remove') {
          const client = next.clients.find((c) => c.id === body.id)
          if (!client || body.program !== client.program) throw new Failure(409, 'stale_client')
          if (path === '/agents/remove') next.clients = next.clients.filter((c) => c !== client)
          else if (body.level === 'off') client.level = 'off'
          else {
            const level = client.program ? 'calendar' : 'read'
            if (client.level !== 'pending' || body.level !== level || next.access !== 'read')
              throw new Failure(409, 'stale_client')
            client.level = level
          }
        } else throw new Failure(404, 'unknown_method')
      })
    }
    this.sweep()
    return { saved: true }
  }
}
