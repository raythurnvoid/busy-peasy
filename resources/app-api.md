# Busy Peasy App API

On a Linux server the routes, tokens and answers are the same. The file is
`/run/user/<user ID>/busy-peasy/agent-api.json`. It has no `url`: send the requests to the Unix socket `agent.sock` in the
same folder, with `Host: localhost`. The user answers with `~/.local/bin/busy-peasy allow` in a terminal, not in a window.
So show the `error` text of `waiting` and `denied`. It has the command. A limit there: 3 apps and agents can wait, and 20 can
be saved. Treat `result.incomplete: true` as an incomplete calendar.
[The Linux guide](../docs/linux-server.md#read-it-from-a-script) has an example with curl.
The file paths and prompts below apply to Windows.

For apps and scripts that read the calendar. AI agents use the MCP server or the CLI (`busy-peasy.mjs`) instead. The App
API needs Busy Peasy 0.5.0 or newer.

Busy Peasy is a calendar app on the user's Windows PC. It syncs all their Google and Microsoft 365 calendars. Your
app can ask to read the titles and times of the events, and the names of the guests. The user must allow it once.

## Rules

- Everything is HTTP on this PC: `POST`, JSON in, JSON out.
- Call it from a Node or native process. **Do not call it from a web page or a browser window** (also not an Electron
  renderer): browsers send an `Origin` header, and Busy Peasy refuses every request that has one.
- Use the `url` from the file as it is. Do not change `127.0.0.1` to `localhost`.
- An answer is `{"result": ...}`, or `{"error": "text for people"}` with an HTTP error status. Decide by the status and
  `code`, never by the error text. Treat a `code` you do not know as an error, and show the `error` text.
- Ignore fields you do not know. New fields may come. Fields here do not change or go away inside `/api/v1`.

## Step 1. Find Busy Peasy

Read `%APPDATA%\busy-peasy\agent-api.json`. Read it again **before every call**: the port and the start
token change each time Busy Peasy starts.

```json
{ "url": "http://127.0.0.1:53121", "token": "4be1…64 hex characters…", "version": "0.5.0" }
```

`token` here is the *start token*. In this API it only lets you register. Never store or log it. No file: Busy Peasy is closed, or the
user turned access off in its tray menu. You cannot tell which.

## Step 2. Check that it is really Busy Peasy

After a crash the file can point to a port that another program uses now. So prove it before you send any token.

```
POST {url}/api/v1/hello            (no Authorization header)
{"nonce": "<64 random lowercase hex characters>"}

200 {"result": {"proof": "<64 lowercase hex characters>"}}
```

`proof` must equal HMAC-SHA256 in lowercase hex. The key is the start token, used as text. The message is the nonce, used as
text. Status `401`: this Busy Peasy is too old for this API. Anything else that is not a right proof: treat it as "not
running".

## Step 3. Ask the user, once

Do this **only when the user clicks something like "Connect calendar"**. Never do it from a timer or at start: each
register opens a prompt.

```
POST {url}/api/v1/register
Authorization: Bearer <start token>
{"name": "Example app"}

200 {"result": {"token": "<your own token>", "name": "Example app"}}
```

- `name` is what the user sees. At most 40 characters: letters, digits, spaces and `. _ ( ) + -`. The answer can have
  another name, such as "Example app (2)", when the name is taken. Show that name to the user.
- The answer comes at once. It does not wait for the user.
- Before `register`, check that you can save a token: save an empty one (an empty file means "no token"). If saving fails
  only after `register`, the user sees a question for a token that nobody has.
- Store your own token in a file that only this Windows user can read. "Keep the token" below shows how in plain Node.
  Never put it in a log, a command line, a repo or a synced folder.
- It works until the user removes your app, also after a restart of Busy Peasy. Two exceptions: it is lost if Busy
  Peasy closes before the user answers, and if Busy Peasy loses its own list (rare).
- If you lose your token, register again on a click. The old entry stays until the user removes it.
- `401`: Busy Peasy restarted a moment ago. Let the user click again.
- `429`: the user said no to this name before, or too many apps are waiting or saved. Show the `error` text. It says
  what the user can do.

## Step 4. Read events

```
POST {url}/api/v1/listEvents
Authorization: Bearer <your own token>
{"start": 1797951600000, "end": 1798038000000}

200 {"result": {"events": [
  {"id": 4182, "title": "Design review", "start": 1797949800000, "end": 1797953400000, "allDay": false,
   "guests": ["Ann Lee", "Bob Stone"]},
  {"id": 4190, "title": "Weekly sync", "start": 1797955200000, "end": 1797957000000, "allDay": false, "guests": []},
  {"id": 3977, "title": "Company holiday", "start": 1797980400000, "end": 1798066800000, "allDay": true, "guests": []}
]}}
```

`start` and `end` are whole numbers: milliseconds since 1970 in UTC, like `Date.now()`. `end` is after `start`, at most 32
days later. (The all-day example is from a PC in UTC+1.)

What you get:

- **Every event that touches the range**, first start first. So an event that already runs is in the list, with a `start`
  before your `start`. An event that ended exactly at your `start` is not. An event that starts exactly at your `end` is
  not.
- **Only about 60 days back and 1 year ahead.** Outside of that, events are missing from the list.
- **To also get an event that starts exactly at your limit**, send the limit plus 1 as `end`. The 32 days are the limit also
  then.
- **Times** are the same milliseconds. They have no time zone. Show them in the PC's time zone (`new Date(start)`).
- **All-day events** have `allDay: true`. `start` is midnight on this PC at the first day. `end` is midnight after the last
  day. Show only the date.
- **Repeated events**: one entry for each time it happens, each with its own `id`.
- **The same meeting in two calendars** comes once: same start, and the same calendar UID or, across two accounts, the
  same title. `guests` then has the names from all copies with the same end.
- **`guests`** is a list of names, as plain text: the organizer first, then the other people. It leaves out the user,
  people who declined, rooms, and people whose name Busy Peasy does not know. It never has an email address or a part of
  one. Each name comes once, and there are at most 50 for each event.
- **An empty `guests` list is normal**: the event has no guests, or no name is known. Google calendars often give only the
  email address of a guest. So names are only hints: some can be missing. Do not count them, and do not show "no guests".
- **Not in the list**: cancelled events, events the user declined, and calendars the user hides in Busy Peasy. Invites
  with no answer yet, or "maybe", are in the list.
- `title` can be empty. Show "(No title)".
- `id` is good as a key in a list. Do not save it: it can change after the event is edited.

The data is Busy Peasy's local copy. It syncs about every 2 minutes, so ask at most once a minute. The only exception is
the check while you wait for the user (next part).

An empty list can also mean that no calendar is connected, a sign-in ended, or the first sync still runs. Busy Peasy
itself tells the user about sign-in problems. So write "No events found in Busy Peasy", not "You are free".

## While the user has not answered

- Reading is safe. Busy Peasy shows one question for each app, and a read never adds a second one. The user cannot
  close the question without an answer, and after Deny no read opens it again.
- While your screen is open and the answer is `waiting`, you may ask every 2 seconds. This is the only exception to "at
  most once a minute". When your screen closes, stop asking.
- If the user turns access off and on again before the answer, your next read shows the question again. If Busy Peasy
  closes before the answer, your token is gone and you get `401`.

## States and errors

| What happens | Meaning | What to do |
| --- | --- | --- |
| No file, no connection, or wrong proof | Closed, or access is off | Show "Open Busy Peasy. If it is open, check that Agents and apps is not Off in its tray menu". Keep your token. Try again at the next normal read. Do not start Busy Peasy yourself |
| `hello` gives `401` | Too old | Show "Update Busy Peasy" |
| `403` with `"code": "waiting"` | The user has not answered yet | Show "Answer the question in Busy Peasy". Ask again every 2 seconds, but only while your screen is open |
| `403` with `"code": "denied"` | The user said no, or turned it off later | Show "Access is off. Change it in the Busy Peasy tray menu: Agents and apps". Keep the token: it works again if the user allows it there |
| `401` on `listEvents` | Your token is unknown: the user removed your app, Busy Peasy closed before the user answered, or it lost its list | Delete the token. Show the Connect button again. **Do not register by yourself** |
| `400` | A bad value, or Busy Peasy could not read its data | Read the `error` text. Do not ask faster than normal |
| `403` without `code` | You sent an `Origin` header, another host, or the wrong kind of token | Fix your code |
| `404` | Unknown method | Fix your code |
| `429` on register | Denied before, or too many | Show the `error` text. Do not register again by yourself |
| `500` on register | Busy Peasy could not save | Show the `error` text |

## The next 5 events in 24 hours

Ask for `now` to `now + 24 h`. Then pick on your side:

```js
events.filter((e) => !e.allDay).slice(0, 5)
```

This keeps a meeting that runs now and leaves out all-day events. To leave out running meetings too, add
`&& e.start >= now`. Do both on the full answer, before you cut to 5.

## Complete example (Node 20 or newer, no packages)

```js
import { createHmac, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const FILE = join(process.env.APPDATA, 'busy-peasy', 'agent-api.json')

async function post(app, method, token, body) {
  const response = await fetch(`${app.url}/api/v1/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000)
  })
  // status last: a field in the answer must not replace it.
  return { ...(await response.json()), status: response.status }
}

