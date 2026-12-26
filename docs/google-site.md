# Activate Google sign-in on the Busy Peasy site

Only the product operator does this. A release of the desktop app or Linux package does not
activate this service. Do not enable private or public links until the shared service is ready.
Customers need no Google Cloud project, Web credential or registered return address.

## Before activation

1. Get approval for the site to process Google identity, sign-in codes and tokens, including
   renewal requests. Review the privacy notice and Google consent screen. The site runs on
   Cloudflare. Keep production and test projects separate. Confirm the operator controls the
   domain, DNS, Cloudflare account, existing `busy-peasy-website` Worker and Google project.
   Check any automatic build hooks before deploying. Only the operator should control this origin.
   Do not host third-party code or customer content there.
2. In the product project enable the Calendar API. Create one **Web application** OAuth client.
   Register only `https://busy-peasy.bonobo-senate.com/google/callback` for this flow.
   [Google requires an exact match](https://developers.google.com/identity/protocols/oauth2/web-server).
   No private host, public customer address or Tailscale name belongs in that list.
   Configure the [brand and authorized domain](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification).
   Complete Google's required scope verification and check company restrictions. A testing grant
   [can expire after seven days](https://developers.google.com/identity/protocols/oauth2#expiration).
3. Review the [permissions](https://developers.google.com/workspace/calendar/api/auth).
   Both stages request `openid email`. The calendar step adds `calendar.calendarlist.readonly`.
   Linux adds `calendar.events.readonly`. Windows adds `calendar.events` and asks for the optional
   `calendar.calendars.readonly`. Each calendar scope has the prefix `https://www.googleapis.com/auth/`.
4. Use a protected operator workspace with no real secrets in the checkout. Install the locked
   dependencies. Check the Worker bundle with
   `vp env exec pnpm dlx wrangler deploy --dry-run --config scripts/website/wrangler.jsonc`.
   This config serves the [allowed static assets](https://developers.cloudflare.com/workers/static-assets/binding/)
   in `website` and runs the Worker first for `/google/*`. Keep the Worker source, maps, local settings
   and logs outside the assets folder. The config in `website` is only for local static preview.
   Keep the combined Worker config for later download-page changes too.
   Test the Google token request in the Workers runtime with the configured date. The Worker uses
   [manual redirects](https://developers.cloudflare.com/workers/runtime-apis/request/) and rejects
   non-success responses. With this date, `redirect: 'error'` fails before the request leaves the Worker.
5. Check Cloudflare logging, analytics, tracing, caching, proxy rules and error collection.
   Disable capture of callback queries, bodies, identity and authorization data on every layer.
   Bypass cache for `/google/*`. Do not use redirects, injected scripts or rewrites on these paths.
   Stop if these controls or the handling of authorization codes are unacceptable. Set abuse and
   request limits without logging request content. Preserve access to the site for both browsers
   and automated renewal from the server.
6. Use [protected Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
   for `GOOGLE_WEB_ID`, `GOOGLE_WEB_SECRET` and `GRANT_KEY`. The last is 32 independent random bytes
   encoded as unpadded base64url. Preserve it securely across versions. Never paste values into
   chat or arguments. Use the versioned secrets workflow in a protected operator terminal.
   `wrangler secret put` immediately deploys a version. Stage all three together on the existing
   Worker before publishing the combined code. Check binding names and versions without reading values.
7. With separate deployment approval, stage the combined config as a Worker version, verify the
   domain and bindings, then promote that version. Keep Workers.dev and preview URLs off. Check the
   home page and downloads, unknown files returning 404 and the callback returning a clean page.
   Only the exact production origin can serve Google routes. Check the [real account steps](google-login.md#check-google-before-rollout)
   with approved accounts before enabling customer links. Verify a refresh after restart.

## How access works

- The private page opens the Busy Peasy site. The site reads the exact HTTPS address from the
  browser's message origin and shows it with the requested action and permissions. The user must
  verify the host and port. The site cannot certify who owns an unfamiliar server. For Windows
  the address belongs to the enrolled Linux server. The Windows installation also authenticates
  to that server separately. Use only a trusted server.
- The browser sends the site a hash of the origin, a random challenge, an owner check tied to that
  challenge, the access type and the action, including the account number for reconnect. It sends
  no Tailscale login header. The site can see network addresses and may be able to guess a hashed
  value. On first setup Google must be [authoritative for the owner's email](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token).
  Later sign-ins check Google's permanent account identifier.
- Google sends a short-lived authorization code and state to the fixed callback. The page clears
  the query and uses tab storage, a signed identity check and a one-time proof (PKCE). Only an
  encrypted reply passes back to the original page. The site follows no caller-supplied address.
  The installation must prove it started that exact request before the site exchanges the calendar
  code. The app checks permissions and identity and tests renewal before saving.
- The site uses the Web credential for [code exchange and renewal](https://developers.google.com/identity/protocols/oauth2/web-server#offline).
  It sees Google tokens in memory at both steps. It stores no user records or calendar data.
  The installation saves an encrypted grant and its own proof. The service uses the access token
  to read calendars directly. Windows links use the enrolled Linux server during exchange and renewal.
  Local and SSH sign-in use a [Desktop client](https://developers.google.com/identity/protocols/oauth2/native-app)
  and contact Google directly. The product operator can provision a Desktop client for Linux as for
  Windows. The Debian package contains neither the Desktop settings nor Web secrets.

## Failure and rollback

If the site is down, hosted sign-in fails. Already issued access can last until renewal. A temporary
renewal failure keeps the saved grant and sync retries. Check account status and warnings before
relying on cached events. Google revocation can require another sign-in. Removing an account deletes
the local connection. For provider revocation use Google's account settings and review
[the effect on other grants in the same project](https://developers.google.com/identity/protocols/oauth2/web-server#tokenrevoke).

Keep the prior working combined Worker version and its bindings available. Restore it if checks fail.
A static-only rollback stops hosted renewal. Do that only as an explicit shutdown. Losing or replacing
the encryption key or Web client can require all hosted accounts to reconnect. Keep the original data
key, Desktop client and current approvals for package rollback. Never restore stale approvals.
A pre-feature release cannot use hosted grants. Keep the service stopped until a compatible signed
version is ready if safe rollback is unavailable.
