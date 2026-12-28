#!/bin/bash
# Installs Busy Peasy for one Linux user without administrator rights and reads a calendar of a fake Google.
# Only for a fresh GitHub-hosted Ubuntu VM. Never run on an installed server.
set -euo pipefail
test "$GITHUB_ACTIONS" = true
test "$RUNNER_ENVIRONMENT" = github-hosted
# The state of the user's session explains most failures. All data is fake.
state() {
  local uid
  uid=$(id -u bp-own) || return 0
  sudo systemctl status --no-pager -l "user@$uid.service" || true
  sudo ps -u bp-own -o pid,ppid,etimes,stat,wchan:24,args || true
  sudo systemctl --user -M bp-own@ list-jobs --no-pager || true
  sudo journalctl -b --no-pager -o short-precise -n 300 "_UID=$uid" + "UNIT=user@$uid.service" + "UNIT=user-runtime-dir@$uid.service" || true
}
trap 'echo "FAILED at line $LINENO"' ERR
trap 'test $? = 0 || { echo "Called from line ${BASH_LINENO[*]}"; state; }' EXIT
version=$(cat dist/server/version)
new=dist/busy-peasy-$version-linux-x64.tar.gz
# The same program as an older release.
cp -r dist/server "$RUNNER_TEMP/previous"
echo 0.0.0 >"$RUNNER_TEMP/previous/version"
pnpm package:server "$RUNNER_TEMP/previous" "$RUNNER_TEMP"

# Two releases, signed with a key of this test. Only the key and the address in the scripts change.
web=$(mktemp -d)
chmod 755 "$web"
openssl genpkey -algorithm ed25519 -out "$RUNNER_TEMP/own.key"
key=$(openssl pkey -in "$RUNNER_TEMP/own.key" -pubout | sed -n 2p)
release() {
  mkdir "$web/v$1"
  cp "$2" "$web/v$1/"
  (
    cd "$web/v$1"
    file=$(basename "$2")
    sha256sum "$file" >"$file.sha256"
    openssl pkeyutl -sign -rawin -inkey "$RUNNER_TEMP/own.key" -in "$file.sha256" -out "$file.sig"
  )
  sed -e "s|^url=.*|url=file://$web/v\$version|" -e "s|^MCow.*|$key|" "$3" >"$web/install-$1.sh"
  test "$(diff "$3" "$web/install-$1.sh" | grep -c '^>')" = 2
}
release 0.0.0 "$RUNNER_TEMP/busy-peasy-0.0.0-linux-x64.tar.gz" "$RUNNER_TEMP/busy-peasy-install.sh"
release "$version" "$new" dist/busy-peasy-install.sh
cp scripts/server/fake-{google,outlook}.mjs "$web/"
echo 'await new Promise((done) => setTimeout(done, 700))' >"$web/slow-start.mjs"
chmod -R a+rX "$web"

# Each call is a new login session of that user.
as() {
  # GitHub sets XDG_CONFIG_HOME to /home/runner/.config for every user in /etc/environment.
  sudo systemd-run --quiet --wait --pipe --collect -p PAMName=login -p User="$1" -- env -u XDG_CONFIG_HOME bash -lc "$2"
}
own() { as bp-own "$1"; }
refused() {
  local text=$1
  shift
  if "$@" >"$RUNNER_TEMP/refused" 2>&1; then echo "Not refused at line ${BASH_LINENO[0]}"; return 1; fi
  grep -qF "$text" "$RUNNER_TEMP/refused" || { cat "$RUNNER_TEMP/refused"; return 1; }
}
pid() { pgrep -u "$1" -f 'busy-peasy/program/server.mjs' || true; }
installed='~/.local/bin/busy-peasy'
data='~/.local/share/busy-peasy'

