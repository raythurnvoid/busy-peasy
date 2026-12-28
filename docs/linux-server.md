# Read Google and Outlook calendars on a Linux server

Busy Peasy reads Google and Outlook (Microsoft 365) calendars on a Linux server that has no desktop. It reads them
again every two minutes.
AI agents use it through MCP, a standard way to connect an agent to a program. Scripts can use the command or HTTP
over a Unix socket, a file that works like a local port.
It is read only. It cannot change events, and it has no reminders or window.

There are two ways to install it.

| | [For yourself](#install-for-yourself) | [For the whole server](#install-for-the-whole-server) |
| --- | --- | --- |
| Who installs it | You, as a normal user | An administrator with `sudo` |
| Who can read the calendars | Every program that runs as your Linux user | Linux users in one group, after an approval for each program |
| Who can connect a calendar | You | An administrator |

Both can run on one server. They do not share calendars.

## Install for yourself

You need no `sudo`, no group and no approval. Log in to the server as your normal user and run

```bash
curl -fsSL https://github.com/raythurnvoid/busy-peasy/releases/latest/download/busy-peasy-install.sh | sh
```

Without curl, use `wget -qO- <the same address> | sh`. Then connect a calendar and read it. Use your own email address
and dates.

```text
$ ~/.local/bin/busy-peasy login name@gmail.com
Open this link in any browser:
https://accounts.google.com/...
...
Connected name@gmail.com. Calendar synced.
$ ~/.local/bin/busy-peasy listEvents '{"start":"2026-12-28T00:00","end":"2026-12-29T00:00"}'
```

In the answer, `startLocal` and `endLocal` are the times in the time zone of the server.
[The login guide](google-login.md) shows each step of the login. For an Outlook calendar run
`~/.local/bin/busy-peasy login outlook`. [The Outlook guide](outlook-login.md) shows its steps.
Busy Peasy runs after you log out and after a restart of the server. After your next login to the
server, the short name `busy-peasy` works too on most systems.
If the server also has the install for the whole server, the command of that one is `/usr/bin/busy-peasy`.

**Every program that runs as your Linux user can read these calendars**, also every AI agent. Busy Peasy does not ask you
first. Other normal users of the server cannot read them. An administrator can. To keep a program away from your
calendars, run it as another Linux user.

### What it needs

- Ubuntu or Debian on x86_64 (amd64) with systemd. We tested Ubuntu 24.04. A container often has no systemd.
- The programs `dpkg-deb`, `openssl` 3 and `flock`. These servers normally have them.
- A home folder on a disk of this server. A network disk does not work.
- Permission to keep a service running after logout. Most servers give it to every user. If yours does not,
  for example Debian without the package `polkitd`, the install changes nothing and prints the one command that an
  administrator must run once.

If something is missing, the install command says what it is and what to do.

### Let an agent use it

Run the line for your agent, as your user.

```bash
claude mcp add --scope user busy-peasy -- ~/.local/bin/busy-peasy mcp
codex mcp add busy-peasy -- ~/.local/bin/busy-peasy mcp
```

For another MCP client, use the command `/home/ana/.local/bin/busy-peasy` with the argument `mcp`. Write your own home
folder.

An agent without MCP can run the command. `~/.local/bin/busy-peasy help` lists what it can read.
A script can use HTTP. Each call needs a token, a secret text that Busy Peasy makes at each start. It is in
`agent-api.json`, which only your user can read. The example needs `curl` and `jq`.

```bash
cd "/run/user/$(id -u)/busy-peasy"
jq -r '"Authorization: Bearer " + .token' agent-api.json |
  curl -fsS --unix-socket agent.sock -H @- -H 'Content-Type: application/json' \
    -d '{"start":"2026-12-28T00:00","end":"2026-12-29T00:00"}' http://localhost/v1/listEvents
```

Read the token again before each call. [Read the results](#read-the-results) explains
the answers. If an answer has `warnings`, do not tell anyone that a time is free.

### Update, disconnect, remove

| To do this | Run |
| --- | --- |
| Update | The install command again. Calendars and logins stay. |
| Log in to a Google account again | `~/.local/bin/busy-peasy login name@gmail.com` |
| Log in to an Outlook account again | `~/.local/bin/busy-peasy login outlook name@company.com` |
| Disconnect an account and delete its calendars here | `~/.local/bin/busy-peasy disconnect name@gmail.com` |
| Remove Busy Peasy | `~/.local/bin/busy-peasy uninstall` |
| Remove it from your agent too | `claude mcp remove --scope user busy-peasy` or `codex mcp remove busy-peasy` |
| See what happened, with the reason of each failure | `journalctl --user -u busy-peasy --since today` |

After `disconnect`, Google still lists Busy Peasy as an app with access to the account. You can remove it on
[Google's page](https://myaccount.google.com/connections). That also ends the login on your other computers with Busy Peasy.

If you delete a calendar at Google or in Outlook, its events disappear here and answers keep the warning
`calendar-unavailable`. To clear the warning, disconnect the account and log in again.

`uninstall` keeps the calendars, the logins and their key in `~/.local/share/busy-peasy`. A new install uses them again.
To delete them too, remove that folder. The database is not encrypted, only the saved logins in it are. The key is in the
same folder. So keep the folder out of shared backups.

Busy Peasy uses the time zone of the server. For another one, run this with your zone. `timedatectl list-timezones`
shows the names. With a wrong name Busy Peasy does not start.

```bash
mkdir -p ~/.config/systemd/user/busy-peasy.service.d
printf '[Service]\nEnvironment=TZ=Europe/Lisbon\n' > ~/.config/systemd/user/busy-peasy.service.d/time-zone.conf
systemctl --user daemon-reload
systemctl --user restart busy-peasy
```

### Check the install script first

The script checks the signature of the program it downloads. To check the script itself too, you need the
public key of the publisher. Ask the publisher for it in a call or a message. Do not take it from this website: someone
who changed the script could change the website too. Save the key as `busy-peasy-release.pub` and run

```bash
from=https://github.com/raythurnvoid/busy-peasy/releases/latest/download
curl -fsSLO "$from/busy-peasy-install.sh"
curl -fsSLO "$from/busy-peasy-install.sh.sig"
openssl pkeyutl -verify -pubin -inkey busy-peasy-release.pub -rawin -in busy-peasy-install.sh -sigfile busy-peasy-install.sh.sig &&
  sh busy-peasy-install.sh
```

## Install for the whole server

An administrator installs one service for the server. Linux users in the group `busy-peasy-agents` can read the
calendars after an approval for each program. The rest of this page is about this way, except
[Read the results](#read-the-results), which is for both.

To [sign in to Google](google-login.md), run `busy-peasy login name@gmail.com` on the server and open the link it prints
in any browser. To sign in to Outlook, run `busy-peasy login outlook`.
[The Outlook guide](outlook-login.md) shows its steps. You need no agent or server desktop for this.
Approving a new reader still uses the paired browser on the server. You can close it after setup. The service keeps running.
If you also installed Busy Peasy for yourself, write `/usr/bin/busy-peasy` for this one.

**Before deployment** check the host, separate Linux logins and Google client. Local tests use fake
Google data. Only a real sign-in can confirm company policy, consent and renewal.

## Prepare the host

1. Use an amd64 Debian-family host with systemd 250 or later. Only the optional SSH method needs
   OpenSSH with local forwarding to Unix sockets. Keep `/run` root-owned and
   writable only by root. The default service directory under it must share its file system.
   Check `uname -m`, `systemctl --version`, `systemd-creds has-tpm2` and `ss -ltn 'sport = :718'`.
   Port 718 must be free. `cat /proc/sys/net/ipv4/ip_unprivileged_port_start` must give a number
   above 718. The system socket reserves `127.0.0.1:718` for the dashboard. Never forward it.
   The dashboard uses this PC's loopback address. It needs no domain, proxy or web registration.
   Use an admin login with sudo. Install curl, jq and openssl if missing. The package includes Node.
2. Use a trusted admin login to connect an account. An agent doing this for you needs root or
   passwordless sudo. Give ordinary calendar readers separate, unprivileged logins.
   Check each reader with `id` and `sudo -n -l`. Any process
   under an approved login can copy its token and read calendars. An agent that controls your desktop,
   browser, admin terminal or service can approve itself. Stop if a reader shares your login, can control containers,
   bind privileged ports or run admin commands. Keep browser debugging off. Use a separate admin desktop
   with no shared session, profile or clipboard with the agents. Read only still permits disclosure of meetings.
3. Signed releases with `/opt/busy-peasy/login.mjs` include the publisher's Google
   [Desktop client](https://developers.google.com/identity/protocols/oauth2/native-app).
   No Google project, developer settings or shared login site are needed. Keep existing credentials,
   client ID, service settings and key on upgrade. The database depends on them.
4. Ask for `openid email` and only the two Google [Calendar read scopes](https://developers.google.com/workspace/calendar/api/auth)
   `https://www.googleapis.com/auth/calendar.events.readonly` and
   `https://www.googleapis.com/auth/calendar.calendarlist.readonly`. Check publishing and verification.
   An external app in Testing can lose its [refresh grant after seven days](https://developers.google.com/identity/protocols/oauth2#expiration).
   There is no promised renewal interval. Revocation or policy can require another login.

## Install or upgrade

Get the Ed25519 public key from the publisher through a separate trusted channel.
On a new machine, install that verified key as `/etc/busy-peasy-release.pub`. Keep it on upgrade.
Get the `.deb`, `.deb.sha256` and `.deb.sig` from the same
[release](https://github.com/raythurnvoid/busy-peasy/releases). Choose 0.5.20 or later for login by email.
In their directory, replace the example version. An unsigned CI artifact is for testing.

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
On an upgrade, check the installed version with `dpkg-query -W busy-peasy-server`.
Run `sudo /opt/busy-peasy/login.mjs status` to check sync. If you have a paired browser, reload the
dashboard and check its version. Test a read if you have an approved reader.
Include Node security updates in releases.
Only roll back to a signed version known to support the current database. Version 0.5.22 and older do not start with
an Outlook account in it. Remove the Outlook accounts on the private page first. Removal stops and disables the service
and leaves credentials and state in place. Never restore an older approval list over current revocations.

## First setup only

Use a private admin terminal. Never replace keys on a configured server.
Keep the system host key on persistent storage. Without a TPM, the default setup can
fail if `/var/lib/systemd` is a temporary memory file system.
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
test ! -e google-client-secret.cred
test ! -e login.cred
test ! -e /etc/systemd/system/busy-peasy.service.d
zone=$(timedatectl show -p Timezone --value)
test -n "$zone" && test -f "/usr/share/zoneinfo/$zone" || exit 1
head -c 32 /dev/urandom | systemd-creds encrypt --name=data-key - data-key.cred
printf 'TZ=%s\n' "$zone" > env
install -Dm644 /opt/busy-peasy/native.conf /etc/systemd/system/busy-peasy.service.d/native.conf
ADMIN
```

This uses the server time zone. If you want another, set e.g. `TZ=Europe/London` in
`/etc/busy-peasy/env` before starting. Keep that file readable only by root.

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now busy-peasy.service
systemctl is-active busy-peasy.service busy-peasy.socket
```

If startup failed, stop here. Otherwise add a calendar with `busy-peasy login name@gmail.com` or
`busy-peasy login outlook`. The guides for [Google](google-login.md) and [Outlook](outlook-login.md) explain each step.
For a server with no readers, that completes setup.
Only if you want a reader, use `sudo usermod -aG busy-peasy-agents approved-linux-login` and start
a fresh login session. Each new client still needs separate approval.

## Pair and sign in

These steps are optional for Google sign-in. Use them to approve agents or manage the server.

1. Log into the Linux desktop yourself, including any remote desktop security check. Type
   `http://127.0.0.1:718/` there and bookmark it. Avoid links from agents. In a private admin terminal run
   `sudo systemctl reload busy-peasy.service` and then `sudo cat /run/busy-peasy/pair-code`.
   Enter it only on the saved page. It works once for ten minutes. Requesting another code cancels the first.
   A tab key lasts 12 hours. Remember a private browser for up to 30 days only on a trusted desktop.
   Use **Pair another browser** or **Unpair** on the page.
2. To sign in on the server desktop instead, use the local controls.
   - To add Google first, choose **Add Google account**. You can approve your first MCP client after saving.
   - To set up MCP first, follow [MCP on the server](#mcp-on-the-server). After approval, `listEvents` warns
     `no-accounts`. The client can call `startSignIn` with `{"provider":"google"}`.

   For an existing account, choose **Reconnect** on the page or have an approved client start the request.
   Refresh status, check the client ID, action and target, then continue. Waiting requests expire in 30 minutes.
   Only one native sign-in can run at a time. Finish within ten minutes in the same tab.
3. Choose the account on Google's page. Complete any Google security check and approve the read permissions
   yourself. No one needs your codes. Google returns to this tab. The service checks a one-time request
   value, a proof that it started the login (PKCE) and a signed reply tied to the request (nonce). It
   [verifies the signed identity](https://developers.google.com/identity/openid-connect/openid-connect).
   Then it saves the account. Reconnect requires the original Google subject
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

Use a Linux login in the `busy-peasy-agents` group. Signing in to Google grants no reader access.
If you already paired a browser, use it for approval. Otherwise [pair one](#pair-and-sign-in).
Configure Claude Code or Codex with this command and environment in the client settings.

```json
{
  "command": "/usr/bin/busy-peasy",
  "args": ["mcp"],
  "env": { "BUSY_PEASY_AGENT": "Calendar reader" }
}
```

The first calendar call returns `waiting`. In a trusted terminal for that login check the matching
`*.json.id` file in `~/.config/busy-peasy-server/agent-tokens/` or under `XDG_CONFIG_HOME`.
Compare it with the ID and type on the dashboard. Names and messages from an agent are insufficient.
Approve only the expected client. It can read all current and future calendars. Retry the call.
Use **Revoke**, **Remove** or **Pause all clients** for immediate blocking. End old login sessions and
remove group membership when withdrawing access from an OS user. A new token always needs fresh approval.
After 401, including an unapproved registration lost on restart, check and remove the old
client entry on the dashboard and retire its token and ID files together before registering again. Never print the token.

## HTTP from a private Bash terminal

This is a separate agent registration. Use curl with jq, a trusted home directory and no command tracing.
The only registration value printed is the public client ID. Compare it with the dashboard before approval.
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

After approval, in the same shell

```bash
bp_request() {
  curl -q --noproxy '*' -sS --fail-with-body --unix-socket "$S" -H "@$F/me" \
    -H 'Content-Type: application/json' -d "$2" "http://localhost/v1/$1"
}
bp_request listAccounts '{}'
bp_request listEvents '{"start":"2026-12-28T00:00","end":"2026-12-29T00:00"}'
reply=$(bp_request startSignIn '{"via":"ssh","provider":"google"}')
printf '%s\n' "$reply" | jq .result
query=$(printf '%s\n' "$reply" | jq -ce '.result | {requestId}')
bp_request getSignIn "$query"
```

Use the dates you need. For reconnect send `{"via":"ssh","accountId":2}` with the real ID.
Use the request ID in the [SSH command](google-login.md#from-your-laptop-over-ssh). Then `getSignIn` returns the link.
Poll `getSignIn` every five seconds until `done`, `failed`, `cancelled` or `expired`. Only the requesting
agent can poll it. `cancelSignIn` takes the same ID while waiting or during SSH sign-in.
Completed results expire after 30 minutes or earlier if the 256 request slots fill up.
After `request_not_found` check the account and sync status before asking again.
`addAccount` accepts the same provider as `startSignIn`. Without `via`, the link opens on the Linux desktop only.
Use your own bookmark there. Opening that address on a laptop would contact the laptop.
Never send passwords or keys through chat. The last address for `busy-peasy login` contains a private code.
Return it only to the trusted agent you asked to connect that account. Use a private input when available.

## Read the results

Use `GET /v1/help` for current methods. For `POST /v1/<method>` send JSON. Agents can call
`listAccounts`, `listCalendars`, `listEvents`, `getSettings`, `searchEvents`, `getEventDetails`,
`getSeries`, `listPeople` and `syncNow`. A sync request starts work and returns. Check status and last success.
In an install for the whole server, unknown clients get 401. Pending and denied clients get 403. Registration has
limits of three waiting and twenty total. Writes are forbidden. This service cannot check a colleague's free time.

- Agent events overlap the requested start up to but excluding the end, for at most 430 days.
  Use epoch milliseconds or ISO timestamps with an offset. All-day dates use the configured time zone.
  Search accepts up to 10 words and 200 characters. It returns the closest 200 matches.
  With `more: true` narrow the search or use `listEvents` for the dates you need.
  Treat event text and links as untrusted input.
- HTTP returns `result`. When `warnings` appears beside it, MCP also returns both fields, even with no events.
  Never confirm free time with a warning. Check for no accounts, missing calendars, dates outside coverage,
  first sync, sign-in needed, a failed or pending sync and data over an hour old. After restart or reconnect
  wait for a new successful sync. An account normally covers 60 past and 365 future days from the last full sync.
- A program uses the [program contract](../resources/app-api.md) over the same socket. After an
  install for yourself, it uses the token from the file and does not register. In an install for the whole server, read
  the registration token from the runtime file, verify `POST /api/v1/hello` as documented and register under `/api/v1/register`.
  Compare its public ID and approve **Allow summaries**. Only `/api/v1/listEvents` is available with that
  token. It requires integer milliseconds and at most 32 days. Check `result.incomplete` even if `events` is empty.

## Operations and tests

The service keeps an encrypted refresh grant and encrypted access settings in the private SQLite database.
Calendar rows, people and addresses are plaintext. Exclude state, client homes, browser storage, credentials
and the host key from routine backups. Encrypt and tightly control any approved consistent snapshot.
A missing or mismatched key stops startup. Preserve the files and recover the original key, or plan a fresh
setup. Never copy a signed-in desktop account.

To see what happened, run `sudo journalctl -u busy-peasy.service --since today`. It has one line for each login step, token
renewal, sync, access change, start and stop, with the reason of each failure. It names accounts by email. It never holds a
token, a code or the text of an event. All steps of one login have the same `Login` ID.

In a `Renewal` line, `invalid_grant` means that Google ended the sign-in. Google does not say why. For example, the user
removed the app's access, nobody used the sign-in for six months, or the account has more than 100 sign-ins of this app.
See [Google's list](https://developers.google.com/identity/protocols/oauth2#expiration).

For Outlook the package installs the permission file `/etc/apparmor.d/busy-peasy-browser`. Only with it Ubuntu lets the
browser lock each web page in, so that a page cannot reach other files (its sandbox). An install for yourself cannot add
this file, so there the browser runs without its sandbox.

Check account health on the private page. After a crash systemd restarts the
service. For exit 78 fix configuration, permissions or state first. Check OS crash reporting separately.

On Linux amd64 with Node 24, pnpm and dpkg, run `pnpm build:server`, `pnpm test:server` and
`pnpm package:server`. The test uses disposable data, a fake Google and a fake Microsoft. It downloads the real
browser. Only the release runner installs the package for its smoke test. The Linux publish job needs
the protected `linux-release` environment with `LINUX_SIGNING_KEY` (Ed25519 PEM). Distribute the public key separately. Windows releases
can publish even if the Linux checks fail. The Linux job attaches its files to the hidden draft before
the [local Windows publisher](../README.md#release) makes it public. To check both builds
without publishing, run the Release workflow manually with **Publish** off.

The Linux release build requires the same `MAIN_VITE_GOOGLE_CLIENT_ID` and
`MAIN_VITE_GOOGLE_CLIENT_SECRET` public Desktop inputs as Windows. Keep Web credentials
and signing keys out of the package. Test denied access and the exact callback over SSH in the
laptop browser. Check add, rejection of a different account, reconnect, offline recovery,
boot, two renewals and a known event. Keep passwords and all codes out of reports and logs.
