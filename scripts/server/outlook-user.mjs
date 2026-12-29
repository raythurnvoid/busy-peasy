/* eslint-disable @typescript-eslint/explicit-function-return-type */
// Plays the user on the page of `busy-peasy login outlook`, against the fake Microsoft: outlook-user.mjs LINK EMAIL
import { request } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

export function send(origin, path, body, tab = '') {
  return new Promise((resolve, reject) => {
    const headers = { origin, 'content-type': 'application/json', 'x-tab': tab }
    request(origin + path, { method: 'POST', headers }, async (res) => {
      const parts = []
      for await (const part of res) parts.push(part)
      resolve({ status: res.statusCode, headers: res.headers, data: Buffer.concat(parts) })
    })
      .on('error', reject)
      .end(JSON.stringify(body))
  })
}

// Opens the link and waits for Microsoft's page.
export async function open(link) {
  const { origin, hash } = new URL(link)
  const { status, data } = await send(origin, '/open', { secret: hash.slice(1) })
  if (status !== 200) return { status }
  const { tab } = JSON.parse(data)
  const post = (path, body) => send(origin, path, body, tab)
  await post('/size', { width: 960, height: 640, scale: 1, mobile: false })
  // The last message of the page, or undefined while the sign-in is open.
  let after = -1
  let host = ''
  const look = async () => {
    const { headers, data } = await post('/picture', { after, host })
    after = Number(headers['x-number'])
    host = headers['x-host']
    return { host, picture: data.length, message: decodeURIComponent(headers['x-message']) }
  }
  while (!(await look()).host.startsWith('login.'));
  // Microsoft's field must be there before the first key.
  await sleep(1000)
  return { status, post, look }
}

export async function signIn(link, email, replace = false) {
  const { post, look } = await open(link)
  await post('/input', [
    ...(replace ? [{ type: 'key', key: 'a', ctrl: true }] : []),
    ...(email ? [{ type: 'text', text: email }] : []),
    { type: 'key', key: 'Tab' },
    { type: 'text', text: 'marker-password' },
    { type: 'key', key: 'Enter' }
  ])
  for (;;) {
    const { message } = await look()
    if (message) return message
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log(await signIn(process.argv[2], process.argv[3]))