sudo useradd -m -s /bin/bash bp-own
sudo useradd -m -s /bin/bash bp-other
# Only the folder of the install may protect the files, not the home folder.
sudo chmod 755 /home/bp-own
# A server can have access rules for new files (a default ACL). They win over umask. These let bp-other in.
getfacl -cp /home
sudo setfacl -R -d -m u::rwx,g::rx,o::rx,u:bp-other:rwx /home/bp-own
own 'id; ! sudo -n -l; mkdir -p ~/.local/share'
# Files of the user with our names stay as they are.
unit='~/.config/systemd/user/busy-peasy.service'
own "mkdir -p ~/.config/systemd/user; echo mine >$unit"
refused 'busy-peasy.service is there already' own "sh $web/install-0.0.0.sh"
own "grep -qx mine $unit && rm $unit; mkdir $data; echo mine >$data/program.txt"
refused '/share/busy-peasy is there already' own "sh $web/install-0.0.0.sh"
test "$(own "ls -A $data")" = program.txt
own "umask 077; mkdir -p $data/data $data/key $data/program.photos $unit.d
touch $data/install.lock
echo '{}' >$data/data/fake
cat >$unit.d/test.conf <<'UNIT'
[Service]
ExecStart=
ExecStart=%h/.local/share/busy-peasy/program/bin/node --import $web/slow-start.mjs --import $web/fake-google.mjs %h/.local/share/busy-peasy/program/server.mjs
UNIT"

refused 'without sudo' sudo sh "$web/install-$version.sh"
own "sh $web/install-0.0.0.sh" | tee "$RUNNER_TEMP/out"
grep -qx 'Busy Peasy 0.0.0 is installed for bp-own. It runs now and after you log out.' "$RUNNER_TEMP/out"
test "$(loginctl show-user bp-own -p Linger --value)" = yes

# The address of the last page, as Google would send it.
address() {
  node -e '
    const args = new URL(process.argv[1]).searchParams
    const get = (name) => args.get(name)
    const code = JSON.stringify({ sub: "one", email: get("login_hint"), redirect: get("redirect_uri"),
      nonce: get("nonce"), challenge: get("code_challenge"), scopes: get("scope") })
    console.log(get("redirect_uri") + "?" + new URLSearchParams({ state: get("state"), code }))' "$1"
}
login() {
  own "$installed login one@example.com </dev/null" >"$RUNNER_TEMP/out"
  grep -qF "$installed login one@example.com '<address>'" "$RUNNER_TEMP/out"
  address "$(grep '^https://accounts\.google\.com/' "$RUNNER_TEMP/out")"
}
range="{\"start\":\"$(date -u +%F)T00:00Z\",\"end\":\"$(date -u -d tomorrow +%F)T00:00Z\"}"
# The user answers in a real terminal. It must stay open until the answer has arrived.
allow() {
  own "(sleep 3; echo a; sleep 3) | script -qec '$installed allow' /dev/null" | tee "$RUNNER_TEMP/out"
  grep -qF "\"$1\" can read your calendars now." "$RUNNER_TEMP/out"
}
# After a start the answer has a warning until every account has synced. After an uninstall Outlook gets its browser again.
reads() {
  for i in {1..600}; do
    own "$installed listEvents '$range'" | jq -e 'type == "array" and any(.[]; .title == "marker-meeting")' >/dev/null && return
    sleep .5
  done
  return 1
}
own "$installed login one@example.com -" <<<"$(login)" | grep -qx 'Connected one@example.com. Calendar synced.'
refused 'waiting for the user to allow "Busy Peasy CLI"' own "$installed listEvents '$range'"
allow 'Busy Peasy CLI'
reads
echo 'PASS install without sudo, login with an email, read after the user allowed it in a terminal'

own "$installed login outlook </dev/null" >"$RUNNER_TEMP/outlook"
node scripts/server/outlook-user.mjs "$(grep '^http://.*#' "$RUNNER_TEMP/outlook")" two@example.com
for i in {1..60}; do
  own "$installed listEvents '$range'" | jq -e '(.result? // .) | any(.[]; .title == "marker-outlook two@example.com")' >/dev/null && break
  sleep 1
