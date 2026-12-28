# busy-peasy

An Electron application with Svelte and TypeScript

To read Google and Outlook calendars on a Linux server, see [the Linux guide](docs/linux-server.md). You install it for
yourself, without administrator rights, and allow each agent once in a terminal. It supports local MCP and HTTP.
To add a Google calendar, run `busy-peasy login name@gmail.com` on the server and open the link it prints in any browser.
[The guide](docs/google-login.md) shows each step. The server saves the account and renews access directly.
To add an Outlook calendar, run `busy-peasy login outlook` there. [The Outlook guide](docs/outlook-login.md) shows each step.
The Windows app and its CLI are separate.

## Recommended IDE Setup

- [VSCode](https://code.visualstudio.com/) + [ESLint](https://marketplace.visualstudio.com/items?itemName=dbaeumer.vscode-eslint) + [Prettier](https://marketplace.visualstudio.com/items?itemName=esbenp.prettier-vscode) + [Svelte](https://marketplace.visualstudio.com/items?itemName=svelte.svelte-vscode)

## Project Setup

### Install

```bash
$ pnpm install
```

### Development

```bash
$ pnpm dev
```

### Storybook

```bash
$ pnpm storybook
```

Then open http://localhost:6006: the design pages and every component on made-up data. The stories are in
`src/renderer/src/stories`. Add one there for each new component.

### Tests

```bash
$ pnpm test
$ pnpm test:keyboard
```

`pnpm test:keyboard` presses real keys in the whole app, in a hidden window on made-up data. Run it after a change to a menu,
a dialog, a popover or a field.

### Build

```bash
# For windows
$ pnpm build:win

# For macOS
$ pnpm build:mac
```

### Agents and apps

- **Agents** (AI helpers such as Claude Code or Codex) use the MCP server, or the CLI when MCP is not loaded. See below.
- **Apps** (other apps and scripts, normal code with no AI) use the App API: titles and times of events and
  the names of guests, nothing else. You allow each app once, in the same window. The contract, with example code, is in
  [`resources/app-api.md`](resources/app-api.md).

Agents can read and change the calendar and use the Busy Peasy window. Everything stays on this PC. An agent with Full access
can also start adding an account (`addAccount`); you still sign in yourself. On first use, Busy Peasy accepts agent requests
and asks you for permission in its window. It remembers your choice.

- **Read only**: read accounts, calendars, events and settings; see the screen (`getState`, `snapshot`, `screenshot`);
  move around (`navigate`, `openEvent`, `search`).
- **Full access**: also create, change, delete and answer events, and use the window like a person (`click`, `fill`,
  `press`), including Save and Delete.

The app listens on `127.0.0.1` only, on a new port with a new register token at each start. It writes both to
`%APPDATA%\busy-peasy\agent-api.json` (dev runs: `busy-peasy-dev`), with `cli`, the path of the client script. Only
your Windows account can read that file. The register token can only register a new agent and read `help`.

Each agent gets its own token. The first time an agent calls a method, the Busy Peasy window asks you whether to allow
it: **Deny**, **Allow read only** or **Allow full access**. The window comes up without taking the focus and flashes
in the taskbar, so keys you type elsewhere stay there. A mouse click on a button answers once the prompt has been up
for 1 second. Keys answer once the window has had the focus for 1 second, and any other key (Tab too) starts that
second again. The prompt stays open until you pick one: it has no time limit, Esc does nothing, and hiding the window
leaves it open. A CLI or MCP call waits for your answer. Approving lets the waiting call continue. Rejecting blocks it. While
the prompt is open, no agent can use `click`, `fill`, `press` or the commands that change the window, and agents
cannot answer it. When a Read only agent tries to edit through the CLI or MCP, the app asks for Full access in
the same window. Choose **Allow full access** to continue the edit or **Keep read only** to decline.

The tray menu **Agents and apps** lists every agent and app: pick a level for it there, or **Remove** it. The tray
access (Off, Read only, Full access) is the upper limit for all agents. Off also stops apps. Busy Peasy keeps the
list encrypted in `agents.bin` (only a hash of each token); those still waiting at a restart are dropped and ask again.
The client keeps the tokens in `agent-tokens\`, a folder only your Windows account can read, and sends a token only
after Busy Peasy proves it knows the register token. Every write is logged in `agent-log.jsonl` with the agent's name.

The name of an agent or app is a label, not a check of who it is. Any program that runs as you can use an allowed
name or token, read the token files, click the Busy Peasy window, change `agent-access.json`, put back an old
`agents.bin`, or open the database `busy-peasy.db`, which is not encrypted. So asking you stops a new agent or app only if it
does not go around the question. It is not a wall against programs that run as you.

The client script is `resources/busy-peasy.mjs` (in the installed app: `resources\app.asar.unpacked\resources\`). It
needs Node and has no dependencies. Add `--dev` to talk to a `pnpm dev` run. Add `--agent=<name>` (or set
`BUSY_PEASY_AGENT`) to name the agent; the default is `Busy Peasy CLI`. The MCP server uses the name the MCP client
sends (for example `Claude Code`).

```bash
node resources/busy-peasy.mjs help                         # the methods and their params
node resources/busy-peasy.mjs login                        # add a Google calendar in your browser
node resources/busy-peasy.mjs listCalendars
node resources/busy-peasy.mjs listEvents '{"start":"2026-11-09T00:00","end":"2026-11-16T00:00"}'
node resources/busy-peasy.mjs createEvent '{"input":{"calendarId":1,"title":"Focus","start":"2026-11-10T09:00","end":"2026-11-10T10:00"}}'
node resources/busy-peasy.mjs snapshot                     # the controls on screen, with refs
node resources/busy-peasy.mjs click '{"name":"Settings"}'
node resources/busy-peasy.mjs press '{"key":"Escape"}'
node resources/busy-peasy.mjs screenshot                   # prints the path of a JPEG
```

In an open list, `snapshot` marks the option that Enter picks with `active: true`.

MCP (the same methods as tools):

```bash
claude mcp add --scope user busy-peasy -- node "C:/path/to/busy-peasy.mjs" mcp --agent="Claude Code"
codex mcp add busy-peasy -- node "C:/path/to/busy-peasy.mjs" mcp --agent=Codex
```

The MCP server keeps the last tool list (`agent-methods.json`), so the tools stay listed while the app is closed. If the
app is closed, the first call starts the installed app in the tray.

Agent skill: so agents use Busy Peasy for calendar work instead of a browser, the installed app writes a `busy-peasy`
skill at every start (text: `src/main/agent-skill.md`, with the CLI path of this install). It goes to
`~\.claude\skills` for Claude Code and `~\.agents\skills` for Codex and other agents, only when that agent's folder
exists (`.claude`, or `.agents` / `.codex`). A `busy-peasy` skill you wrote yourself (without the "Busy Peasy writes
this file" line) stays as it is. Uninstalling the app removes the skill (`build/installer.nsh`); an update does not. Dev
runs do not write it. WSL agents read their own home, so link the Windows copy there once:

```bash
mkdir -p ~/.agents/skills ~/.claude/skills
ln -s /mnt/c/Users/<you>/.agents/skills/busy-peasy ~/.agents/skills/busy-peasy
ln -s /mnt/c/Users/<you>/.agents/skills/busy-peasy ~/.claude/skills/busy-peasy
```

A script can also act as an agent: `import { call } from './busy-peasy.mjs'`, then
`await call('listEvents', { start, end })`. A new app or script that only reads events should use the App API: the
agent methods can change in any version. Agents can also use plain HTTP: first `POST <url>/v1/register` with
`Authorization: Bearer <token from agent-api.json>` and `{"name":"My script"}`. It returns the agent's own
token. After you allow the agent, `POST <url>/v1/<method>` with `Authorization: Bearer <agent token>` and a JSON object
of params. `GET /v1/help` lists the methods; it works with either token. To ask for Full access on a write, send
`X-Busy-Peasy-Ask: true` on the first request. If the app is waiting for your answer, retry without that header.

While agent access is on, the app also shows its page to Windows UI Automation tools (Chromium does that only for known
screen readers otherwise).

The installed app ignores `--remote-debugging-port`, so no other program can take it over. For Playwright or Playwriter
tests, use a dev run: `pnpm dev --remoteDebuggingPort 9222`, then `playwriter session new --direct <webSocketDebuggerUrl>`
(from `http://127.0.0.1:9222/json/version`).

### Account sign-in

Click **+** (Add account) at the bottom of the sidebar and choose **Google** or **Microsoft 365**.
For your first account, you can also click **Add account** below the small month.
For an existing account, click **Sign in** on its card. Starting a sign-in replaces any unfinished one.
Continue in the Microsoft window or your browser for Google. You can close the Microsoft window or click
**Cancel** beside the Google message. Messages and errors appear above **+** or on the account card.

Removing an account takes its calendars and reminders out of Busy Peasy. It does not delete them at Microsoft
or Google. Only you can confirm removal or saving a password. While either question is open, agents cannot
click, type or send keys to the app.

If Outlook needs you to sign in again, click **Sign in** on its Windows notification. Busy Peasy keeps the most
recent background renewal timeout and its outcome in `%APPDATA%\busy-peasy\outlook-renewal-<account id>.log`.
The log contains a UTC time and a short message.

### Log

`%APPDATA%\busy-peasy\busy-peasy.log` has one line for each login step, token renewal, sync, access change, calendar
change and app update, with the reason of each failure. It names accounts by email. It never holds a token, a code or
the text of an event. All steps of one login have the same `Login` ID.

In a `Renewal` line, `invalid_grant` means that Google ended the sign-in. Google does not say why. For example, the
user removed the app's access, nobody used the sign-in for six months, or the account has more than 100 sign-ins of
this app. See [Google's list](https://developers.google.com/identity/protocols/oauth2#expiration).

`agent-log.jsonl` in the same folder shows what agents did. It has the full request of each write, with title, times,
guests and description. A sign-in is there without its request. It never holds a token.

At 2 MB each of the two files becomes `<name>.old` and replaces the one before it.

```powershell
Get-Content "$env:APPDATA\busy-peasy\busy-peasy.log" -Tail 100
```

### Release

First look up the newest Stable version of Chrome in
[Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/). If it is new, set `VERSION` and `SHA256` (of
the file `chrome-headless-shell-linux64.zip`) in `src/main/server/browser.ts` and run `pnpm test:server` on Linux. The
Outlook login on Linux uses this browser, and it gets security fixes only with a release of Busy Peasy.

Bump `version` in `package.json` and push the reviewed change to main. Run the **Release** workflow on main.
With **Publish** off it only checks and builds. With it on, CI creates a hidden draft. The Linux job still
signs and attaches the program and the install script there. If it fails, the release has no Linux files, and the
[install command for Linux](docs/linux-server.md#install) does not work until the next release that has
them. Wait for the run to finish. On the trusted Windows publisher, open
PowerShell 7 in a clean checkout at the approved commit. Use a new output folder outside the repo. Run
`node scripts/windows/publish.mjs <run-id> <full-commit-sha> <absolute-output-folder>` with GitHub CLI access.
It checks the source, Windows build, archive and installer, signs the manifest, checks the uploaded files
and publishes the draft. The five Linux files must stay unchanged. A Windows-only release requires a
failed Linux job with no Linux files attached.

If an upload stops, keep the draft hidden. Check the run, draft ID, tag, target commit and files with
the release owner. Retry only after the owner confirms the same approved build, no published tag,
no Windows files on the draft and the expected Linux files for that run. Use a new output folder.
Never publish the draft by hand or use electron-builder to publish.

The Windows publisher uses a separate P-256 key protected by Windows DPAPI for that user in
`LocalApplicationData/ElectronUpdateSigning/busy-peasy/windows-v1.dpapi`. Keep that Windows profile
and the key secure. Development and CI do not need it. Never replace a missing key. Stop and recover
the original identity separately. If recovery fails, existing clients need a trusted manual upgrade
to change the public key in `src/main/windows-update.pem`.

Older clients can read the signed `latest.yml`. Their first upgrade still relies on the existing GitHub
and checksum checks. Only the new client enforces the signature. This does not sign the installer for
Windows SmartScreen. Installed apps download updates in the background and install on the next quit, or right
away with **Restart to update** in Settings, the update card, or the tray. The app checks at startup, every 4 hours,
and when you open Settings. It logs update checks in `%APPDATA%\busy-peasy\updater.log`.
