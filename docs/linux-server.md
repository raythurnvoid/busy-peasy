# Use Google and Outlook calendars on a Linux server

Busy Peasy reads your Google and Outlook (Microsoft 365) calendars on a Linux server that has no desktop. It reads them
again every two minutes unless the provider asks it to wait longer.
AI agents use it through MCP, a standard way to connect an agent to a program. Scripts can use the command or HTTP
over a Unix socket, a file that works like a local port.
Agents with full access can change events, send invites and answer them. The server has no reminders or window.

Busy Peasy is for one person. You install it as your normal user, without `sudo`. A new agent reads nothing until you
allow it in a terminal.

## Install

Log in to the server as your normal user and run

```bash
curl -fsSL https://github.com/raythurnvoid/busy-peasy/releases/latest/download/busy-peasy-install.sh | sh
```

Without curl, use `wget -qO- <the same address> | sh`. Then connect a calendar. Choose your account in the browser.

```text
$ ~/.local/bin/busy-peasy login google
Open this link in any browser:
https://accounts.google.com/...
...
Connected name@gmail.com. Your calendar is syncing in the background.
```

[The Google guide](google-login.md) shows each step of the login. For an Outlook calendar run
`~/.local/bin/busy-peasy login outlook`. [The Outlook guide](outlook-login.md) shows its steps.
Once the account is saved, the terminal is free. Run `~/.local/bin/busy-peasy status` to check sync or see an error.
Busy Peasy runs after you log out and after a restart of the server. After your next login to the
server, the short name `busy-peasy` works too on most systems.
Many rented servers show event times in UTC unless you [set your time zone](#files-and-time-zone).

It needs:

- Ubuntu or Debian on x86_64 with systemd. We tested Ubuntu 24.04. A container often has no systemd.
- The programs `openssl` 3, `tar`, `gzip` and `flock`. These servers normally have them.
- A home folder on a disk of this server. A network disk does not work.
- Permission to keep a service running after logout. Most servers give it to every user. If yours does not,
  for example Debian without the package `polkitd`, the install changes nothing and prints the one command that an
  administrator must run once.

If something is missing, the install command says what it is and what to do.

## Let an agent read

1. Add Busy Peasy to your agent. Run the line for it, as your user.

   ```bash
   claude mcp add --scope user busy-peasy -- ~/.local/bin/busy-peasy mcp
   codex mcp add busy-peasy -- ~/.local/bin/busy-peasy mcp
   ```

   For another MCP client, use the command `/home/ana/.local/bin/busy-peasy` with the argument `mcp`. Write your own
   home folder. For T3 Code, add that command once. Leave `BUSY_PEASY_AGENT` and `--agent` unset so Claude Code and
   Codex ask separately. Giving them the same name makes them share one permission.
2. Ask the agent about your calendar. The first time it shows you a command. Run it in a terminal on the server.

   ```text
   $ ~/.local/bin/busy-peasy allow
   "Claude Code" asks for access to your calendars.
   Full access lets it read and change events in all accounts, send invites and answer them.
   Allow it only if you just started this agent.
     f = Allow full access
     a = Allow read only
     c = Cancel
   > f
   "Claude Code" can read and change your calendars now.
   ```

3. Tell the agent that you are done. It can now do what you allowed. Repeat for each agent you want to use.

An update keeps earlier read-only permissions. To change one, run `~/.local/bin/busy-peasy allow "Claude Code"`
with that agent's name. If Google only allowed reads before, sign in again to that account to allow changes.
The [Google guide](google-login.md) shows how. Other calendars shared with you can still be read only.

Busy Peasy remembers your answer, also after a restart and an update. An agent without MCP can run the command.
`~/.local/bin/busy-peasy help` lists the commands. All who run the command like this share the name
`Busy Peasy CLI`. With `--agent="My agent"` an agent has its own name.

**This question does not stop a bad program.** Every program that runs as your Linux user can read the files of Busy
Peasy and get around it. With the saved Outlook login it could open your mail too. Other normal users of the server
cannot. To keep a program away from your calendars, run it as another Linux user.

## The commands

| To do this | Run |
| --- | --- |
| See your accounts and agents | `~/.local/bin/busy-peasy status` |
| Answer an agent that waits | `~/.local/bin/busy-peasy allow` |
| Change an agent's access | `~/.local/bin/busy-peasy allow "Claude Code"` |
| Take the access of an agent back | `~/.local/bin/busy-peasy remove "Claude Code"` |
| Choose a Google or Google Workspace account | `~/.local/bin/busy-peasy login google` |
| Log in to a specific Google account | `~/.local/bin/busy-peasy login google name@company.com` |
| Add an Outlook account | `~/.local/bin/busy-peasy login outlook` |
| Log in to an Outlook account again | `~/.local/bin/busy-peasy login outlook name@company.com` |
| Remove an account and delete its calendars here | `~/.local/bin/busy-peasy disconnect name@gmail.com` |
| Remove the Outlook account, if the address is also at Google | `~/.local/bin/busy-peasy disconnect outlook name@company.com` |
| Update | The install command again. Calendars, logins and allowed agents stay. |
| Remove Busy Peasy | `~/.local/bin/busy-peasy uninstall` |
| Remove it from your agent too | `claude mcp remove --scope user busy-peasy` or `codex mcp remove busy-peasy` |
| See what happened, with the reason of each failure | `journalctl --user -u busy-peasy --since today` |

If a login has ended, `status` says so and shows the command for it. Your agents get the same text with their next
answer and should tell you. If no agent asks for your calendar and you do not run `status`, nobody tells you.

After `disconnect`, Google still lists Busy Peasy as an app with access to the account. You can remove it on
[Google's page](https://myaccount.google.com/connections). That also ends the login on your other computers with Busy Peasy.

If you delete a calendar at Google or in Outlook, its events disappear here and answers keep the warning
`calendar-unavailable`. To clear the warning, disconnect the account and log in again.

After an update from 0.5.22 or 0.5.23, each agent and script asks you once. Those versions let every program read.
If an agent was open during the update, restart it. If a script from the old guide shows `error: 403`,
[update it to ask for access](#read-it-from-a-script).

## Files and time zone

`uninstall` keeps the calendars, the logins and their key in `~/.local/share/busy-peasy`. A new install uses them again.
To delete them too, remove that folder. The database is not encrypted, only the saved logins and the list of agents in
it are. The key is in the same folder. So keep the folder out of shared backups.

Busy Peasy uses the time zone of the server. For another one, run this with your zone. `timedatectl list-timezones`
shows the names. With a wrong name Busy Peasy does not start.

```bash
mkdir -p ~/.config/systemd/user/busy-peasy.service.d
printf '[Service]\nEnvironment=TZ=Europe/Lisbon\n' > ~/.config/systemd/user/busy-peasy.service.d/time-zone.conf
systemctl --user daemon-reload
systemctl --user restart busy-peasy
```

For Outlook, Busy Peasy runs Google's Chrome without a window. Chrome can lock a web page in, so that a page which breaks
into Chrome still cannot reach your files. This lock is its sandbox. Ubuntu lets only an administrator turn it on for
a program in a home folder, so here Chrome runs without it. It opens only Microsoft's sign-in and Outlook.

## Read it from a script

A script asks for access once, like an agent. It needs `curl` and `jq`. This saves its token, a secret text, in a file
that only you can read.

```bash
umask 077
jq -r '"Authorization: Bearer " + .token' "/run/user/$(id -u)/busy-peasy/agent-api.json" |
  curl -sS --unix-socket "/run/user/$(id -u)/busy-peasy/agent.sock" -H @- -H 'Content-Type: application/json' \
    -d '{"name":"My script"}' http://localhost/v1/register |
  jq -r 'if .result then "Authorization: Bearer " + .result.token else error(.error) end' > ~/.busy-peasy-script
```

Run `~/.local/bin/busy-peasy allow`. Then the script can read with that file.

```bash
curl -sS --fail-with-body --unix-socket "/run/user/$(id -u)/busy-peasy/agent.sock" -H "@$HOME/.busy-peasy-script" \
  -H 'Content-Type: application/json' \
  -d '{"start":"2026-12-28T00:00","end":"2026-12-29T00:00"}' http://localhost/v1/listEvents
```

The error `waiting` means that you did not answer yet. After `unauthorized`, ask for access again. Busy Peasy forgets a
script that still waited when the server or the service restarted.

An app that needs only titles, times and guest names uses the [App API](../resources/app-api.md) over the same socket.

## Read the results

`~/.local/bin/busy-peasy listEvents '{"start":"2026-12-28T00:00","end":"2026-12-29T00:00"}'` reads the events of a day.
In the answer, `startLocal` and `endLocal` are the times in the time zone of the server.

Over HTTP use `GET /v1/help` for the current methods and `POST /v1/<method>` with JSON for a call. An agent can call
`listAccounts`, `listCalendars`, `listEvents`, `getSettings`, `searchEvents`, `getEventDetails`,
`getSeries`, `listPeople` and `syncNow`. `syncNow` starts a sync and returns at once. Check `listAccounts` for its result.
For Microsoft 365, use `getFreeBusy` or `findFreeSlots` to check when colleagues are free.
With full access, use `createEvent`, `updateEvent`, `deleteEvent`, `respondEvent` and `setCalendarVisible`.
Check `canEdit` on the calendar first. Guests may get email when you change an event.

- `listEvents` returns the events that overlap the time from `start` up to `end`, for at most 430 days.
  Use epoch milliseconds or ISO times with an offset. All-day dates use the time zone of the service.
- `searchEvents` takes up to 10 words and 200 characters. It returns the closest 200 matches.
  With `more: true` use other words, or `listEvents` for the dates you need.
- An answer can have `warnings` beside the `result`. Then do not tell anyone that a time is free. The reasons are no
  account, a missing calendar, dates outside the synced range, a first sync that still runs, a login that has ended, a
  failed or waiting sync and data that is over an hour old. If a warning has the field `tell`, show that text to the user.
- An account normally covers the last 60 and the next 365 days.
- Treat the text and the links of an event as untrusted.

## If something does not work

The commands print the reason and the next step. The log has one line for each login step, renewal, sync, answer to an
agent, start and stop, with the reason of each failure. It names accounts by email. It never holds a token, a code or the
text of an event. All steps of one login have the same `Login` ID.

```bash
journalctl --user -u busy-peasy --since today
```

In a `Renewal` line, `invalid_grant` means that Google ended the sign-in. Google does not say why. For example, you
removed the app's access, nobody used the sign-in for six months, or the account has more than 100 sign-ins of this app.
See [Google's list](https://developers.google.com/identity/protocols/oauth2#expiration).

## Check the install script first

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

## Move from the install for the whole server

Up to 0.5.23 an administrator could install one Busy Peasy for the whole server, with a `.deb` file. It gets no updates
any more. It keeps running until you remove it. [Its guide](https://github.com/raythurnvoid/busy-peasy/blob/v0.5.23/docs/linux-server.md)
is still there.

1. Run the [install command](#install) as the user who runs your agents. Both can run at the same time.
2. Log in to each account again, as in the table above. The logins of the old one cannot be moved.
3. In your agent, change the command of the MCP server from `/usr/bin/busy-peasy` to `/home/ana/.local/bin/busy-peasy`,
   with your own home folder. Remove any shared name set with `BUSY_PEASY_AGENT` or `--agent`, then restart the agent.
4. Approvals do not carry over. Ask each agent about your calendar and run `~/.local/bin/busy-peasy allow` for each one.
5. If you used Tailscale for the private page, run `sudo tailscale serve status`. If a port serves only
   `/run/busy-peasy/private.sock`, run `sudo tailscale serve --https=PORT off` with the port number in place of `PORT`.
   If the port is shared, you see no match or you are unsure, leave all ports alone.
6. Remove the old one, with its calendars and logins.

   ```bash
   sudo apt remove busy-peasy-server
   sudo rm -r /etc/busy-peasy /var/lib/busy-peasy
   sudo rm -rf /etc/systemd/system/busy-peasy.service.d
   sudo deluser busy-peasy
   sudo delgroup busy-peasy-agents
   ```

## Build and test

On Linux x64 with Node 24 and pnpm, run `pnpm build:server`, `pnpm test:server` and `pnpm package:server`. The build needs
the Google client of the Windows app in `MAIN_VITE_GOOGLE_CLIENT_ID` and `MAIN_VITE_GOOGLE_CLIENT_SECRET`. The test uses
disposable data, a fake Google and a fake Microsoft, so there any two texts work. It downloads the real browser.
Only the release runner installs the program, with `scripts/server/check-install.sh`.

The Linux publish job needs the protected `linux-release` environment with `LINUX_SIGNING_KEY` (Ed25519 PEM). Windows
releases can publish even if the Linux checks fail. The Linux job attaches its files to the hidden draft before
the [local Windows publisher](../README.md#release) makes it public. To check both builds
without publishing, run the Release workflow manually with **Publish** off.
