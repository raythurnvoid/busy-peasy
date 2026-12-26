/* eslint-disable @typescript-eslint/explicit-function-return-type */
// The Google tab can lose window.opener during authentication. Keep the two original tabs open.
const script = `
const message = document.querySelector('p')
const button = document.querySelector('button')
const fail = () => { message.textContent = 'Sign-in stopped. Return to Busy Peasy and start again.' }
function connect() {
  const parent = window.opener
  window.opener = null
  if (!parent) return fail()
  window.onmessage = async event => {
    if (event.source !== parent || !event.origin.startsWith('https://') || !event.ports[0]) return
    window.onmessage = null
    const request = event.data
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(event.origin))
    request.originHash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2,'0')).join('')
    const action = request.accountId ? 'Reconnect account ' + request.accountId : 'Add Google Calendar'
    const access = request.windows ? 'Windows can read and edit events through this server.' : 'The server and its approved readers can read your events.'
    message.textContent = action + '. ' + access + ' Continue only if this is your own trusted server and you started this request.'
    document.querySelector('strong').textContent = event.origin
    button.hidden = false
    button.onclick = () => {
      button.disabled = true
      const id = crypto.randomUUID()
      const channel = new BroadcastChannel(id)
      channel.onmessage = ({ data }) => {
        channel.close()
        event.ports[0].postMessage(data)
        message.textContent = data.receipt ? 'Return to Busy Peasy to check save and sync.' : 'Sign-in stopped. Return to Busy Peasy.'
      }
      sessionStorage.flow = JSON.stringify({ id, request })
      const popup = window.open('/google/authorize')
      delete sessionStorage.flow
      if (!popup) {
        channel.close()
        button.disabled = false
        message.textContent = 'Allow the Google tab and try again.'
      }
    }
  }
  parent.postMessage('busy-peasy-ready', '*')
}
async function authorize() {
  window.opener = null
  const params = new URLSearchParams(location.search)
  history.replaceState(null, '', location.pathname)
  const { id, request, ticket, state } = JSON.parse(sessionStorage.flow)
  delete sessionStorage.flow
  const channel = new BroadcastChannel(id)
  const start = location.pathname === '/google/authorize'
  if (start !== !!request) throw Error()
  if (!start && (params.getAll('state').length !== 1 || params.get('state') !== state ||
      params.getAll('code').length + params.getAll('error').length !== 1)) throw Error()
  const res = await fetch(start ? '/google/begin' : '/google/finish', {
    method:'POST', redirect:'error', headers:{'content-type':'application/json'},
    body:JSON.stringify(start ? request : { ticket, state, code:params.get('code') })
  })
  const data = await res.json()
  if (res.ok && data.url) {
    const url = new URL(data.url)
    if (url.origin !== 'https://accounts.google.com') throw Error()
    sessionStorage.flow = JSON.stringify({ id, ticket:data.ticket, state:url.searchParams.get('state') })
    location.replace(data.url)
    return
  }
  channel.postMessage(data.receipt ? { receipt:data.receipt } : { error:params.has('error') ? 'consent_failed' : data.error })
  channel.close()
  message.textContent = 'Return to Busy Peasy.'
  window.close()
}
if (location.pathname === '/google/connect') connect()
else authorize().catch(fail)
`

export function page(headers, nonce) {
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Busy Peasy · Google Calendar</title>
<style nonce="${nonce}">body{margin:0;display:grid;place-items:center;min-height:100vh;background:#f6efe3;color:#2a1e16;font:18px/1.5 Georgia,serif}main{max-width:29rem;padding:2rem}strong{overflow-wrap:anywhere;color:#713e21}button{background:#713e21;color:white;font:inherit;border:0;border-radius:.5rem;padding:.7rem 1.2rem;cursor:pointer}</style>
<main><h1>Busy Peasy</h1><strong></strong><p>Checking this request…</p><button hidden>Continue with Google</button></main>
<script nonce="${nonce}">${script}</script>`, {
    headers: {
      ...headers, 'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`
    }
  })
}
