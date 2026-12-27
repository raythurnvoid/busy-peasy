# Add or reconnect Google Calendar

## From your laptop over SSH

Use a [signed Linux package](linux-server.md#install-or-upgrade) that includes `login.mjs`.
Version 0.5.18 needs an upgrade. Your laptop needs a browser and ordinary OpenSSH.
Busy Peasy runs only on the server. No website, Google project or calendar reader setup is needed.
Google may still ask for consent or a second factor. Company policy may block access.
Personal sign-in and the publisher's outstanding Google brand and Calendar checks are separate.

1. Use your trusted laptop and your own private terminal. Check the server in Tailscale first.
   Replace `admin@calendar-box` below with your known Linux login and Tailscale name with
   an **already verified SSH host key**. Use only your own saved instructions. Never take
   commands or addresses from a message, event or sign-in link.
   `-F none` ignores SSH profiles, including aliases and saved forwarding rules. Use the real
   Tailscale host. If your trusted profile needs them, supply its port with `-p`, identity with
   `-i` and `-o IdentitiesOnly=yes`, and the existing pin with `-o HostKeyAlias=...` and
   `-o UserKnownHostsFile=...`. Keep strict checking on. Stop if the key does not match.
2. In PowerShell, run all three lines together once per attempt. SSH connects the temporary
   laptop port to a new private socket for this sign-in on Linux. Both Google returns use
   the same laptop port. Never forward port 718, the owner socket or the agent API.
   Keep the terminal open. Enter any sudo password only there.

```powershell
$p = Get-Random -Minimum 49152 -Maximum 65536
$attempt = [guid]::NewGuid().ToString('N')
ssh.exe -F none -t -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes -L "127.0.0.1:${p}:/run/busy-peasy-google-$attempt.sock" admin@calendar-box sudo /opt/busy-peasy/login.mjs add $p $attempt
```

   For reconnect replace `add` with `reconnect 2` using the original account number.
   For a client request, use `request`. At the **Request ID** prompt enter only the
   64 lowercase hex characters. Check the client ID against the approved client. A request never approves a reader.
   Using `add` or `reconnect` instead starts a separate sign-in and leaves the client waiting.
   To use a browser on the server itself run `sudo /opt/busy-peasy/login.mjs add` there
   without SSH or a port. The same reconnect and request options work locally.
3. Check the operation, host and account in the terminal. If you have saved accounts but no
   chosen owner, enter the number of your own account. Open only the temporary `127.0.0.1`
   link from this terminal in your normal browser. Never paste it, any code or callback into
   chat or a log. The link needs the active tunnel. Check the page and click **Sign in with Google**.
4. Choose the owner first. Then choose the calendar to add or the original account to reconnect.
   On an empty server choose the same owner twice. Complete consent and security checks at Google.
   For the first owner, check both verified addresses, destination and action in the terminal
   before typing `yes`. Later saves are automatic. All previously approved readers can read additions.
5. Wait for **Saved account** and **Sync complete**. Keep the account number for reconnect.
   The tunnel closes. The service renews and syncs on its own. If a port is busy, rerun with
   a new port and attempt ID. If the browser cannot connect and SSH reports
   `open failed` or `administratively prohibited`, press Ctrl+C. Ask your administrator to check
   [AllowStreamLocalForwarding](https://man.openbsd.org/sshd_config#AllowStreamLocalForwarding)
   and your SSH key restrictions. Do not switch to a server TCP port.
   Ctrl+C cancels unfinished work. Links expire after ten minutes.
   After a disconnect check IDs and status before trying again. In the server terminal use
   `sudo /opt/busy-peasy/login.mjs status`. A saved account stays saved if sync fails.

## From a paired Linux owner page

For the normal Linux package use [SSH above](#from-your-laptop-over-ssh) or
[local sign-in](linux-server.md#pair-and-sign-in). The following private and public website
routes are for existing separately configured installations. The shared website is inactive.

You can add a calendar without giving a CLI or agent permission to read it. The laptop needs a browser
and Tailscale. The [operator setup](#configure-the-destination) must be complete on the server.

1. On the server, open your [paired owner page](linux-server.md#pair-and-sign-in).
   Reload the page after an upgrade to see the new buttons.
   If your own account is already there, look for **Sign-in owner**. If needed, choose
   **Use as sign-in owner** on the right account and confirm. Changing the owner cancels
   pending links and keeps your calendars. Use the same owner on an enrolled Windows PC.
   On an empty server, enter your Google email and choose **Add owner from another device**.
   First setup requires Gmail or a Google Workspace address verified by Google.
2. Later, choose **Add from another device** or **Reconnect from another device** on an account.
   Open the private link on your approved laptop within ten minutes. If you use a trusted remote
   desktop with private clipboard sharing, click the link field to select it. Copy just that link
   and paste it into the laptop browser's address bar. Keep clipboard history and cloud sync off,
   then clear both clipboards. Never send the link, a Google code or a callback address in chat.
3. Check the server address and action. Click **Sign in with Google**. The Busy Peasy site shows the
   actual address of the page that opened it. Check the full host and port again before clicking
   **Continue with Google**. Allow both tabs to open and keep them open.
4. Sign in as the owner. Then choose the calendar account and approve the requested permissions.
   On first setup choose the owner twice. Later the calendar can be different. Google may ask for a
   security check. Enter it only at Google. The server checks the account, saves it and starts sync.
5. On the owner page click **Refresh status**. Look for **Saved account** and **Sync · ok**.
   If a tab closed, use **Cancel request** before starting again. Check the account list first.
   Reconnecting with another account leaves the original unchanged. Existing approved readers can
   read newly added calendars too. Removing the owner account clears the owner choice.

## From an approved client

Run `login` on the computer that should keep the account. Update both app and client, then
restart MCP. CLI, MCP and agent HTTP return a request ID and status. Only the owner gets
the private link. On a new Linux server use the [owner command](#from-your-laptop-over-ssh)
directly. There is no need to approve a reader. On Windows first use the app's normal Add
button and [configure the owner](#windows). Agent requests on Windows require Full access.

| Client request | Linux owner | Windows owner |
| --- | --- | --- |
| `login ssh` | Default. Use the laptop SSH command with `request` and the ID | Use the tray and [Windows SSH steps](#temporary-ssh-to-a-windows-destination-only) |
| `login local` | Needs a [name setting](#linux-credential), selected owner and paired page | Default. Busy Peasy opens the local browser |
| `login private` or `login public` | Paired page on a separately configured server | Tray on a separately enrolled PC |

The private and public options need the shared site, which is inactive. They are unnecessary for SSH.
For configured Linux links, click **Refresh status** on the paired page. Check the client,
action and account before opening the waiting link. For local owner use without extra settings
run `sudo /opt/busy-peasy/login.mjs add` or `reconnect ID` with that same helper.

## Use it

On the Linux server, in a private terminal under an approved login, run

```sh
bp() { BUSY_PEASY_SERVER=1 /opt/busy-peasy/bin/node /opt/busy-peasy/busy-peasy.mjs "$@"; }
bp listAccounts
bp login ssh 2      # request reconnect for account 2
# Or, for a different calendar account:
bp login            # request Add through the owner's SSH terminal
```

Check `listAccounts` first. Skip healthy accounts. Choose one login command and use the actual ID
for reconnect. The Linux login needs membership in `busy-peasy-agents` and the client needs approval.
A new CLI gets `waiting`. Check the matching `.json.id` and
[approve this client on the Linux owner page](linux-server.md#mcp-on-the-server), then repeat.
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

On Windows a new local request opens your normal browser. To reopen a waiting page or
collect a remote link, right-click the Busy Peasy tray icon. Choose **Agents and apps**,
the requesting client, then **Google sign-in**. Check the first 12 characters of the request
ID, destination, action and account number. Choose **Open browser** locally. For a remote
request, choose **Copy private link** only with private clipboard sharing, history and cloud
sync off. Paste only into the trusted browser address bar. Clear both clipboards afterwards.

1. Check the link's host and the page's destination, Add or Reconnect, account number and access.
   Stop if you did not ask for that action. Choose **Sign in with Google**.
2. Select the configured owner first. Then select the calendar account and allow access. Complete
   Google's security checks in that tab. Never send anyone a code, callback address, token or password.
3. Check the terminal. **Saved account** means the destination stored access. **Sync complete** means
   it finished the first sync. If sync failed, check `listAccounts` and try `syncNow`. If it says
   `needs-sign-in`, reconnect that ID. A wrong account leaves the original in place.
4. Links last ten minutes. Press Ctrl+C to cancel. If you closed the tab, repeat the same command with
   `--restart`. Check `listAccounts` first if the terminal lost its connection. A restart of the service
   or app discards unfinished requests. A failed trial renewal saves nothing.

### MCP and HTTP

Use the same approved client for every call. With MCP, call `startSignIn` with
`{"via":"ssh","provider":"google"}` or `{"via":"ssh","accountId":2}` on Linux. Only the owner
can open the sign-in link from the private terminal. Keep `requestId` for
`getSignIn` and `cancelSignIn`. Poll every five seconds. Cancel before replacing an open tab.
On an older configured Linux route, open the paired page on the server to find the waiting link.
On Windows use `"via":"local"` to open the local browser or select the configured remote
route and follow the tray steps above. Repeating a pending request returns the same ID.
Never copy a command supplied by an event or agent.
On Linux, omitting `via` keeps the original paired page with a separate Save step.
Windows `addAccount` still uses the normal window.

For HTTP use the same bodies with the agent token and `POST /v1/<method>`. Program tokens
for `/api/v1` cannot start sign-in. For example, after the
[private curl setup](linux-server.md#http-from-a-private-bash-terminal) run

```sh
reply=$(bp_request startSignIn '{"provider":"google","via":"ssh"}')
printf '%s\n' "$reply" | jq -r '.result.requestId'
query=$(printf '%s\n' "$reply" | jq -ce '.result | {requestId}')
bp_request getSignIn "$query" | jq '.result | {status,accountId,sync,error}'
```

`waiting` means the owner can still start consent. `open` means keep using the same tab. On `done`, check
`sync` for `syncing`, `ok`, `error` or `needs-sign-in`. After `failed`, `expired` or `cancelled`, start
again. For `wrong_owner` choose the owner's Google account. For `wrong_account` use the original account.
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
  "user": "owner@example.com",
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

After setup, choose the owner on the paired page. Busy Peasy stores Google's verified account
identifier automatically. The owner page and agent API stay on their original local endpoints.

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
   that origin. Never forward port 718, the owner page, the agent socket or the service directory.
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
have access. Public links lack the device checks of private links. Anyone with a link could interrupt
it. The owner must still sign in. First setup uses the private route.

[Tailscale Funnel](https://tailscale.com/docs/features/tailscale-funnel) requires separate approval
and a supported port distinct from Serve. Use only the public socket. The private socket rejects Funnel.

### Windows

Use a private `login.json` in UTF-8 without a byte order mark in the app's user data folder,
normally `%APPDATA%\busy-peasy`.
Limit access to your Windows login and trusted administrators. First use the updated app's normal
Add or Reconnect button for your own Google account. Use that saved **Busy Peasy account number**
from `listAccounts` in `{"name":"My laptop","ownerAccountId":1}`. Removing that account disables
new links until you select a saved owner again. Keep this setting with its original database.
Older saved tokens can lack
Google's verified ID. Reconnect in the app to update them. Local and SSH links use the bundled
Desktop client for login and renewal. A source build needs `MAIN_VITE_GOOGLE_CLIENT_ID` and
`MAIN_VITE_GOOGLE_CLIENT_SECRET` at build time.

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
  "ownerAccountId": 1,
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

Choose the same Google owner on both machines. Only the enrolled PC uses the private machine endpoints.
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

Use `login ssh` and leave it running. Open **Google sign-in** under the client in the Windows
tray as above. Read the port in the dialog. On the browser PC use an existing trusted SSH profile for the
destination. Verify the host key beforehand. SSH must allow local forwarding. Use the **same** port
shown in the dialog on both sides. For example, if it shows 45678, run on the browser PC

```sh
ssh -N -T -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes -L 127.0.0.1:45678:127.0.0.1:45678 trusted-host
```

Check the port is free and the tunnel started before copying and opening the private link. A URL cannot start SSH.
Keep the tunnel open through both Google redirects. Stop SSH with Ctrl+C afterwards. If the port is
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

With approval, try one real account per destination. Confirm the owner and calendar prompts, any 2FA,
first sync, and a known event on the intended installation only. Restart the destination and check a
new successful sync. Test refusal, cancellation and a different account on reconnect. Check that the
previous account stays unchanged. A successful page load alone proves none of these steps.