done
own "$installed status" | tee "$RUNNER_TEMP/out"
grep -q '^  two@example.com (Outlook): synced ' "$RUNNER_TEMP/out"
grep -qx '  Busy Peasy CLI: can read' "$RUNNER_TEMP/out"
echo 'PASS Outlook login without administrator rights, finished after the command has ended'

# The end of the input ends the calls that still run, so wait for the four answers.
: >"$RUNNER_TEMP/out"
(cat; for i in {1..100}; do test "$(wc -l <"$RUNNER_TEMP/out")" -lt 4 || break; sleep .2; done) <<'MCP' | own "$installed mcp --agent='Busy Peasy CLI'" >"$RUNNER_TEMP/out"
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"clientInfo":{"name":"Test"}}}
{"jsonrpc":"2.0","id":2,"method":"tools/list"}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"listAccounts"}}
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"startSignIn","arguments":{"provider":"google"}}}
MCP
answer() { jq -e "select(.id == $1) | .result | $2" "$RUNNER_TEMP/out" >/dev/null; }
answer 1 '.instructions | contains("~/.local/bin/busy-peasy login") and contains("The user must allow you once")'
answer 2 '[.tools[].name] | contains(["listEvents"]) and (contains(["startSignIn"]) | not)'
answer 3 '.content[0].text | contains("one@example.com")'
answer 4 '.isError and (.content[0].text | contains("busy-peasy login"))'
own "$installed help" | grep -F "$installed listEvents '{" >/dev/null
refused 'not JSON. "help" shows' own "$installed logn one@example.com"
# An agent that restarts the service reads at once.
own "systemctl --user restart busy-peasy && $installed listAccounts" | grep one@example.com >/dev/null
refused 'No sign-in is open' own "systemctl --user restart busy-peasy && $installed login one@example.com 'http://127.0.0.1:1/callback?state=1&code=1'"
# The shell of an agent can have nothing but HOME.
sudo -u bp-own env -i HOME=/home/bp-own /home/bp-own/.local/bin/busy-peasy listAccounts | grep -q one@example.com
# No port is open.
if sudo ss -Hltnp | grep "pid=$(pid bp-own)," | grep -v ":$(own "cat $data/data/fake-port") "; then exit 1; fi
echo 'PASS MCP, help, an empty shell, a restart and no open port'

for path in data data/calendar.db key key/data-key program; do
  sudo test -e "/home/bp-own/.local/share/busy-peasy/$path"
  if as bp-other "ls /home/bp-own/.local/share/busy-peasy/$path"; then exit 1; fi
done
run=/run/user/$(id -u bp-own)/busy-peasy
sudo test -S "$run/agent.sock"
if as bp-other "cat $run/agent-api.json"; then exit 1; fi
for socket in agent login; do
  if as bp-other "curl -sS --unix-socket $run/$socket.sock http://localhost/v1/help"; then exit 1; fi
done
sudo find /home/bp-own/.local/share/busy-peasy "$run" -maxdepth 2 \( -name data-key -o -type d \) \
  ! -path '*program*' -printf '%m %P\n' | sort | tee "$RUNNER_TEMP/out"
if grep -vE '^(600|700) ' "$RUNNER_TEMP/out"; then exit 1; fi
echo 'PASS a second user cannot read the files, the key or the sockets'

old=$(pid bp-own)
sleep 12
test "$(pid bp-own)" = "$old"
# As a reboot does: the session of the user ends, its folder in /run goes away, then the system starts the session.
# Old sockets in that folder would block the new session here: GitHub's VM gives each user the XDG_RUNTIME_DIR of runner.
grep ^XDG_ /etc/environment || true
session=user@$(id -u bp-own).service
systemctl is-active "$session"
sudo systemctl stop "$session" "user-runtime-dir@$(id -u bp-own).service"
sudo test ! -e "$run"
test -z "$(pid bp-own)"
sudo systemctl start --no-block "$session"
for i in {1..150}; do
  now=$(pid bp-own)
  if test -n "$now" && test "$now" != "$old" && sudo test -f "$run/agent-api.json"; then break; fi
  sleep .2
