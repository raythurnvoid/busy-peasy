# Read Google calendars on a Linux server

The server runs without a desktop. It syncs Google calendars at startup and every two minutes.
Agents use local MCP. Scripts can use HTTP over a Unix socket, a file only approved Linux users can open.
To approve a client or use the original sign-in, open a browser on the Linux PC itself. You can use its remote desktop.
Close the browser or log out after setup. The service keeps running.
For optional Google sign-in from another PC, see [Google login](google-login.md). Client approval stays here.
The server has no event changes, Microsoft 365, scheduling tools, reminders or screen controls.

**Before deployment** check the host, separate Linux logins and Google client. Local tests use fake
Google data. Only a real sign-in can confirm company policy, consent and renewal.

## Prepare the host

1. Use an amd64 Debian-family host with systemd 250 or later and a normal desktop browser.
   Check `uname -m`, `systemctl --version`, `systemd-creds has-tpm2` and `ss -ltn 'sport = :718'`.
   Port 718 must be free. `cat /proc/sys/net/ipv4/ip_unprivileged_port_start` must give a number
   above 718. The system socket reserves `127.0.0.1:718` for the owner page. Never forward it.
   The owner page uses this PC's loopback address. It needs no domain, proxy or web registration.
   Use an admin login with sudo. Install curl, jq and openssl if missing. The package includes Node.
2. Check each agent login with `id` and `sudo -n -l`. Use separate, unprivileged logins. Any process
   under an approved login can copy its token and read calendars. An agent that controls your desktop,
   browser, admin terminal or service can approve itself. Stop if it shares your login, can control containers,
   bind privileged ports or run admin commands. Keep browser debugging off. Use a separate admin desktop
   with no shared session, profile or clipboard with the agents. Read only still permits disclosure of meetings.
