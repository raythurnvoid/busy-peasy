# Add or reconnect Google Calendar

## On a Linux server

First [install Busy Peasy](linux-server.md#install) on the server. On the computer with your browser, run
this command with your own SSH login in place of `user@server`.

```sh
ssh -t -L 47181:127.0.0.1:47181 user@server '~/.local/bin/busy-peasy login google'
```

Keep the terminal open. SSH forwards Google's reply to Busy Peasy on the server. You only need SSH and a
browser on this computer. If SSH reports that it cannot listen on the local port, resolve that conflict
before opening the link.

If you are already on the server, run `~/.local/bin/busy-peasy login google` there instead. Either way,
the command prints a link and the port it chose.

```text
Open this link in any browser:
https://accounts.google.com/...
Browser on another computer? If port 47181 is not forwarded, run this there in a second terminal:
ssh -N -L 47181:127.0.0.1:47181 user@server
If the last page does not load, copy its address and paste it here:
>
Connected name@gmail.com. Your calendar is syncing in the background.
```

1. If your SSH command already forwards the printed port, open the link. If another login or program is using
   47181 on the server, Busy Peasy chooses a free port. For example, if it prints 53124, leave the first
   terminal open and run `ssh -N -L 53124:127.0.0.1:53124 user@server` in a second terminal on the browser
   computer **before** opening the link. Use your own login and the port printed for this attempt.
   The same steps work if you started directly on the server. A browser on the server needs no SSH forwarding.
2. Choose a Google or Google Workspace account. After that you see one to three pages from Google.
   - **Google hasn't verified this app.** Google has not finished its check of Busy Peasy. If you started this login,
     choose **Advanced** and then the link that goes on to Busy Peasy. A company account may be blocked by its administrator.
   - **The access that Busy Peasy asks for.** Allow Busy Peasy to see your calendars and change events.
     If you skip calendar labels, Busy Peasy uses the standard colors.
   - **Busy Peasy wants access to your Google Account.** This page comes only sometimes. It lists the access that Busy
     Peasy has already: your calendar list, your events, your email address and basic personal info. Continue.
3. If the browser says **Account connected**, you are done. No paste is needed. Stop any separate
   `ssh -N` command with Ctrl+C.
4. Without forwarding, you can still open the link on another device, including a phone. If the last page
   does not load, copy the whole address starting with `http://127.0.0.1` from the address bar.
   Paste it at the server prompt and press Enter. It contains a private, one-use code.

`Connected` means the server saved this account. The prompt returns right away. Run `~/.local/bin/busy-peasy status`
to see whether sync is running, when it last finished or if it failed. See [the log](linux-server.md#if-something-does-not-work)
for the reason and the next retry.
The server keeps syncing on its own. All agents that you [allowed](linux-server.md#let-an-agent-read) can read the
calendar. Only agents with full access can change events. If you signed in with read-only access before,
you can keep reading. To allow changes, run the same login command again and approve the new access at Google.

- To reconnect, choose the same account again. To require a particular account, run
  `~/.local/bin/busy-peasy login google name@company.com`. Google gets this address as a hint.
- Finish within ten minutes of starting. Paste promptly. Google can reject an older code.
  A new chooser link replaces the previous chooser link. A new link for a specific email replaces the link for that email.

### Let an agent on the server do it

Only use a trusted agent you asked to connect this account.

1. The agent runs `~/.local/bin/busy-peasy login google` on the server. It has no terminal for the paste.
   This prints the link and ends. The account is not connected yet.
2. The agent gives you the link and the optional SSH command. If you use SSH, forward the printed port before
   opening the link. If the browser says **Account connected**, skip the second command and check sync.
   Only if the last page does not load, return its address to that agent. Use a private input when available.
   Never post it in shared chat or include it in a report. Never give an agent your password.
3. Within ten minutes the agent runs `~/.local/bin/busy-peasy login google '<address>'`.
   The quotes keep the address together. The address can appear in command logs or shell history.
   Prefer `~/.local/bin/busy-peasy login google -` with the address on standard input.
   For a private file, run `~/.local/bin/busy-peasy login google - < "$file"`.
   If the first command included an email, include it after `google` in the second command too.

The second command reports what happened. Even with exit 0, check whether sync finished or is still running.

### If it does not work

The command prints the reason. If it also prints `New link:`, run the command behind it.
After a wrong paste it does not. Then your link is still open and you only copy the address again.

| The command says | What happened |
| --- | --- |
| This is still a Google page | You copied an address before the login was finished. Finish it, then copy the last one. |
| This address is not complete | A part is missing. An agent must put the address in single quotes. |
| This address belongs to another link | You used an older link. Use the newest one. |
| This address was already used | Check the original command. Or see if the account is there: `~/.local/bin/busy-peasy status`. |
| You logged in as (another email) | Nothing was saved. Use a new link and choose the right account at Google. |
| Not every calendar box was ticked | Nothing was saved. Use a new link and tick them all. |
| Access was not allowed at Google | You or your company refused the access. Nothing was saved. |
| `status` says the last sync failed | The account is saved. The server retries automatically. |
| `status` says the login has ended | Run the login command it shows. |
| Busy Peasy is not running | The message has the command that starts it, and the command that shows why it stopped. |

## On Windows

In the Busy Peasy window, add an account in Settings. An agent with Full access can also start the sign-in. You finish it
in your browser. The commands below use the client script of the [installed app or source](../README.md#agents-and-apps).
Run the app and use a private PowerShell terminal with Node 24. This example uses Vite Plus. Adjust the installation
folder or Node version if needed.

```powershell
$cli = "$env:LOCALAPPDATA\Programs\busy-peasy\resources\app.asar.unpacked\resources\busy-peasy.mjs"
vp env exec --node 24.22.0 node "$cli" listAccounts
vp env exec --node 24.22.0 node "$cli" login           # add an account in the browser on this PC
vp env exec --node 24.22.0 node "$cli" login local 2   # sign in again to account 2
```

Check `listAccounts` first. Skip healthy accounts. Both the agent access setting of the app and the requesting client
must allow Full access. Review the normal app prompt yourself. Full access can change events. Never give it to a client
just to test a link.

To open or copy a waiting link again, right-click the Busy Peasy tray icon. Choose **Agents and apps**, the requesting
client, then **Google sign-in**. Check the first 12 characters of the request ID, the action and the account number.

1. Check the name of the PC on the page, Add or Reconnect, and the account number. Stop if you did not ask for that
   action. Choose **Sign in with Google**.
2. Select the calendar account and allow access. Complete Google's security checks in that tab.
   Never send anyone a token or password.
3. Check the terminal. **Saved account** means Busy Peasy stored the access. **Sync complete** means
   it finished the first sync. If sync failed, check `listAccounts` and try `syncNow`. If it says
   `needs-sign-in`, reconnect that ID. A wrong account leaves the original in place.
4. Links last ten minutes. Press Ctrl+C to cancel. If you closed the tab, repeat the same command with
   `--restart`. Check `listAccounts` first if the terminal lost its connection. A restart of the app discards unfinished
   requests. A failed trial renewal saves nothing.

An agent can call `startSignIn` with `{"via":"local","provider":"google"}`, or `{"via":"local","accountId":2}` to sign in
again. Keep the `requestId` for `getSignIn` and `cancelSignIn`, and use the same client for every call. Poll every five
seconds. Repeating a waiting request returns the same ID and link. `waiting` means you can still open the link. `open`
means keep using the same tab. On `done`, check `sync` for `syncing`, `ok`, `error` or `needs-sign-in`. After `failed`,
`expired` or `cancelled`, start again. For `sign_in_busy` finish or cancel the waiting request.

The page shows the name of the PC. For another name put `{"name":"My laptop"}` in `login.json`, in UTF-8 without a byte
order mark, in the app's user data folder, normally `%APPDATA%\busy-peasy`. A name has 1 to 48 letters, digits, spaces,
dots, underscores or hyphens. A source build needs `MAIN_VITE_GOOGLE_CLIENT_ID` and `MAIN_VITE_GOOGLE_CLIENT_SECRET` at
build time.

### With a browser on another PC

Use `login ssh` and leave it running. Read the port in the printed link. On the browser PC use an existing trusted SSH
profile for the PC with Busy Peasy. Verify the host key beforehand. SSH must allow local forwarding. Use the **same** port
on both sides. For example, if it shows 45678, run on the browser PC

```sh
ssh -N -T -o StrictHostKeyChecking=yes -o ExitOnForwardFailure=yes -L 127.0.0.1:45678:127.0.0.1:45678 trusted-host
```

Check the port is free and the tunnel started before opening the link. A URL cannot start SSH.
Keep the tunnel open until Google returns. Stop SSH with Ctrl+C afterwards. If the port is
busy, start a fresh request with `--restart` and use the new port. The PC with Busy Peasy needs a
working SSH server and an authorized profile.

## Check Google before a release

Both apps use Google's [Desktop client](https://developers.google.com/identity/protocols/oauth2/native-app). Read its
rules and the [verification guide](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification).
Both apps ask to edit events, read calendar lists and optionally read
calendar labels. Do not add wider permissions.
A consent screen in external Testing can give Calendar grants a [seven-day lifetime](https://developers.google.com/identity/protocols/oauth2#expiration).
