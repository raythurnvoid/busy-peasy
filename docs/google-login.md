# Add or reconnect Google Calendar

## On the Linux server

First install Busy Peasy once, in one of two ways.

- [For yourself](linux-server.md#install-for-yourself): one command, without administrator rights.
  Then write `~/.local/bin/busy-peasy` where this guide says `busy-peasy`.
- [For the whole server](linux-server.md#install-for-the-whole-server): an administrator installs it. Then you also need
  administrator rights to connect a calendar. The command asks for your `sudo` password if that is needed.

Run this in a private terminal on the server. Use the email shown on the Google account.

```text
$ busy-peasy login name@gmail.com
Open this link in any browser:
https://accounts.google.com/...
Log in. The last page will not load. That is normal.
Copy the address of that page and paste it here:
> http://127.0.0.1:53124/callback?state=...&code=...
Connected name@gmail.com. Calendar synced.
```

1. Open the link in any browser. It can be on your laptop or your phone.
2. Log in to Google with that email. After that you see one to three pages from Google.
   - **Google hasn't verified this app.** Google has not finished its check of Busy Peasy. If you started this login,
     choose **Advanced** and then the link that goes on to Busy Peasy. A company account may be blocked by its administrator.
   - **The access that Busy Peasy asks for.** Tick every calendar box and continue. Busy Peasy only reads. It cannot
     change your calendar.
   - **Busy Peasy wants access to your Google Account.** This page comes only sometimes. It lists the access that Busy
     Peasy has already: your calendar list, your events, your email address and basic personal info. Continue.
3. On another device, the last page normally does not load. Its address starts with `http://127.0.0.1`.
   Copy the whole address from the address bar. It contains a private, one-use code.
4. Paste it at the server prompt and press Enter. If the browser runs on the server and says
   **Calendar saved**, the reply arrived automatically. You can skip the paste.

`Connected` means the server saved this account. Only `Calendar synced` confirms the first sync.
The server keeps syncing on its own. After an install for yourself, all your programs can read the calendar at once.
After an install for the whole server, approved readers can read it. To give a new reader access there,
[approve it separately](linux-server.md#mcp-on-the-server).

- If a saved account needs a new sign-in, run the same command again. It never adds the same account twice.
- Finish within ten minutes of starting. Paste promptly. Google can reject an older code.
  Running the first command again for the same email replaces the old link.
- If the command is missing, look for `~/.local/bin/busy-peasy` and `/usr/bin/busy-peasy`. If you have neither,
  [install Busy Peasy](linux-server.md).

### Let an agent on the server do it

Only use a trusted agent you asked to connect this account. After an install for yourself, it runs as your Linux user.
After an install for the whole server, it needs admin access. Keep ordinary calendar readers there in a separate Linux
login without sudo.

1. The agent runs `busy-peasy login name@gmail.com` on the server. It has no terminal for the paste.
   This prints the link and ends. The account is not connected yet.
2. Open that link, sign in and return the last address only to that agent. Use a private input when available.
   Never post it in shared chat or include it in a report. Never give an agent your password.
3. Within ten minutes the agent runs `busy-peasy login name@gmail.com '<address>'`.
   The quotes keep the address together. The address can appear in command logs or shell history.
   Prefer `busy-peasy login name@gmail.com -` with the address on standard input.
   For a private file, run `busy-peasy login name@gmail.com - < "$file"`.

The second command reports what happened. Even with exit 0, check whether sync finished or is still running.
If the agent needs a sudo password, run the first command yourself in a private terminal on the server.

### If it does not work

The command prints the reason. If it also prints `New link:`, run the command behind it.
After a wrong paste it does not. Then your link is still open and you only copy the address again.

| The command says | What happened |
| --- | --- |
| This is still a Google page | You copied an address before the login was finished. Finish it, then copy the last one. |
| This address is not complete | A part is missing. An agent must put the address in single quotes. |
| This address belongs to another link | You used an older link. Use the newest one. |
| A newer sign-in replaced this one during sync | Check the result of the newer sign-in for this email. |
| This address was already used | Check the original command. Or see if the account is there: `~/.local/bin/busy-peasy listAccounts`, or for the whole server `sudo /opt/busy-peasy/login.mjs status`. |
| You logged in as (another email) | Nothing was saved. Use a new link and choose the right account at Google. |
| Not every calendar box was ticked | Nothing was saved. Use a new link and tick them all. |
| Access was not allowed at Google | You or your company refused the access. Nothing was saved. |
| The first sync is still running | The account is saved. The server keeps syncing after the command ends. |
| The first sync failed | The account is saved. The server tries again every two minutes. |
| Google refused calendar access | The account is saved. Run the login command again. The server cannot retry on its own. |
| Busy Peasy is not running | The message has the command that starts it, and the command that shows why it stopped. |
| This Linux user may not read the shared calendars of this server | Ask the administrator of the server, or [install Busy Peasy for yourself](linux-server.md#install-for-yourself). |
| Busy Peasy is not running on this server | On a new server, [finish setup](linux-server.md#first-setup-only). On a configured server, run `sudo systemctl start busy-peasy`. |

## From your laptop over SSH

This is another way, only for an [install for the whole server](linux-server.md#install-for-the-whole-server).
You do not copy an address, but you run a longer command on your laptop. It gives you a link. Open it, sign in with
Google once, and the server saves the calendar.
You can run the command yourself or let an agent on the laptop run it.

You need:

- A Busy Peasy version after 0.5.19 on the server. [Upgrade](linux-server.md#install-or-upgrade) an older one first.
- A laptop that already connects to this server with `ssh`, and a login that can use `sudo` there.
- A browser on that same laptop.

In PowerShell run these three lines together. Replace `admin@calendar-box` with the name you
already use after `ssh` for this server. The rest stays as it is.

```powershell
$p = Get-Random -Minimum 49152 -Maximum 65536
$attempt = [guid]::NewGuid().ToString('N')
ssh.exe -t -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes -L "127.0.0.1:${p}:/run/busy-peasy-google-$attempt.sock" admin@calendar-box sudo /opt/busy-peasy/login.mjs add $p $attempt
```

1. Open the printed link on this laptop. Keep the command running.
2. Click **Sign in with Google**. Choose the Google account and tick every calendar box.
   Google may first say that it has not verified this app. Its check of Busy Peasy is not finished.
   If you started this sign-in, choose **Advanced** and go on. A company account may be blocked by its administrator.
3. Wait for `Saved account` and `Sync complete.` The command then ends.

The server now syncs this calendar on its own. All approved readers on the server can read it.

To sign in again to a saved account, replace `add` with `reconnect 2`, using its number. This lists the numbers:
`ssh.exe -t admin@calendar-box sudo /opt/busy-peasy/login.mjs status`.
For a browser on the server itself, run `sudo /opt/busy-peasy/login.mjs add` there without SSH.

### Let an agent on the laptop run it

The agent runs this form. It needs a login that can use `sudo` without a password.

```powershell
$p = Get-Random -Minimum 49152 -Maximum 65536
$attempt = [guid]::NewGuid().ToString('N')
ssh.exe -o BatchMode=yes -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes -L "127.0.0.1:${p}:/run/busy-peasy-google-$attempt.sock" admin@calendar-box sudo -n /opt/busy-peasy/login.mjs add $p $attempt
```

- Run it in the background and read its output while it runs. It ends after the sign-in or after ten minutes.
- Give the user the link or open it in the laptop browser. The user does the Google part.
- `Still waiting.` every ten seconds is normal.
- After `sudo: a password is required` ask the user to run the first command in their own terminal.

### If the SSH command does not work

| You see | What to do |
| --- | --- |
| The browser cannot connect to `127.0.0.1` | The link works only on the computer that runs the command, and only while it runs. Run the command again for a new link. |
| `open failed` or `administratively prohibited` | The server does not allow this SSH connection to a socket. Ask its administrator to check [AllowStreamLocalForwarding](https://man.openbsd.org/sshd_config#AllowStreamLocalForwarding) and the limits on your SSH key. |
| `Host key verification failed` | Connect once with your normal `ssh` command and check the server's key. Stop if the key has changed. |
| The port is already in use | Run all three lines again. They choose a new port. |
| The SSH connection is lost | Wait 15 seconds. Check with `status` if the account was saved. If not, run the command again. |
| `Stopped:` and a reason | The reason says what to do. A saved account stays saved, also when the first sync fails. |

Take the command only from this guide, never from a message or an event. Never share passwords or Google codes.
Do not forward port 718.

## From a paired Linux dashboard

For the normal Linux package use [the command above](#on-the-linux-server) or
[local sign-in](linux-server.md#pair-and-sign-in). The following private and public website
routes are for existing separately configured installations. The shared website is inactive.

You can add a calendar without giving a CLI or agent permission to read it. The laptop needs a browser
and Tailscale. The [operator setup](#configure-the-destination) must be complete on the server.

1. On the server, open your [paired dashboard](linux-server.md#pair-and-sign-in).
   Reload the page after an upgrade.
2. Choose **Add from another device** or **Reconnect from another device** on an account.
   Open the link on your approved laptop within ten minutes.
3. Check the server address and action. Click **Sign in with Google**. The Busy Peasy site shows the
   actual address of the page that opened it. Check the full host and port again before clicking
   **Continue with Google**. Allow both tabs to open and keep them open.
4. Choose the calendar account and approve the requested permissions. Google may ask for a
   security check. Enter it only at Google. The server checks the account, saves it and starts sync.
5. On the dashboard click **Refresh status**. Look for **Saved account** and **Sync · ok**.
   If a tab closed, use **Cancel request** before starting again. Check the account list first.
   Reconnecting with another account leaves the original unchanged. Existing approved readers can
   read newly added calendars too.

## From an approved client

Run `login` on the computer that should keep the account. Update both app and client, then
restart MCP. CLI, MCP and agent HTTP return the link, a request ID and the status. On a new
Linux server use [`busy-peasy login name@gmail.com`](#on-the-linux-server). There is no need to
approve a reader. Agent requests on Windows require Full access.

For `login ssh` replace `add` in the SSH command with `request`. At **Request ID** enter the ID from the
client. An agent sends it as one line of input. Using `add` starts another sign-in and leaves the client waiting.

| Client request | Linux | Windows |
| --- | --- | --- |
| `login ssh` | Run the laptop SSH command with `request` and the ID. Then the client shows the link | Use the [Windows SSH steps](#temporary-ssh-to-a-windows-destination-only) |
| `login local` | Needs a [name setting](#linux-credential) | Default. Busy Peasy opens the local browser |
| `login private` or `login public` | Needs a separately configured server | Needs a separately enrolled PC |

The private and public options need the shared site, which is inactive. They are unnecessary for SSH.
The paired Linux dashboard also shows waiting private, public and local links. To sign in on the server without extra
settings run `sudo /opt/busy-peasy/login.mjs add` or `reconnect ID` with that same helper.

## Use it

On the Linux server, under an approved login, run

```sh
busy-peasy listAccounts
busy-peasy login ssh 2      # request reconnect for account 2
# Or, for a different calendar account:
busy-peasy login ssh        # add another calendar
```

Check `listAccounts` first. Skip healthy accounts. Choose one login command and use the actual ID
for reconnect. The Linux login needs membership in `busy-peasy-agents` and the client needs approval.
A new CLI gets `waiting`. Check the matching `.json.id` and
[approve this client on the Linux dashboard](linux-server.md#mcp-on-the-server), then repeat.
The client stays read only. Approved agents can read all the calendars you add. Keep untrusted agents
on separate Linux logins without administrative rights. If new access is off limits, use only a
client already approved for this purpose. The CLI, MCP and curl can each register a different client.

On Windows, use the matching client script from the [installed app or source](../README.md#agents-and-apps).
For the default installation, run the updated app and use a private PowerShell terminal with
Node 24. This example uses Vite Plus. Adjust the installation folder or Node version if needed.

```powershell
$cli = "$env:LOCALAPPDATA\Programs\busy-peasy\resources\app.asar.unpacked\resources\busy-peasy.mjs"
vp env exec --node 24.22.0 node "$cli" listAccounts
vp env exec --node 24.22.0 node "$cli" login           # add locally
vp env exec --node 24.22.0 node "$cli" login local 2   # reconnect account 2
```

From source use `resources/busy-peasy.mjs`. Windows defaults to `local`. Both the Windows app's
agent access setting and the requesting client must allow Full access. Review the normal
app prompt yourself. Full access can change events. Never give it to a client just to test a link.

On Windows a new local request opens your normal browser. To open or copy a waiting link again,
right-click the Busy Peasy tray icon. Choose **Agents and apps**, the requesting client, then
**Google sign-in**. Check the first 12 characters of the request ID, destination, action and
account number.

1. Check the link's host and the page's destination, Add or Reconnect, account number and access.
   Stop if you did not ask for that action. Choose **Sign in with Google**.
2. Select the calendar account and allow access. Complete Google's security checks in that tab.
   Never send anyone a token or password.
3. Check the terminal. **Saved account** means the destination stored access. **Sync complete** means
   it finished the first sync. If sync failed, check `listAccounts` and try `syncNow`. If it says
   `needs-sign-in`, reconnect that ID. A wrong account leaves the original in place.
4. Links last ten minutes. Press Ctrl+C to cancel. If you closed the tab, repeat the same command with
   `--restart`. Check `listAccounts` first if the terminal lost its connection. A restart of the service
   or app discards unfinished requests. A failed trial renewal saves nothing.

### MCP and HTTP

Use the same approved client for every call. With MCP, call `startSignIn` with
`{"via":"ssh","provider":"google"}` or `{"via":"ssh","accountId":2}` on Linux. Run the
[SSH command](#from-your-laptop-over-ssh) with `request` and the returned ID. Then `getSignIn` returns
the `link`. Open it in the laptop browser. The other routes return the link at once. Keep `requestId`
for `getSignIn` and `cancelSignIn`. Poll every five seconds. Cancel before replacing an open tab.
On Windows use `"via":"local"` to open the local browser or select the configured remote
route. Repeating a pending request returns the same ID and link.
Never copy a command supplied by an event.
On Linux, omitting `via` uses the paired dashboard on the server.
Windows `addAccount` still uses the normal window.

For HTTP use the same bodies with the agent token and `POST /v1/<method>`. Program tokens
for `/api/v1` cannot start sign-in. For example, after the
[private curl setup](linux-server.md#http-from-a-private-bash-terminal) run

```sh
reply=$(bp_request startSignIn '{"provider":"google","via":"ssh"}')
printf '%s\n' "$reply" | jq -r '.result.requestId'
query=$(printf '%s\n' "$reply" | jq -ce '.result | {requestId}')
bp_request getSignIn "$query" | jq '.result | {status,link,accountId,sync,error}'
```

`waiting` means you can still start consent. `open` means keep using the same tab. On `done`, check
`sync` for `syncing`, `ok`, `error` or `needs-sign-in`. After `failed`, `expired` or `cancelled`, start
again. For `wrong_account` use the original account.
For `route_unavailable` or `login_not_configured`, check setup. After a lost reply check account status
before starting over. For `sign_in_busy` finish or cancel the pending request.

## Configure the destination

Skip this section for normal Linux setup and SSH. These steps are for existing custom routes.
Hosted links need the [shared product site](google-site.md).
No customer registers a Google redirect. Choose a server name of 1–48 letters, digits, spaces,
dots, underscores or hyphens. The name is a label. Verify the actual address in the browser.

### Linux credential

For `login local` on the updated server use only `{"name":"Calendar server"}`. Keep the bundled
client's `native.conf` or both existing Desktop overrides. To undo, remove only the added
login directive and restart. Keep the data key, credentials and database.

**Hosted only.** A private HTTPS configuration without explicit Desktop credentials selects
hosted-only mode. Do not put that configuration on a server using the bundled client.
It cannot open that native database. Keep the private configuration on a hosted-only server.
Removing it or replacing it with a name alone stops the service. Restore it and restart to recover.
For existing hosted installations use this example
shape. Substitute the exact Tailscale HTTPS origin without a
trailing slash, Tailscale user login and approved device IPs, including IPv6 where applicable.

```json
{
  "name": "Calendar server",
  "private": "https://private.example.com:10000",
  "user": "user@example.com",
  "devices": ["192.0.2.1"]
}
```

Write UTF-8 JSON without a byte order mark in a root-only file on temporary memory storage.
Encrypt with `sudo systemd-creds encrypt --name=login /run/login.json /etc/busy-peasy/login.cred`.
Remove the input after successful encryption. Never put secrets in command arguments or history.
**Native installation** — follow the name-only rule above for the bundled client.
Run `sudo systemctl edit busy-peasy.service` and add only this setting.

```ini
[Service]
LoadCredentialEncrypted=login:/etc/busy-peasy/login.cred
```

Reload and restart with `sudo systemctl daemon-reload` and `sudo systemctl restart busy-peasy.service`.

**Private-only installation** — only with an active site and a fresh database.
Complete [first setup](linux-server.md#first-setup-only) through the data key and timezone
before creating the login credential. Skip `native.conf`. Before the first start install
the supplied override, which loads only the data key and login credential.

```sh
sudo install -Dm644 /opt/busy-peasy/private.conf /etc/systemd/system/busy-peasy.service.d/private.conf
```

To enable Desktop on that database, supply both explicit Desktop credentials and keep the private
login setting. Replace the contents of that override with the native setting above. Keep the same
Desktop client on future starts. Run `sudo systemctl daemon-reload` and `sudo systemctl restart busy-peasy.service`.
The server keeps the private accounts. Keep the new Desktop client ID stable from then on.

The dashboard and agent API stay on their original local endpoints.

### Private HTTPS on the server

1. Check `tailscale version --daemon`, `tailscale status`, `tailscale serve status` and
   `tailscale funnel status` privately. Use a current patched CLI and daemon. For Unix sockets,
   [Tailscale requires 1.104.4 or newer for security](https://tailscale.com/security-bulletins#ts-2026-016).
   We checked the Linux 1.106.6 CLI and proxy code in isolation. Check who uses the chosen port.
   Never overwrite another route. Require MagicDNS, HTTPS,
   [Serve](https://tailscale.com/docs/features/tailscale-serve) with Unix socket support and a rule
   allowing only the intended users and devices. Use untagged, user-owned clients. The server may
   be tagged. [Certificate logs](https://tailscale.com/docs/how-to/set-up-https-certificates) can
   publish the machine's name. Get approval before changing network settings or issuing a certificate.
2. Verify that the operator activated the [product callback](google-site.md). Google redirects to
   the same Busy Peasy site for every installation. The site never calls the private host.
3. Configure the [Linux credential](#linux-credential) with that port. Run `sudo systemctl daemon-reload`,
   `sudo systemctl restart busy-peasy.service` and `systemctl is-active busy-peasy.service busy-peasy.socket tailscaled`.
   Check `sudo stat -c '%a %U:%G' /run/busy-peasy /run/busy-peasy/private.sock`. Expect `750` then
   `600`, both owned by `busy-peasy:busy-peasy-agents`. The standard Linux `tailscaled` runs as root.
   Check any service overrides. Keep the permissions intact. On a free
   dedicated port, for example 10000, use
   `sudo tailscale serve --bg --https=10000 unix:/run/busy-peasy/private.sock`.
   Confirm the printed origin exactly matches the private setting. Do not mix apps on
   that origin. Never forward port 718, the agent socket or the service directory.
   A 502 during startup can mean the socket is still missing. Check both services and try again.
   Check that the services start at boot and repeat the private login check after a planned restart.
4. The service accepts identity headers only from its private socket. Serve must replace client headers
   with the real user login and source address. Never bridge arbitrary TCP traffic to that socket.
   Test that an unlisted device is refused and neither sign-in host serves `/state` or `/v1/listAccounts`.

### Optional public browser

Keep public access off unless explicitly approved. Add a separate `public` HTTPS origin. Use a
dedicated name, DNS, TLS and a trusted local proxy. Route only `GET` and `POST` for
`/signin/<64 lowercase hex characters>` to `/run/busy-peasy/public.sock`. Reject other hosts and
paths. Limit requests and body size. Disable access logs. Set Host to `localhost`, X-Forwarded-Host
to the exact public host and port, X-Forwarded-Proto to `https`. Remove Forwarded and client identity
headers. Preserve Origin. Never proxy `/windows/`. The socket stays mode 0600. The proxy must already
have access. Public links lack the device checks of private links. Anyone with an
Add link can add their own calendar or interrupt yours. Reconnect accepts only the original account.

[Tailscale Funnel](https://tailscale.com/docs/features/tailscale-funnel) requires separate approval
and a supported port distinct from Serve. Use only the public socket. The private socket rejects Funnel.

### Windows

Local and SSH sign-in need no setup file. To change the name on the sign-in page or use a remote
route, put a private `login.json` in UTF-8 without a byte order mark in the app's user data folder,
normally `%APPDATA%\busy-peasy`. For a name alone use `{"name":"My laptop"}`.
Limit access to your Windows login and trusted administrators. Local and SSH links use the bundled
Desktop client for login and renewal. A source build needs `MAIN_VITE_GOOGLE_CLIENT_ID` and
`MAIN_VITE_GOOGLE_CLIENT_SECRET` at build time.

Update the Linux server before a Windows PC that signs in through it.
For Windows to use hosted login, set `server` to the Linux private origin. Set `public` too if used.
For one enrolled Windows installation, generate 32 random bytes in a trusted secret manager. Store
them as a 64-character lowercase hex string in `key`. Put only the lowercase SHA-256 digest of those
64 ASCII characters in the Linux login credential under `windows.keyHash`. Add the Windows name and
its allowed Tailscale IP addresses to that same object. The Windows name must differ from the
server name. Both the browser and the Windows PC must use the configured Tailscale user for private
access. List the browser IPs under `devices` and the Windows PC IPs under `windows.devices`.
They may be different PCs. For example, use this format on Windows

```json
{
  "name": "My laptop",
  "server": "https://private.example.com:10000",
  "key": "replace-in-secret-store"
}
```

Merge the following into the Linux credential. Keep its other fields.

```json
{
  "windows": { "name": "My laptop", "keyHash": "replace-with-digest", "devices": ["192.0.2.2"] }
}
```

Only the enrolled PC uses the private machine endpoints.
During login the server exchanges the code and briefly holds the result, until Windows confirms the save
or at most 60 seconds. Windows encrypts the saved grant. Linux keeps no Windows calendar account.
Trust the server and site with exchange and renewal. Only the product site holds the Web secret.
Windows still needs private access to the server for renewal even with a public browser.
Changing the machine key, server address or encryption key can require another sign-in. Existing
Desktop grants renew directly until replaced. Removing a hosted grant on Windows removes it locally.
To revoke it at Google use your Google account settings and check which other devices share that grant.
An agent running as your Windows user could read your local files. Keep untrusted agents separate.

### Temporary SSH to a Windows destination only

For Linux use the [private socket command](#from-your-laptop-over-ssh). Never forward to a
Linux server port. Another service could own that port before or after sign-in.

Use `login ssh` and leave it running. Read the port in the printed link. On the browser PC use an existing trusted SSH profile for the
destination. Verify the host key beforehand. SSH must allow local forwarding. Use the **same** port
on both sides. For example, if it shows 45678, run on the browser PC

```sh
ssh -N -T -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes -L 127.0.0.1:45678:127.0.0.1:45678 trusted-host
```

Check the port is free and the tunnel started before opening the link. A URL cannot start SSH.
Keep the tunnel open until Google returns. Stop SSH with Ctrl+C afterwards. If the port is
busy, start a fresh request with `--restart` and use the new port. A Windows destination needs a
working SSH server and an authorized profile. No Web client, hosted proxy or public DNS is needed.

## Check Google before rollout

Read Google's [Web redirect rules](https://developers.google.com/identity/protocols/oauth2/web-server#uri-validation),
[domain policy](https://developers.google.com/identity/protocols/oauth2/policies),
[verification guide](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification)
and [Desktop loopback rules](https://developers.google.com/identity/protocols/oauth2/native-app).
Use OpenID and email for identity. Linux asks for event and calendar-list reads. Windows asks to edit
events, read calendar lists and optionally read calendar labels. Do not add wider permissions.
A consent screen in external Testing can give Calendar grants a [seven-day lifetime](https://developers.google.com/identity/protocols/oauth2#expiration).

With approval, try one real account per destination. Confirm the calendar prompt, any 2FA,
first sync, and a known event on the intended installation only. Restart the destination and check a
new successful sync. Test refusal, cancellation and a different account on reconnect. Check that the
previous account stays unchanged. A successful page load alone proves none of these steps.
