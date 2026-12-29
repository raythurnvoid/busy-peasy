/* eslint-disable @typescript-eslint/explicit-function-return-type */
// Microsoft for the tests. The service starts its real browser, and every website in it is this server.
import childProcess, { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import os, { tmpdir } from 'node:os'
import { join } from 'node:path'
import timers from 'node:timers/promises'

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
const at = (day, hour) => ({
  DateTime: new Date(Math.floor(Date.now() / 86400000 + day) * 86400000 + hour * 3600000)
    .toISOString()
    .slice(0, 19),
  TimeZone: 'UTC'
})
let made = 0
let refused

function token(email, life = 93600) {
  const claims = {
    aud: 'https://outlook.office.com',
    appid: '9199bf20-a13f-4107-85dc-02114787ef48',
    tid: 'test',
    scp: 'Calendars.ReadWrite',
    exp: Math.floor(Date.now() / 1000) + life,
    upn: email,
    number: ++made
  }
  return 'e30.' + encode(claims) + '.marker-signature'
}

// The calendar of Outlook. It refuses a token that has ended. refuse: also the first one it sees.
let created
export function outlookApi(url, init, settings, log) {
  const raw = init.headers.Authorization.slice('Bearer '.length)
  const { exp, upn, number } = JSON.parse(Buffer.from(raw.split('.')[1], 'base64url').toString())
  if (settings.refuse) refused ??= number
  if (number === refused || exp * 1000 <= Date.now()) {
    log('outlook-refused')
    return Response.json({}, { status: 401 })
  }
  log('outlook-read')
  const base = 'https://outlook.office.com/api/beta/me/calendars'
  if (settings.writes) {
    if (url.pathname.endsWith('/calendar/getschedule'))
      return Response.json({ value: JSON.parse(init.body).Schedules.map((ScheduleId) => ({ ScheduleId })) })
    if (url.pathname.endsWith('/events/one/accept') && init.method === 'POST') {
      log('outlook-accept')
      return new Response(null, { status: 202 })
    }
    if (url.pathname.endsWith('/main/events') && init.method === 'POST') {
      log('outlook-create')
      created = { ...JSON.parse(init.body), Id: 'created', IsOrganizer: true, Type: 'SingleInstance' }
      return Response.json(created)
    }
    if (created && url.pathname.endsWith('/events/created')) {
      if (init.method === 'PATCH') {
        log('outlook-update')
        Object.assign(created, JSON.parse(init.body))
      }
      if (init.method === 'DELETE') {
        log('outlook-delete')
        created = undefined
        return new Response(null, { status: 204 })
      }
      return Response.json(created)
    }
  }
  if (url.href === base)
    return Response.json({
      value: [{ Id: 'main', Name: 'Calendar', IsDefaultCalendar: true, CanEdit: true }]
    })
  if (url.pathname.endsWith('/MasterCategories')) return Response.json({ value: [] })
  const daily = {
    Id: 'daily',
    Type: 'SeriesMaster',
    Subject: 'marker-daily',
    Start: at(0, 9),
    End: at(0, 10)
  }
  if (url.pathname.endsWith('/instances'))
    return Response.json({
      value: [{ ...daily, Id: 'today', Type: 'Occurrence', SeriesMasterId: 'daily' }]
    })
  return Response.json({
    value: url.searchParams.has('$deltatoken')
      ? []
      : [
          {
            Id: 'one',
            Type: 'SingleInstance',
            Subject: 'marker-outlook ' + upn,
            Attendees: [{ EmailAddress: { Address: upn } }],
            Start: at(0, 14),
            End: at(0, 15)
          },
          {
            ...daily,
            Recurrence: {
              Pattern: { Type: 'Daily', Interval: 1 },
              Range: {
                Type: 'NoEnd',
                StartDate: at(0, 9).DateTime.slice(0, 10),
                RecurrenceTimeZone: 'UTC'
              }
            }
          }
        ],
    '@odata.deltaLink': base + '/main/calendarview?$deltatoken=next'
  })
}

const html = (body) =>
  `<!doctype html><title>Fake</title><style>body,input,button{font:20px sans-serif}</style>${body}`

async function website(req, res, settings) {
  const { host, cookie = '' } = req.headers
  const url = new URL(req.url, 'https://' + host)
  let form = ''
  for await (const chunk of req) form += chunk
  const go = (address, headers) => res.writeHead(302, { Location: address, ...headers }).end()
  const show = (body) =>
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html(body))
  if (host === 'login.microsoftonline.com') {
    const args = new URLSearchParams(form)
    if (args.get('passwd') === 'marker-password') {
      // An empty field should fail the account check instead of looping back to the login page.
      const session = Buffer.from(args.get('loginfmt') || 'empty@example.com').toString('base64url')
      return go('/', {
        'Set-Cookie': `ESTSAUTHPERSISTENT=marker-session-${session}; Path=/; Secure; HttpOnly; SameSite=None; Max-Age=7776000`
      })
    }
    const session = /ESTSAUTHPERSISTENT=marker-session-([\w-]+)/.exec(cookie)?.[1]
    if (session && !settings().signedOut)
      return go('https://outlook.cloud.microsoft/calendar/?code=' + session)
    return show(
      '<form method=post><input name=loginfmt autofocus><input name=passwd type=password><button>Sign in</button></form>'
    )
  }
  if (host !== 'outlook.cloud.microsoft') return res.writeHead(404).end()
  if (url.pathname !== '/calendar/') return res.end()
  const code = url.searchParams.get('code')
  if (!code) return show(`<script>location.replace('https://login.microsoftonline.com/')</script>`)
  const email = Buffer.from(code, 'base64url').toString()
  const headers = { Authorization: 'Bearer ' + token(email, settings().tokenLife) }
  show(
    `Outlook<script>fetch('/owa/', { method: 'POST', headers: ${JSON.stringify(headers)} })</script>`
  )
}

// Loaded in the service. It changes only how the service starts the browser and which network it sees.
export async function fakeOutlook(settings) {
  const folder = mkdtempSync(join(tmpdir(), 'fake-'))
  const [key, cert] = ['key', 'cert'].map((name) => join(folder, name))
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-subj',
      '/CN=fake',
      '-keyout',
      key,
      '-out',
      cert
    ],
    { stdio: 'ignore' }
  )
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) =>
    website(req, res, settings)
  )
  rmSync(folder, { recursive: true })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  // check-install.sh looks for open ports of the service, and this one is not its own.
  writeFileSync(join(process.env.STATE_DIRECTORY, 'fake-port'), `${server.address().port}`)
  const { spawn } = childProcess
  childProcess.spawn = (file, args, options) =>
    spawn(
      file,
      [
        `--host-resolver-rules=MAP * 127.0.0.1:${server.address().port}`,
        '--ignore-certificate-errors',
        ...args
      ],
      options
    )
  const { setTimeout: sleep } = timers
  // The fake needs no time for its last cookie, and the test reads the last message of the page at once.
  const short = { 5000: 300, 2000: 300 }
  timers.setTimeout = (ms, ...more) =>
    sleep(short[ms] ?? (settings().shortDeadline && ms === 60_000 ? 3000 : ms), ...more)
  const { networkInterfaces } = os
  os.networkInterfaces = () => {
    const { tailscale } = settings()
    return {
      ...networkInterfaces(),
      tailscale0: tailscale && [{ family: 'IPv4', address: tailscale }]
    }
  }
  syncBuiltinESMExports()
}