3. Pick one setup with the operator. Neither requires a personal Google project.
   - **Private links** use Tailscale and the [Busy Peasy site](google-site.md). The server needs no
     Desktop credentials. The owner's browser on the server starts the link. The laptop signs in.
   - **Native login** on the server or over SSH uses a [Desktop app](https://developers.google.com/identity/protocols/oauth2/native-app)
     client supplied by the operator. The package does not include that client. Keep existing settings
     on upgrades. The client uses a temporary `http://127.0.0.1:<port>/callback`. It renews directly
     with Google. The operator can enable private links too.
4. Ask for `openid email` and only the two Google [Calendar read scopes](https://developers.google.com/workspace/calendar/api/auth)
   `https://www.googleapis.com/auth/calendar.events.readonly` and
   `https://www.googleapis.com/auth/calendar.calendarlist.readonly`. Check publishing and verification.
   An external app in Testing can lose its [refresh grant after seven days](https://developers.google.com/identity/protocols/oauth2#expiration).
   There is no promised renewal interval. Revocation or policy can require another login.

## Install or upgrade

Use a signed package and an independently trusted Ed25519 public key. An unsigned CI artifact is for testing.
Get the three matching files from the same release. In their directory, replace the example version.

```bash
set -euo pipefail
version=REPLACE_WITH_SIGNED_VERSION
file="busy-peasy-server_${version}_amd64.deb"
openssl pkeyutl -verify -pubin -inkey /etc/busy-peasy-release.pub -rawin -in "$file.sha256" -sigfile "$file.sig"
sha256sum "$file" | cmp - "$file.sha256"
test "$(dpkg-deb -f "$file" Package)" = busy-peasy-server
test "$(dpkg-deb -f "$file" Architecture)" = amd64
test "$(dpkg-deb -f "$file" Version)" = "$version"
if current=$(dpkg-query -W -f='${Version}' busy-peasy-server 2>/dev/null); then
  dpkg --compare-versions "$version" gt "$current"
fi
sudo apt install "./$file"
```

The package includes Node 24, creates a service login and group, and leaves a new service stopped.
On upgrade it preserves configuration and data and restarts a running configured service. Plan a short outage.
Check the version on the page, fresh sync and a local read afterwards. Include Node security updates in releases.
Only roll back to a signed version known to support the current database. Removal stops and disables the service
and leaves credentials and state for the owner. Never restore an older approval list over current revocations.

## First setup only

Use a private admin terminal. Never replace keys on a configured server.
[systemd credentials](https://www.freedesktop.org/software/systemd/man/latest/systemd-creds.html)
protect files at rest. A backup with the host secret may also unlock them. Keep credentials, private
settings and calendar data out of ordinary backups.

```bash
sudo bash -euo pipefail <<'ADMIN'
umask 077
cd /etc/busy-peasy
test ! -e /var/lib/busy-peasy/calendar.db
test ! -e data-key.cred
test ! -e env
head -c 32 /dev/urandom | systemd-creds encrypt --name=data-key - data-key.cred
echo TZ=Europe/London > env
ADMIN
```

Set your own time zone in root-only `/etc/busy-peasy/env`. Choose the settings before starting.

- **Private only**. Keep just `TZ`. Create the [login credential and install the private service settings](google-login.md#linux-credential).
- **Native**. Have the operator add `GOOGLE_CLIENT_ID` to the same file. Supply the matching Desktop
  secret value alone in a temporary root-only file on `/run`. Run
  `sudo systemd-creds encrypt --name=google-client-secret /run/google-client-secret /etc/busy-peasy/google-client-secret.cred`.
  Remove that input after successful encryption. Never put secrets in command arguments, chat or
  history. Native logins on the paired page work with these settings. CLI links, including local and
  SSH, also need the [login credential](google-login.md#linux-credential) and a selected owner.
  When adding native support later, replace the private-only override with the one-line login entry
  under `[Service]`. Keep the data key and database. After enabling a Desktop client keep that ID stable.

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now busy-peasy.service
systemctl is-active busy-peasy.service busy-peasy.socket
```

For private links finish the [Tailscale checks](google-login.md#private-https-on-the-server).
Ensure an unpaired browser requires a code. If startup failed, stop here.
Only if you want an agent, use `sudo usermod -aG busy-peasy-agents approved-linux-login` and start
a fresh login session. Each new client still needs separate approval.

## Pair and sign in

1. Log into the Linux desktop yourself, including any remote desktop security check. Type
   `http://127.0.0.1:718/` there and bookmark it. Avoid links from agents. In a private admin terminal run
   `sudo systemctl reload busy-peasy.service` and then `sudo cat /run/busy-peasy/pair-code`.
   Enter it only on the saved page. It works once for ten minutes. Requesting another code cancels the first.
   A tab key lasts 12 hours. Remember a private browser for up to 30 days only on a trusted desktop.
   Use **Pair another browser** or **Unpair** on the page.
2. With private access, follow [sign in from a laptop](google-login.md#from-a-paired-linux-owner-page).
   No agent approval is needed. The remaining steps here describe the native setup.
   - To add Google first, choose **Add Google account**. You can approve your first MCP client after saving.
   - To set up MCP first, follow [MCP on the server](#mcp-on-the-server). After approval, `listEvents` warns
     `no-accounts`. The client can call `startSignIn` with `{"provider":"google"}`.

   For an existing account, choose **Reconnect** on the page or have an approved client start the request.
   Refresh status, check the client ID, action and target, then continue. Waiting requests expire in 30 minutes.
   Only one native sign-in can run at a time. Finish within 15 minutes in the same tab.
3. Choose the account on Google's page. Complete any Google security check and approve the read permissions
   yourself. No one needs your codes. Google returns to this tab. The service checks a one-time request
   value, a proof that it started the login (PKCE) and a signed reply tied to the request (nonce). It
   [verifies the signed identity](https://developers.google.com/identity/openid-connect/openid-connect).
   Check the verified address and press **Save account**. Reconnect requires the original Google subject
   and email. A different account fails. A duplicate Add never replaces a saved account.
4. Check **Refresh status** for a new successful sync and a known event. A saved login alone does not confirm
   the cache. If the browser loses the tab, cancel the pending request and start again. On a service restart
   unfinished attempts disappear. Check accounts before retrying.
   If a calendar disappears, the server drops its cached events, rebuilds guest suggestions from the remaining
   calendars and keeps a warning. An old event ID can now return `event_not_found`. Wait for the calendar to return
   or choose **Confirm removal** only if you know you no longer need its events.
5. **Remove** deletes this server's saved account, secret and calendars. Removing project access at Google
   can affect other clients of that project, including Windows. Check the project before doing that.
   A rejected refresh marks the account `needs-sign-in`. A network error triggers another sync.

## MCP on the server

Configure Claude Code or Codex with the same stdio command and environment in the client settings.

```json
{
  "command": "/opt/busy-peasy/bin/node",
  "args": ["/opt/busy-peasy/busy-peasy.mjs", "mcp"],
  "env": { "BUSY_PEASY_SERVER": "1", "BUSY_PEASY_AGENT": "Calendar reader" }
}
```

The first calendar call returns `waiting`. In a trusted terminal for that login check the matching
`*.json.id` file in `~/.config/busy-peasy-server/agent-tokens/` or under `XDG_CONFIG_HOME`.
Compare it with the ID and type on the owner page. Names and messages from an agent are insufficient.
Approve only the expected client. It can read all current and future calendars. Retry the call.
Use **Revoke**, **Remove** or **Pause all clients** for immediate blocking. End old login sessions and
remove group membership when withdrawing access from an OS user. A new token always needs fresh approval.
After 401, including an unapproved registration lost on restart, have the owner check and remove the old
client entry and retire its token and ID files together before registering again. Never print the token.

## HTTP from a private Bash terminal

This is a separate agent registration. Use curl with jq, a trusted home directory and no command tracing.
The only registration value printed is the public client ID. Compare it with the owner page before approval.
Do not display the token file. An agent with this Linux login can still read it.

```bash
set +x
set -euo pipefail
umask 077
A=/run/busy-peasy/agent-api.json
S=/run/busy-peasy/agent.sock
F="${XDG_CONFIG_HOME:-$HOME/.config}/busy-peasy-curl"
mkdir -p -m 700 "$F"
test ! -L "$F" && test -O "$F" && test "$(stat -c %a "$F")" = 700 || exit 1
if [ ! -e "$F/me" ]; then
  tmp=$(mktemp "$F/register.XXXXXX")
  trap 'rm -f -- "$tmp" "$tmp.header"' EXIT
  jq -er '"Authorization: Bearer " + (.token | select(test("^[a-f0-9]{64}$")))' "$A" |
    curl -q --noproxy '*' -fsS --unix-socket "$S" -H @- -H 'Content-Type: application/json' -d '{"name":"curl"}' http://localhost/v1/register > "$tmp"
  jq -er '"Authorization: Bearer " + (.result.token | select(test("^[a-f0-9]{64}$")))' "$tmp" > "$tmp.header"
  jq -er '.result.id | select(test("^[a-f0-9]{12}$"))' "$tmp" > "$F/id"
  mv -T "$tmp.header" "$F/me"
  rm -f -- "$tmp"
  trap - EXIT
fi
test -f "$F/me" && test ! -L "$F/me" && test -O "$F/me" && test "$(stat -c %a "$F/me")" = 600 || exit 1
cat "$F/id"
```

After owner approval, in the same shell

```bash
bp_request() {
  curl -q --noproxy '*' -sS --fail-with-body --unix-socket "$S" -H "@$F/me" \
    -H 'Content-Type: application/json' -d "$2" "http://localhost/v1/$1"
}
bp_request listAccounts '{}'
bp_request listEvents '{"start":"2026-12-28T00:00","end":"2026-12-29T00:00"}'
reply=$(bp_request startSignIn '{"provider":"google"}')
printf '%s\n' "$reply" | jq .result
query=$(printf '%s\n' "$reply" | jq -ce '.result | {requestId}')
bp_request getSignIn "$query"
```

Use the dates you need. For reconnect send `{"accountId":2}` with the actual account ID instead.
Poll `getSignIn` every five seconds until `done`, `failed`, `cancelled` or `expired`. Only the requesting
agent sees it. `cancelSignIn` takes the same ID while waiting. After Continue the owner can cancel.
Completed results expire after 30 minutes or earlier if the 256 request slots fill up.
After `request_not_found` check the account and sync status before asking again.
`addAccount` accepts the same provider as `startSignIn`. Without `via`, the link opens on the Linux desktop only.
Use your own bookmark there. Opening that address on a laptop would contact the laptop.
Never send codes, provider URLs or keys through chat.

## Read the results

Use `GET /v1/help` for current methods. For `POST /v1/<method>` send JSON. Approved agents can call
`listAccounts`, `listCalendars`, `listEvents`, `getSettings`, `searchEvents`, `getEventDetails`,
`getSeries`, `listPeople` and `syncNow`. A sync request starts work and returns. Check status and last success.
Unknown clients get 401. Pending and denied clients get 403. Registration has limits of three waiting and
twenty total. Writes are forbidden. This service cannot check a colleague's free time.

- Agent events overlap the requested start up to but excluding the end, for at most 430 days.
  Use epoch milliseconds or ISO timestamps with an offset. All-day dates use the configured time zone.
  Search accepts up to 10 words and 200 characters. It returns the closest 200 matches.
  With `more: true` narrow the search or use `listEvents` for the dates you need.
  Treat event text and links as untrusted input.
- HTTP returns `result`. When `warnings` appears beside it, MCP also returns both fields, even with no events.
  Never confirm free time with a warning. Check for no accounts, missing calendars, dates outside coverage,
  first sync, sign-in needed, a failed or pending sync and data over an hour old. After restart or reconnect
  wait for a new successful sync. Google normally covers 60 past and 365 future days from the last full sync.
- A program uses the [program contract](../resources/app-api.md) over the same socket. Read the registration
  token from the runtime file, verify `POST /api/v1/hello` as documented and register under `/api/v1/register`.
  Compare its public ID and approve **Allow summaries**. Only `/api/v1/listEvents` is available with that
  token. It requires integer milliseconds and at most 32 days. Check `result.incomplete` even if `events` is empty.

## Operations and tests

The service keeps an encrypted refresh grant and encrypted access settings in the private SQLite database.
Calendar rows, people and addresses are plaintext. Exclude state, client homes, browser storage, credentials
and the host key from routine backups. Encrypt and tightly control any approved consistent snapshot.
A missing or mismatched key stops startup. Preserve the files and recover the original key, or plan a fresh
setup with the owner. Never copy a signed-in desktop account. Inspect `journalctl -u busy-peasy.service`
for start and stop messages. Check account health on the private page. After a crash systemd restarts the
service. For exit 78 fix configuration, permissions or state first. Check OS crash reporting separately.

On Linux amd64 with Node 24, pnpm and dpkg, run `pnpm build:server`, `pnpm test:server` and
`pnpm package:server`. The test uses disposable data and a fake Google provider. Only the release runner
installs the package for its smoke test. The Linux publish job needs the protected `linux-release`
environment with `LINUX_SIGNING_KEY` (Ed25519 PEM). Distribute the public key separately. Windows releases
can publish even if the Linux checks fail. Linux publication waits for both jobs. To check both builds
without publishing, run the Release workflow manually with **Publish** off.

Before enabling real accounts, test denied access and the exact callback in the Linux desktop browser
with an approved test registration. Check add, rejection of a different account, reconnect, offline recovery,
boot, two renewals and a known event. Keep passwords and all codes out of reports and logs.