// Steps 1 and 2. Gives { app }, or { state } when Busy Peasy cannot be used now.
async function findApp() {
  try {
    const app = JSON.parse(readFileSync(FILE, 'utf8'))
    const nonce = randomBytes(32).toString('hex')
    const { status, result } = await post(app, 'hello', null, { nonce })
    if (status === 401) return { state: 'too-old' }
    const proof = createHmac('sha256', app.token).update(nonce).digest('hex')
    return result?.proof === proof ? { app } : { state: 'not-running' }
  } catch {
    return { state: 'not-running' }
  }
}

// Step 3. Only on a click by the user, and only when you have no token. Use it with saveToken, as shown below.
export async function connect(name) {
  const { app, state } = await findApp()
  if (!app) return { state }
  try {
    const { status, result, error } = await post(app, 'register', app.token, { name })
    if (status === 200) return { token: result.token, name: result.name, state: 'waiting' }
    // 401: Busy Peasy restarted just now. The user can click again.
    return { state: status === 401 ? 'not-running' : 'error', error }
  } catch {
    return { state: 'not-running' }
  }
}

// Step 4. state: ok, waiting, denied, not-connected (delete the token), not-running, too-old or error.
export async function nextEvents(token, now = Date.now()) {
  const { app, state } = await findApp()
  if (!app) return { state }
  try {
    const { status, code, result, error } = await post(app, 'listEvents', token, { start: now, end: now + 24 * 3600_000 })
    if (status === 200) return { state: 'ok', events: result.events.filter((e) => !e.allDay).slice(0, 5) }
    if (status === 401) return { state: 'not-connected' }
    return { state: code === 'waiting' || code === 'denied' ? code : 'error', error }
  } catch {
    return { state: 'not-running' }
  }
}
```

## Keep the token (plain Node on Windows)

```js
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

