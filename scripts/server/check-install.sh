#!/bin/bash
# Only for a fresh GitHub-hosted Ubuntu VM. Never run on an installed server.
set -euo pipefail
test "$GITHUB_ACTIONS" = true
test "$RUNNER_ENVIRONMENT" = github-hosted
test ! -e /etc/busy-peasy
test ! -e /var/lib/busy-peasy
file=$(echo dist/busy-peasy-server_*_amd64.deb)
pnpm build:server "$RUNNER_TEMP/previous" --upgrade-fixture
pnpm package:server "$RUNNER_TEMP/previous" "$RUNNER_TEMP"
sudo dpkg -i "$RUNNER_TEMP/busy-peasy-server_0.0.0_amd64.deb"
systemd-analyze verify /usr/lib/systemd/system/busy-peasy.{service,socket}
sudo bash -eu <<'ADMIN'
umask 077
cd /etc/busy-peasy
head -c 32 /dev/urandom | systemd-creds encrypt --with-key=host --name=data-key - data-key.cred
echo '{"name":"Test","private":"https://private.example.com","user":"user@example.com","devices":["192.0.2.1"]}' |
  systemd-creds encrypt --with-key=host --name=login - login.cred
echo TZ=UTC > env
install -Dm644 /opt/busy-peasy/private.conf /etc/systemd/system/busy-peasy.service.d/private.conf
systemctl daemon-reload
systemctl enable --now busy-peasy.service
ADMIN
socket=/run/busy-peasy/agent.sock
wait_ready() {
  for i in {1..100}; do
    if sudo test -f /run/busy-peasy/agent-api.json; then return; fi
    sleep .2
  done
  return 1
}
wait_ready
sudo test -S /run/busy-peasy/private.sock
sudo test ! -f /etc/busy-peasy/google-client-secret.cred
sudo bash -eu <<'ADMIN'
umask 077
cd /etc/busy-peasy
head -c 24 /dev/urandom | base64 | systemd-creds encrypt --with-key=host --name=google-client-secret - google-client-secret.cred
echo GOOGLE_CLIENT_ID=fake.apps.googleusercontent.com >> env
rm /etc/systemd/system/busy-peasy.service.d/private.conf
systemctl daemon-reload
systemctl restart busy-peasy.service
ADMIN
wait_ready
sudo useradd -M -G busy-peasy-agents bp-test
if sudo -u nobody test -w "$socket"; then exit 1; fi
if sudo -u bp-test test -w /run/busy-peasy/login.sock; then exit 1; fi
sudo test -S /run/busy-peasy/login.sock
# An agent runs the login command with no terminal. It must print the link.
login=$(sudo timeout 5 /opt/busy-peasy/login.mjs add 54887 "$(openssl rand -hex 16)" </dev/null || true)
grep -q '^http://127\.0\.0\.1:54887/signin/' <<< "$login"
# The command prints the Google link for an administrator, also from a login that calls sudo itself.
login=$(busy-peasy login test@example.com </dev/null)
grep -q '^https://accounts\.google\.com/.*login_hint=test%40example\.com' <<< "$login"
grep -qF "busy-peasy login test@example.com '<address>'" <<< "$login"
if busy-peasy login test@example.com 'http://127.0.0.1:1/callback?state=1&code=1' </dev/null; then exit 1; fi
# A login without sudo gets no link.
if login=$(sudo -u bp-test busy-peasy login test@example.com </dev/null 2>&1); then exit 1; fi
grep -q 'needs administrator rights' <<< "$login"
test "$(sudo -u bp-test curl -q --noproxy '*' -sS -o /dev/null -w '%{http_code}' http://127.0.0.1:718/state)" = 403
if sudo -u bp-test test -r /var/lib/busy-peasy/calendar.db; then exit 1; fi
if sudo -u bp-test test -r /run/credentials/busy-peasy.service/data-key; then exit 1; fi
client=$(sudo -u bp-test mktemp -d)
trap 'sudo -u bp-test rm -f -- "$client/reply" "$client/header"; sudo -u bp-test rmdir "$client"' EXIT
sudo -u bp-test bash -euo pipefail -s "$client" <<'CLIENT'
umask 077
cd "$1"
jq -er '"Authorization: Bearer " + .token' /run/busy-peasy/agent-api.json |
  curl -q --unix-socket /run/busy-peasy/agent.sock -fsS -H @- -H 'Content-Type: application/json' \
    -d '{"name":"upgrade-read"}' http://localhost/v1/register > reply