done
test -n "$now"
test "$now" != "$old"
systemctl is-active "$session"
reads
echo 'PASS runs after logout and starts with the system'

# A changed program file and a second install at the same time change nothing.
cp -r "$web/v$version" "$web/good"
echo >>"$web/v$version/$(basename "$new")"
refused 'The signature of the download is wrong' own "sh $web/install-$version.sh"
# The checksum fits the changed file again. Only the signature does not.
(cd "$web/v$version" && sha256sum "$(basename "$new")" >"$(basename "$new").sha256")
refused 'The signature of the download is wrong' own "sh $web/install-$version.sh"
rm -r "$web/v$version"
mv "$web/good" "$web/v$version"
refused 'Another install' own "flock $data/install.lock sh $web/install-$version.sh"
test "$(own "cat $data/program/version")" = 0.0.0
test "$(own "ls -d $data/busy-peasy-program.* | wc -l")" = 1
# An update ends an open login. The command says so and nothing is half saved.
last=$(login)
# Up to 0.5.23 the command was in another folder, and no agent asked. A server can also have the install of that time for
# the whole server.
own "ln -sfn $data/program/own/busy-peasy $installed"
sudo mkdir /opt/busy-peasy
own "sh $web/install-$version.sh" | tee "$RUNNER_TEMP/out"
grep -qF 'New: each agent and script asks once before it can read.' "$RUNNER_TEMP/out"
grep -qF 'This server also has the old Busy Peasy for the whole server.' "$RUNNER_TEMP/out"
sudo rmdir /opt/busy-peasy
refused 'No sign-in is open' own "$installed login one@example.com '$last'"
test "$(own "cat $data/program/version")" = "$version"
test "$(own "ls -d $data/busy-peasy-program.* | wc -l")" = 1
reads
refused 'It is newer than 0.0.0. Nothing changed.' own "sh $web/install-0.0.0.sh"
echo 'PASS update, wrong signature, two installs, older version'

own "$installed uninstall" | tee "$RUNNER_TEMP/out"
grep -qF /home/bp-own/.local/share/busy-peasy "$RUNNER_TEMP/out"
test -z "$(pid bp-own)"
own "test ! -e $installed && test ! -e $data/program && test ! -e $unit"
own "test -s $data/data/calendar.db && test -s $data/key/data-key && test ! -e $data/data/browser"
own "test -s $data/program.txt && test -d $data/program.photos"
# A new key would make the saved sign-ins useless.
own "mv $data/key/data-key ~/saved-key"
refused 'data-key is missing' own "sh $web/install-$version.sh"
own "test ! -e $data/key/data-key && mv ~/saved-key $data/key/data-key"
own "sh $web/install-$version.sh"
reads
own "$installed disconnect ONE@example.com" | grep -q '^Disconnected one@example.com'
own "$installed disconnect outlook two@example.com" | grep -q '^Disconnected two@example.com'
own "$installed listAccounts" | jq -e '.result == [] and .warnings[0].code == "no-accounts"' >/dev/null
refused 'one@example.com is not connected' own "$installed disconnect one@example.com"
echo 'PASS uninstall keeps the data, install uses it again, disconnect'

# A server that forbids services after logout.
echo 'polkit.addRule(function (action) {
  if (action.id == "org.freedesktop.login1.set-self-linger") return polkit.Result.NO
})' | sudo tee /etc/polkit-1/rules.d/00-bp-test.rules >/dev/null
sudo systemctl restart polkit
refused 'sudo loginctl enable-linger bp-other' as bp-other "sh $web/install-$version.sh"
as bp-other 'test ! -e ~/.local/share/busy-peasy'
sudo rm /etc/polkit-1/rules.d/00-bp-test.rules
sudo loginctl enable-linger bp-other
as bp-other "sh $web/install-$version.sh"
as bp-other "$installed status" | grep -q 'None yet. Add one: '
test -n "$(pid bp-own)"
echo 'PASS a server without linger names the next step, and two users have their own install'
