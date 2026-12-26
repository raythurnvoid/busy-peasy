import type { Renewal } from './google'
import { Failure, hash, randomToken, type Grant } from './store'

export const site = 'https://busy-peasy.bonobo-senate.com'
const endpoint = site + '/google/'

interface Attempt {
  proof: string
  expected: {
    challenge: string
    originHash: string
    owner: string
    first: boolean
    windows: boolean
    accountId: number | null
    via: string
  }
}

async function post(
  action: 'exchange' | 'renew',
  body: object,
  signal: AbortSignal
): Promise<{ sub: string; email: string; refresh: string; token?: string; seconds?: number }> {
  const response = await fetch(endpoint + action, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal
  })
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({}))
    if (error === 'invalid_grant') throw new Failure(409, 'needs_sign_in')
    if (['wrong_account', 'identity_failed', 'wrong_destination', 'wrong_permissions', 'missing_grant'].includes(error))
      throw new Failure(409, error)
    throw new Failure(503, 'login_server_unavailable')
  }
  return response.json()
}

export function prepare(origin: string, via: string, accountId: number | undefined, windows: boolean, owner: string): Attempt {
  const proof = randomToken()
  const challenge = hash(proof)
  return {
    proof,
    expected: {
      challenge, originHash: hash(origin), owner: hash(challenge + ':' + owner),
      first: owner.includes('@'), windows, accountId: accountId ?? null, via
    }
  }
}

export async function exchangeHosted(
  attempt: Attempt,
  receipt: string
): Promise<Grant> {
  const { sub, email, refresh } = await post('exchange', { ...attempt, receipt }, AbortSignal.timeout(20000))
  if (!sub || !email || !refresh) throw new Failure(409, 'missing_grant')
  return { sub, email, refresh: JSON.stringify([attempt.proof, refresh]), webClient: site }
}

export async function renewHosted(grant: Grant, windows: boolean, signal: AbortSignal): Promise<Renewal> {
  if (grant.webClient !== site) throw new Failure(503, 'web_client_unavailable')
  const [proof, refresh] = JSON.parse(grant.refresh)
  const result = await post('renew', { proof, refresh, windows }, signal)
  signal.throwIfAborted()
  if (result.sub !== grant.sub || result.email !== grant.email) throw new Failure(409, 'wrong_account')
  if (!result.refresh || !result.token || !result.seconds || result.seconds <= 0) throw new Failure(503, 'provider_error')
  return {
    grant: { ...grant, refresh: JSON.stringify([proof, result.refresh]) },
    access: { token: result.token, until: Date.now() + result.seconds * 1000 - 120000 }
  }
}
