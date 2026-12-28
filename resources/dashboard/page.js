/* eslint-disable @typescript-eslint/explicit-function-return-type */
const callback =
  location.pathname === '/oauth/google/callback'
    ? new URLSearchParams(location.hash.slice(1))
    : null
if (callback) history.replaceState(null, '', '/')
window.opener = null
const content = document.querySelector('#content')
const notice = document.querySelector('#notice')
// Keep the browsers paired with version 0.5.19 or older.
for (const store of [sessionStorage, localStorage]) {
  if (store.owner) store.dashboard = store.owner
  delete store.owner
}
const key = () => sessionStorage.dashboard || localStorage.dashboard
const attempt = () => JSON.parse(sessionStorage.attempt || 'null')
const date = (ms) => (ms ? new Date(ms).toLocaleString() : 'Never')

function show(parent, tag, text = '') {
  const item = document.createElement(tag)
  item.textContent = text
  parent.append(item)
  return item
}
function button(parent, text, action, secondary = false) {
  const item = show(parent, 'button', text)
  if (secondary) item.className = 'secondary'
  item.onclick = async () => {
    notice.textContent = ''
    item.disabled = true
    try {
      await action()
    } catch (error) {
      notice.textContent = error.message
      if (error.message === 'forbidden') pair()
    } finally {
      item.disabled = false
    }
  }
}

async function api(path, body) {
  const headers = { 'Content-Type': 'application/json' }
  if (key()) headers['X-Busy-Peasy-Dashboard'] = key()
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers,
    body: JSON.stringify(body),
    redirect: 'error'
  })
  const value = await response.json()
  if (!response.ok) throw new Error(value.code || 'Request failed. Check the service.')
  return value
}

function pair() {
  content.replaceChildren()
  show(content, 'p', 'In your private admin terminal, request a pairing code. Enter it here only.')
  const label = show(content, 'label', 'Pairing code')
  const input = show(label, 'input')
  input.type = 'password'
  input.autocomplete = 'off'
  const remember = show(content, 'input')
  remember.type = 'checkbox'
  remember.id = 'remember'
  show(content, 'label', 'Remember this private browser for 30 days').htmlFor = remember.id
  show(content, 'br')
  button(content, 'Pair this browser', async () => {
    const { key } = await api('/pair', { code: input.value.trim(), remember: remember.checked })
    delete sessionStorage.dashboard
    delete localStorage.dashboard
    delete sessionStorage.attempt
    if (remember.checked) localStorage.dashboard = key
    else sessionStorage.dashboard = key
    await load()
  })
}

async function change(path, body) {
  await api(path, body)
  await load()
}

async function begin(target) {
  const { url, tab, requestId } = await api('/sign-in', target)
  sessionStorage.attempt = JSON.stringify({ requestId, tab })
  location.assign(url)
}

async function privateLogin(params) {
  const { requestId } = await api('/sign-in/private', params)
  sessionStorage.privateLogin = requestId
  await load()
}