jq -er '"Authorization: Bearer " + .result.token' reply > header
CLIENT
id=$(sudo -u bp-test jq -er .result.id "$client/reply")
sudo systemctl reload busy-peasy.service
if sudo -u bp-test test -r /run/busy-peasy/pair-code; then exit 1; fi
sudo bash -euo pipefail -s "$id" <<'ADMIN'
umask 077
cd /run/busy-peasy
dashboard() {
  curl -q --noproxy '*' -fsS -H 'Content-Type: application/json' -H 'Origin: http://127.0.0.1:718' "$@"
}
for i in {1..100}; do test -s pair-code && break; sleep .1; done
jq -R '{code:.}' pair-code | dashboard -d @- http://127.0.0.1:718/pair |
  jq -er '"X-Busy-Peasy-Dashboard: " + .key' |
  dashboard -H @- -d "{\"id\":\"$1\",\"level\":\"read\",\"program\":false}" http://127.0.0.1:718/agents/level |
  jq -e .saved >/dev/null
ADMIN
read_accounts() {
  sudo -u bp-test curl -q --unix-socket "$socket" -fsS -H "@$client/header" -H 'Content-Type: application/json' \
    -d '{}' http://localhost/v1/listAccounts | jq -e '.result == [] and .warnings[0].code == "no-accounts"' >/dev/null
}
read_accounts
test "$(sudo jq -r .version /run/busy-peasy/agent-api.json)" = 0.0.0
sudo systemctl kill --kill-whom=main -s KILL busy-peasy.service
sleep 7
wait_ready
test "$(systemctl show busy-peasy.service -p NRestarts --value)" -gt 0
read_accounts
old=$(systemctl show busy-peasy.service -p MainPID --value)
sudo dpkg -i "$file"
wait_ready
sudo systemctl is-active --quiet busy-peasy.service
test "$(systemctl show busy-peasy.service -p MainPID --value)" != "$old"
test "$(sudo jq -r .version /run/busy-peasy/agent-api.json)" = "$(dpkg-deb -f "$file" Version)"
read_accounts
# An Outlook login with the real browser and its sandbox, against a fake Microsoft. The service cannot read a home folder.
sudo install -Dm644 -t /opt/busy-peasy-fake scripts/server/fake-google.mjs scripts/server/fake-outlook.mjs
sudo install -m644 /dev/stdin /var/lib/busy-peasy/fake <<< '{}'
sudo install -Dm644 /dev/stdin /etc/systemd/system/busy-peasy.service.d/fake.conf <<'UNIT'
[Service]
ExecStart=
ExecStart=/opt/busy-peasy/bin/node --import /opt/busy-peasy-fake/fake-google.mjs /opt/busy-peasy/server.mjs
UNIT
sudo systemctl daemon-reload
# This test restarts the service more often than the unit allows.
sudo systemctl reset-failed busy-peasy.service
sudo systemctl restart busy-peasy.service
wait_ready
busy-peasy login outlook </dev/null > "$RUNNER_TEMP/outlook" &
for i in {1..600}; do grep -q 'It works once' "$RUNNER_TEMP/outlook" && break; sleep .5; done
pgrep -u busy-peasy -f chrome-headless-shell >/dev/null
if pgrep -u busy-peasy -f -- --no-sandbox; then exit 1; fi
node scripts/server/outlook-user.mjs "$(grep '^http://.*#' "$RUNNER_TEMP/outlook")" one@example.com
wait $!
grep -qx 'Connected one@example.com. Calendar synced.' "$RUNNER_TEMP/outlook"
# After a restart the service has only the saved cookies.
sudo systemctl restart busy-peasy.service
for i in {1..150}; do sudo journalctl -u busy-peasy.service | grep 'Sync one@example.com: ok' && break; sleep .2; done
sudo journalctl -u busy-peasy.service | grep 'Renewal one@example.com: ok'
echo 'PASS Outlook login and restart in the shared install, with the sandbox of the browser'
env -u DISPLAY -u WAYLAND_DISPLAY pnpm test:server /opt/busy-peasy
sudo dpkg -r busy-peasy-server
sudo test -f /var/lib/busy-peasy/calendar.db
