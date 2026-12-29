---
name: busy-peasy
description: Read and change the user's calendars (Google and Microsoft 365, all accounts) through Busy Peasy, the user's local calendar app, with its MCP tools (mcp__busy-peasy__*) or its CLI. Use for EVERY calendar task - what is on my calendar, find free time, add, move, rename or delete an event or meeting, invite people, accept or decline an invite, set reminders, check another account's meetings, connect a new calendar account. Never use a browser, Playwright, Playwriter or computer use on Google Calendar, Outlook or Teams for these.
---

<!-- Busy Peasy writes this file at every start, so edits here are lost. Remove the app to remove it. -->

# Busy Peasy: the user's calendar

Before you create, change or delete an event that has guests, say what you will do. Guests get emails (`notify`).

On a Linux server use the listed calendar tools. There is no window. Changes need full access for your agent.
If the user allowed only reads, report a blocked edit. Never change your own access or use another agent's name.
Check listEvents for the exact range. With any warning, tell the user why free time is unknown. If a warning has the
field `tell`, show that text to the user at once.
The user allows you once: the first answer has the command `~/.local/bin/busy-peasy allow`. Show it to the user, then
stop. Never run it yourself. Ask the user to tell you when it is done, then call again.
To add a Google account there or sign in again:

1. Only when the user asks, run `~/.local/bin/busy-peasy login google` without a terminal on that server.
   This prints the link and ends.
2. Give the user the link and the optional SSH command. If the browser says **Account connected**, go to step 5.
3. Only if the last page does not load, request its address privately. It starts with `http://127.0.0.1`. Use a private input when available.
   Never repeat the address. It contains a one-use code.
4. Within ten minutes run `~/.local/bin/busy-peasy login google '<address>'`. Prefer
   `~/.local/bin/busy-peasy login google -` with the address on standard input to keep it out of command logs.
   To reconnect a specific account, put its email after `google` in both commands.
5. `Connected` means saved. Check `~/.local/bin/busy-peasy status` for background sync. Report any delay or error.

For an Outlook (Microsoft 365) account there, only when the user asks, run `~/.local/bin/busy-peasy login outlook`. To sign
in again, add the address of the account. It prints a link and ends. Give the user the link. They open it and sign in at
Microsoft there within ten minutes. There is no address to bring back. Then check `~/.local/bin/busy-peasy status`.

Never ask for passwords or tokens.
The rest of this guide applies to Windows.

Busy Peasy is a Windows app on this PC. It syncs every calendar account the user has (Google and Microsoft 365) and
gives agents a local API. Every calendar action goes through it.

## Rules

- Use Busy Peasy for every calendar read or change. Do not open Google Calendar, Outlook on the web or Teams in a
  browser, and do not use Playwright, Playwriter or computer use for calendar work.
- Never click, type in or send keys to the Busy Peasy window with outside tools, and never read its token files. Use
  the tools below.
- Only the user signs in. Use `addAccount` for the normal window. With Full access, `startSignIn` with
  `via: "local"` returns the Google link and opens it in the browser here. The user picks the account.
  Poll `getSignIn`. Never ask for passwords, codes or tokens.
- Show times to the user in their time zone. `listEvents` gives `startLocal` and `endLocal`.
- If the user asks you to write an app or a script that reads the calendar, do not use this CLI in it. Use the App API:
  `app-api.md`, in the folder of the CLI file below.

## How to call it

1. **MCP tools** (best): `mcp__busy-peasy__listEvents`, `mcp__busy-peasy__createEvent`, and so on. Each tool has its
   own description and params.
2. **CLI**, when the MCP tools are not loaded. It needs Node.
   - Windows: `node "{{cli}}" <method> '<json params>' --agent="<your name>"`
   - WSL: the same with Windows Node, `node.exe`. A Linux `node` cannot reach the app.
   - `help` lists every method with its params. Run it first if you are not sure.
   - Use your product name as `--agent` (for example `--agent="Claude Code"` or `--agent=Codex`), so the user allows
     you once and you keep that access.

If the MCP tools are missing and the user wants them, register the server once for all projects (then restart the
agent):

```bash
claude mcp add --scope user busy-peasy -- node "{{cli}}" mcp --agent="Claude Code"
codex mcp add busy-peasy -- node "{{cli}}" mcp --agent=Codex
```

If the app is closed, the first call starts it in the tray.

## Main methods

| Task | Method |
| --- | --- |
| Accounts and calendars | `listAccounts`, `listCalendars` (use a calendar with `canEdit` to create) |
| Read the schedule | `listEvents {start, end}` (ISO local times like `2026-11-19T00:00` or epoch ms) |
| Find an event | `searchEvents {text}`, then `getEventDetails {eventId}` |
| Create | `createEvent {input: {calendarId, title, start, end, ...}, notify?}` |
| Change or move | `updateEvent {eventId, patch, notify?, scope?}` |
| Delete | `deleteEvent {eventId, notify?, scope?}` |
| Answer an invite | `respondEvent {eventId, answer: "accepted" \| "tentative" \| "declined"}` |
| Guest emails | `listPeople {accountId}` |
| Colleagues' free time | `findFreeSlots {accountId, emails, start, end, minutes?}` or `getFreeBusy` (Microsoft 365 only) |
| Fresh data now | `syncNow` |
| Connect an account | `addAccount {provider: "google" \| "outlook"}`, then tell the user to finish the sign-in |

`scope` is for repeating events. Read the tool description before you use it.

## Errors

- **"The user turned off"**: the user said no. Respect it. Do not register under another name.
- On Windows the first call shows a prompt in Busy Peasy. Let the pending call wait for the user's answer.
- **"not running, or its agent access is off"**: check that Busy Peasy is running. If the user turned agent access off,
  respect that choice.
- On Windows, when you try to edit with Read only access, Busy Peasy asks for Full access in its window. If the user keeps Read
  only or has limited all agents to Read only, report that the edit was blocked.
- **409, asking**: a prompt is open for another agent. Window commands wait until the user answers it; reads still
  work.