async function load() {
  const state = await api('/state')
  content.replaceChildren()
  show(content, 'p', 'Read only · Server ' + state.version)
  button(content, 'Refresh status', load, true)
  const requestId = sessionStorage.privateLogin
  if (requestId) {
    const result = await api('/sign-in/status', { requestId }).catch(() => null)
    if (!result) delete sessionStorage.privateLogin
    else if (result.status === 'done')
      show(content, 'p', 'Saved account ' + result.accountId + '. Sync · ' + result.sync)
    else if (!result.link)
      show(content, 'p', 'Private sign-in · ' + (result.error || result.status))
  }
  show(content, 'h2', 'Sign-in requests')
  show(
    content,
    'p',
    'Approved clients can read all current and future calendars. Only continue a request you expect.'
  )
  const open = state.requests.some((r) => !r.via && r.status === 'open')
  for (const r of state.requests) {
    const card = show(content, 'article')
    const client = state.clients.find((c) => c.id === r.caller)
    const account = state.accounts.find((a) => a.id === r.accountId)
    show(
      card,
      'strong',
      account
        ? 'Reconnect Google ' + account.email + ' (#' + account.id + ')'
        : 'Add a Google account'
    )
    show(
      card,
      'p',
      (client?.name || 'Paired browser') +
        ' · ' +
        r.caller +
        ' · ' +
        r.status +
        ' until ' +
        date(r.expiresAt)
    )
    const target = { requestId: r.requestId }
    if (r.via === 'ssh') show(card, 'p', 'SSH request ' + r.requestId)
    else if (r.via) {
      show(card, 'p', 'Sign-in link · ' + r.via)
      if ((client || r.caller === 'dashboard:' + state.device) && r.status === 'waiting') {
        show(card, 'p', r.via === 'local'
          ? 'Open this link on this computer.'
          : 'Open this link on your trusted device.')
        const link = show(card, 'input')
        link.readOnly = true
        link.value = r.link
        link.onclick = () => link.select()
      }
    }
    else if (!open) button(card, 'Continue with Google', () => begin(target))
    button(card, 'Cancel request', () => change('/sign-in/cancel', target), true)
  }
  show(content, 'h2', 'Accounts')
  if (!open && state.routes.native) button(content, 'Add Google account', () => begin({ provider: 'google' }))
  if (state.routes.private)
    button(content, 'Add from another device', () => privateLogin({ provider: 'google' }))
  for (const account of state.accounts) {
    const card = show(content, 'article')
    show(card, 'strong', account.email + ' · #' + account.id)
    const outlook = account.provider === 'outlook'
    show(card, 'p', (outlook ? 'Outlook · ' : 'Google · ') + account.status + ' · Last sync ' + date(account.lastSyncAt))
    if (outlook && account.lastError) show(card, 'p', account.lastError)
    if (!outlook && state.routes.private)
      button(card, 'Reconnect from another device', () => privateLogin({ accountId: account.id }))
    for (const w of state.warnings.filter((w) => w.accountId === account.id))
      show(card, 'p', w.code + ' · Calendar may be incomplete').className = 'warning'
    for (const lost of state.missing.filter((c) => c.accountId === account.id)) {
      show(card, 'p', 'Missing calendar · ' + lost.name)
      button(
        card,
        'Confirm removal',
        async () => {
          if (confirm('Stop expecting ' + lost.name + ' in this account? This clears its warning.'))
            await change('/calendars/forget', { id: lost.id })
        },
        true
      )
    }
    if (!outlook && !open && state.routes.native) button(card, 'Reconnect', () => begin({ accountId: account.id }))
    button(
      card,
      'Remove',
      async () => {
        if (confirm('Remove ' + account.email + ' and its saved calendar data from this server?'))
          await change('/accounts/remove', { id: account.id })
      },
      true
    )
  }
  show(content, 'h2', 'Client access · ' + state.access)
  show(
    content,
    'p',
    'Compare the ID with the private file on the server. A name alone proves nothing. Agents can see details. Programs get event summaries.'
  )
  button(
    content,
    state.access === 'off' ? 'Restore approved access' : 'Pause all clients',
    () => change('/access', { access: state.access === 'off' ? 'read' : 'off' }),
    true
  )
  for (const { id, name, program, level } of state.clients) {
    const card = show(content, 'article')
    show(card, 'strong', (program ? 'Program · ' : 'Agent · ') + name)
    show(card, 'p', level)
    show(card, 'code', id)
    show(card, 'br')
    if (level === 'pending' && state.access === 'read')
      button(card, program ? 'Allow summaries' : 'Allow read only', () =>
        change('/agents/level', { id, program, level: program ? 'calendar' : 'read' })
      )
    if (level !== 'off')
      button(
        card,
        level === 'pending' ? 'Deny' : 'Revoke',
        () => change('/agents/level', { id, program, level: 'off' }),
        true
      )
    button(card, 'Remove', () => change('/agents/remove', { id, program }), true)
  }
  show(content, 'h2', 'Paired browsers')
  for (const { id, expiresAt } of state.devices) {
    const card = show(content, 'article')
    show(card, 'strong', id === state.device ? 'This browser' : 'Other browser')
    show(card, 'p', id + ' · Expires ' + date(expiresAt))
    button(card, 'Unpair', () => change('/devices/remove', { id }), true)
  }
  button(content, 'Pair another browser', async () => {
    const { code } = await api('/devices/code', {})
    content.replaceChildren()
    show(
      content,
      'p',
      'Enter this once in your other browser on this PC within ten minutes. Keep it private.'
    )
    show(content, 'code', code)
    show(content, 'br')
    button(content, 'Back', load)
  })
}

async function start() {
  if (!key()) return pair()
  if (callback) {
    if (!attempt()) throw new Error('Return to the browser tab where you started.')
    const { accountId } = await api('/sign-in/finish', {
      ...attempt(),
      state: callback.get('state')
    })
    delete sessionStorage.attempt
    notice.textContent = 'Saved account ' + accountId + '. The first sync has started.'
  }
  await load()
}
start().catch((error) => {
  notice.textContent = error.message
  if (error.message === 'forbidden') pair()
  else {
    content.replaceChildren()
    button(content, 'Back to calendar access', load)
  }
})