const SYSTEM = join(process.env.SystemRoot, 'System32')

// Only this Windows user may read the file. That is set on the empty file, before the token is in it. It throws if
// Windows refuses: then do not save the token, and show an error.
export function saveToken(file, token) {
  const sid = execFileSync(join(SYSTEM, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8' }).match(/S-1-[\d-]+/)[0]
  writeFileSync(file, '')
  execFileSync(join(SYSTEM, 'icacls.exe'), [file, '/reset'], { stdio: 'ignore' })
  execFileSync(join(SYSTEM, 'icacls.exe'), [file, '/inheritance:r', '/grant:r', `*${sid}:F`], { stdio: 'ignore' })
  writeFileSync(file, token)
}
```

On the user's click, check first that you can save, then ask:

```js
saveToken(file, '')
const { token, name, state, error } = await connect('Example app')
if (token) saveToken(file, token)
```

A Node file mode such as `0o600` does nothing on Windows. Busy Peasy's own agent client protects its tokens in this way too.
The token is not encrypted, so an administrator or another program of the same user can read it. Windows DPAPI also
encrypts it, but a program of the same user can still decrypt it. Node has no DPAPI. In Electron it is `safeStorage`.
From plain Node it needs PowerShell and about 1 second for each save or read.

To test with a dev run of Busy Peasy, use the folder `busy-peasy-dev` in place of `busy-peasy`.
