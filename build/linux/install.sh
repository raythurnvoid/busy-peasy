#!/bin/sh
# Installs or updates Busy Peasy for the Linux user who runs it, without administrator rights:
#   curl -fsSL https://github.com/raythurnvoid/busy-peasy/releases/latest/download/busy-peasy-install.sh | sh
# It takes the signed file of the same release and unpacks the program into the home folder.
# "uninstall" removes the program and keeps the data. Guide: docs/linux-server.md
set -eu
umask 077
version=@VERSION@
url="https://github.com/raythurnvoid/busy-peasy/releases/download/v$version"
guide=https://github.com/raythurnvoid/busy-peasy/blob/main/docs/linux-server.md
# systemd takes the home folder from the user, not from HOME.
HOME=$(getent passwd "$(id -u)" | cut -d: -f6)
base="$HOME/.local/share/busy-peasy"
command="$HOME/.local/bin/busy-peasy"
unit="$HOME/.config/systemd/user/busy-peasy.service"
uid=$(id -u)
name=$(id -un)
# su can keep the folder of another user, and an agent's shell can have none.
export XDG_RUNTIME_DIR="/run/user/$uid"
unset DBUS_SESSION_BUS_ADDRESS
api="$XDG_RUNTIME_DIR/busy-peasy/agent-api.json"

stop() {
  printf '%s\n' "$@" >&2
  exit 1
}

get() {
  if command -v curl >/dev/null; then curl -fsSL -o "$2" "$1"; else wget -nv -O "$2" "$1"; fi
}

check_system() {
  [ "$uid" != 0 ] || stop 'Run this as your normal user, without sudo. It installs Busy Peasy only for that user.'
  [ "$(uname -sm)" = 'Linux x86_64' ] || stop "Busy Peasy needs Linux on x86_64. This is $(uname -sm)."
  [ -d /run/systemd/system ] ||
    stop 'This system does not run systemd. A container often has none. Busy Peasy needs it to keep running.' \
      'Install Busy Peasy on the server itself or in a virtual machine.'
}

# Lets the service of this user run without a login. systemd allows that by default, a company can forbid it.
check_session() {
  if [ "$(loginctl show-user "$name" -p Linger --value 2>/dev/null)" != yes ] &&
    ! loginctl --no-ask-password enable-linger "$name"; then
    stop "This server does not let $name keep a service running after logout. Nothing was installed." \
      "Ask an administrator to run this once: sudo loginctl enable-linger $name" \
      'Then run the install command again.'
  fi
  for i in 1 2 3 4 5 6 7 8 9 10; do
    if systemctl --user show-environment >/dev/null 2>&1; then return; fi
    sleep 1
  done
  stop "systemd has no running session for $name. Nothing was installed." \
    'Log in to this server directly, for example with ssh, and run the install command again.'
}

check_tools() {
  for tool in openssl tar gzip flock; do
    command -v "$tool" >/dev/null || stop "The program $tool is missing. Ask an administrator to install it."
  done
  openssl version | grep -q '^OpenSSL [3-9]' ||
    stop "Busy Peasy needs OpenSSL 3. This server has $(openssl version)." 'Ask an administrator to update it.'
}

lock() {
  exec 9>"$base/install.lock"
  flock -n 9 || stop 'Another install of Busy Peasy runs right now. Wait for it to end.'
}

not_ours() {
  stop "$1 is there already and is not from this install. Move it away and run the install command again."
}

our_unit() {
  grep -qs busy-peasy/program/server.mjs "$unit"
}

our_command() {
  [ "$(readlink "$command")" = "$base/program/bin/busy-peasy" ] || old_command
}

# The place of the command up to 0.5.23. Those versions let every program read.
old_command() {
  [ "$(readlink "$command")" = "$base/program/own/busy-peasy" ]
}

install_program() {
  # Never change or delete files that this script did not make.
  if [ -e "$command" ] || [ -L "$command" ]; then our_command || not_ours "$command"; fi
  if [ -e "$unit" ] || [ -L "$unit" ]; then our_unit || not_ours "$unit"; fi
  if [ ! -e "$base/install.lock" ] && [ -n "$(ls -A "$base" 2>/dev/null)" ]; then not_ours "$base"; fi
  mkdir -p "$base"
  chmod 700 "$base"
  # Two machines with the same home would open the same database.
  case $(df --output=fstype "$base" | tail -n 1) in
    nfs* | cifs | smb* | afs | ceph | lustre | gpfs | fuse.sshfs | fuse.glusterfs | fuse.ceph*)
      stop "The home folder of $name is on a network disk. Busy Peasy needs a local disk for its database." \
        'Use a Linux user with a home folder on this server.'
      ;;
  esac
  lock
  if [ -f "$base/program/version" ]; then
    current=$(cat "$base/program/version")
    [ "$(printf '%s\n' "$current" "$version" | sort -V | tail -n 1)" = "$version" ] ||
      stop "Busy Peasy $current is installed. It is newer than $version. Nothing changed."
  fi
  if [ -e "$base/data/calendar.db" ] && [ ! -s "$base/key/data-key" ]; then
    stop "The key $base/key/data-key is missing. Without it the saved logins cannot be read. Nothing changed." \
      "Put the key back, or start again without the old data: rm -r $base"
  fi

  new=$(mktemp -d "$base/busy-peasy-program.XXXXXX")
  trap 'rm -rf "$new"' EXIT
  trap 'exit 1' HUP INT TERM
  file="busy-peasy-$version-linux-x64.tar.gz"
  echo "Getting Busy Peasy $version."
  for part in "$file" "$file.sha256" "$file.sig"; do
    get "$url/$part" "$new/$part" || stop "The download failed: $url/$part" 'Nothing changed.'
  done
  cat >"$new/release.pem" <<'KEY'
