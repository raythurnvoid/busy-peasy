# Add or reconnect an Outlook calendar on the Linux server

This is for Microsoft 365 calendars, such as the one of your company. First
[install Busy Peasy](linux-server.md#install) once. If you have a version older than 0.5.23, run the install command again.

Run this in a terminal on the server and leave it open until you have signed in. Where the short name `busy-peasy`
works, you can use it.

```text
$ ~/.local/bin/busy-peasy login outlook
Getting the browser (132 MB).
Open this link in the browser on one of your devices in Tailscale:
http://box.example.ts.net:47180/#...
It works once, in one tab, for ten minutes. Ctrl+C here stops the sign-in.
Connected name@company.com. Your calendar is syncing in the background.
```

1. Open the link.
   - **The server is in Tailscale.** Open the link on a computer in the same Tailscale network. The link uses the
     server's MagicDNS name when available, or its Tailscale IP address. Your browser
     can show **Not secure** beside the address, because the link has no `https`. Tailscale itself encrypts the connection.
   - **The server is not in Tailscale.** The link starts with `http://127.0.0.1` and works only on the server. If your
     browser is on another computer, open a second terminal there first and run
     `ssh -N -L 47180:127.0.0.1:47180 user@server`, with your own login. It prints nothing. Leave it open, then open the
     link in the browser on that computer.
2. You see Microsoft's page. It runs in a browser on the server, and your tab shows a picture of it. The address above
   the picture must be one of Microsoft, such as `https://login.microsoftonline.com`.
3. Sign in as you always do, also with the code or the app on your phone. Your password manager does not fill this page.
   Copy the password from it and paste it. If Microsoft asks **Stay signed in?**, choose **Yes**.
4. The page says that you are signed in. Close the tab. The command ends with `Connected`.

`Connected` means the server saved this account. The prompt returns right away. Run `~/.local/bin/busy-peasy status`
to see whether sync is running, when it last finished or if it failed. See [the log](linux-server.md#if-something-does-not-work)
for the reason and the next retry. The server normally reads the calendar every two minutes.
Only agents you [allow full access](linux-server.md#let-an-agent-read) can change events or answer invites.

- **Sign in again.** If `~/.local/bin/busy-peasy status` says that the login has ended, run the command it shows. With the
  address in the command, no other account can sign in. The calendars stay.
- **A passkey, a security key or Windows Hello does not work** on this page, because the browser is on the server. Choose
  another way on Microsoft's page.
- **Your company can refuse the sign-in**, for example if it allows only its own computers. Then Microsoft's page says so,
  and nothing is saved.
- **Personal accounts** such as outlook.com or hotmail.com do not work. A company that signs you in on its own page, for
  example with Okta, does not work either. The page then stays where it is.
- **Remove the account.** Run `~/.local/bin/busy-peasy disconnect outlook name@company.com`. This deletes the calendars
  and the saved session here. To end the session at Microsoft too, choose **Sign out everywhere** on
  [Microsoft's page](https://mysignins.microsoft.com).

## What the server keeps

Your password goes only to Microsoft's page. Busy Peasy does not save it or write it in the log. It saves the
cookies of the Microsoft session, encrypted like a Google login. About twice a day it opens Outlook with them for a few
seconds, without a window, and gets a new access. Busy Peasy reads only the calendar, but this session could open your mail
too. The key is in the same folder, so [keep that folder private](linux-server.md#files-and-time-zone).

The browser is Google's Chrome for servers. The first sign-in downloads it into the data folder of Busy Peasy. It needs
about 300 MB of disk, and about 500 MB of memory while you sign in. It runs only for a sign-in or a new access. If the
server misses a library of the browser, Busy Peasy downloads it into the same folder. This needs no administrator rights,
and for a minute about 350 MB more. It runs [without its sandbox](linux-server.md#files-and-time-zone).

## Let an agent on the server do it

Only you can sign in, but a trusted agent can run the command. It prints the link and ends, and the page stays open for
ten minutes. The agent gives you the link. Afterwards it checks `~/.local/bin/busy-peasy status`.
The first person who opens the link gets the page, so do not post it in a shared chat. Never give an agent
your password or a code.

## If it does not work

The command prints the reason. If it also prints `New link:`, run the command behind it. If an agent started the login,
the page and `~/.local/bin/busy-peasy status` show the reason. To see each step, read
[the log](linux-server.md#if-something-does-not-work).

| You see | What happened |
| --- | --- |
| The browser cannot open the link | The device is not in the same Tailscale network, or its rules or a firewall block port 47180. Without Tailscale, check that the `ssh` command still runs. |
| This link is open in another tab | A link works in one tab. Go back to that tab, or run the command again. |
| You signed in as (another email) | Nothing was saved. Run the command again and choose the account of the command. |
| The browser for the sign-in did not start | Run the command again. If that does not help, the log has the reason. For example, the server cannot download the browser. |
| This sign-in has ended | Ten minutes passed, or the command was stopped. Run it again. |
| `status` says the last sync failed | The account is saved. The server retries automatically. |