-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA3EwRJu3P4tNS1UK2Gym4U3QM5EgYDqBQucJuZs6QWjI=
-----END PUBLIC KEY-----
KEY
  (
    cd "$new"
    openssl pkeyutl -verify -pubin -inkey release.pem -rawin -in "$file.sha256" -sigfile "$file.sig" >/dev/null &&
      sha256sum "$file" | cmp -s - "$file.sha256"
  ) || stop 'The signature of the download is wrong. Nothing changed.'
  # A full disk gives one line for each file. The first one is enough.
  error=$(tar -xzf "$new/$file" -C "$new" 2>&1) ||
    stop 'The program could not be unpacked. Is the disk full? Nothing changed.' "$(printf '%s\n' "$error" | head -n 1)"
  rm "$new/$file" "$new/$file.sha256" "$new/$file.sig" "$new/release.pem"
  "$new/bin/node" --version >/dev/null ||
    stop "The program cannot run from $base. The disk may forbid programs (noexec). Nothing changed." \
      'Use a Linux user with a home folder that allows programs.'

  mkdir -p "$base/data" "$base/key" "$HOME/.local/bin" "$(dirname "$unit")"
  # Some servers give new files their own access rules (a default ACL). They win over umask.
  chmod 700 "$base/data" "$base/key"
  if [ ! -s "$base/key/data-key" ]; then
    head -c 32 /dev/urandom >"$base/key/new"
    chmod 600 "$base/key/new"
    mv "$base/key/new" "$base/key/data-key"
  fi
  ln -s "$(basename "$new")" "$new/link"
  mv -T "$new/link" "$base/program"
  trap - EXIT
  asks=
  if old_command; then asks=yes; fi
  ln -sfn "$base/program/bin/busy-peasy" "$command"
  cp "$new/busy-peasy.service" "$unit"
  systemctl --user daemon-reload
  systemctl --user enable --quiet busy-peasy.service
  systemctl --user reset-failed busy-peasy.service 2>/dev/null || true
  systemctl --user restart busy-peasy.service
  for old in "$base"/busy-peasy-program.*; do
    [ "$old" = "$new" ] || rm -rf "$old"
  done
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
    if [ -f "$api" ]; then
      echo "Busy Peasy $version is installed for $name. It runs now and after you log out."
      return
    fi
    sleep 1
  done
  stop "Busy Peasy $version is installed, but it did not start. The reason is in the last lines:" \
    "$(journalctl --user -u busy-peasy.service -n 5 -o cat --no-pager 2>&1)"
}

show_next() {
  short=busy-peasy
  [ "$(command -v busy-peasy)" = "$command" ] || short="$command"
  [ -z "$asks" ] ||
    printf '%s\n' "New: each agent and script asks once before it can read. Answer with: $short allow" \
      "How a script asks: $guide#read-it-from-a-script"
  [ ! -e /opt/busy-peasy ] ||
    echo "This server also has the old Busy Peasy for the whole server. It gets no updates. How to move: $guide#move-from-the-install-for-the-whole-server"
  echo "Connect a calendar: $short login name@gmail.com, or for Outlook: $short login outlook"
  [ "$short" = busy-peasy ] || echo 'The short name busy-peasy can work after your next login.'
}

uninstall() {
  [ -d "$base" ] || stop "Busy Peasy is not installed for $name."
  lock
  if our_unit; then
    systemctl --user disable --now --quiet busy-peasy.service ||
      stop 'The service could not be stopped. Nothing was removed. Log in with ssh and try again.'
    rm "$unit"
    systemctl --user daemon-reload
  fi
  if our_command; then rm "$command"; fi
  rm -f "$base/program"
  rm -rf "$base"/busy-peasy-program.* "$base/data/browser"
  echo "Busy Peasy is removed for $name. The calendars, the logins and their key are still in $base"
  echo 'The install command uses them again.'
  echo "To delete them too: rm -r $base"
  echo "Services of $name can still run after logout. To turn that off: loginctl disable-linger"
}

main() {
  check_system
  if [ "${1-}" = uninstall ]; then
    uninstall
  else
    check_tools
    check_session
    install_program
    show_next
  fi
}

main "$@"
