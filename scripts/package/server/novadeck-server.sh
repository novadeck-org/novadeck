#!/bin/sh
# novadeck-server: the headless Novadeck server's command, bin/novadeck-server in its tarball.
#
#   novadeck-server [start]   runs the server in the foreground, as its service does
#   novadeck-server sign-in   prints a link that signs a phone or browser in
#   novadeck-server sign-ins  says who signed in lately, and marks them read
#   novadeck-server sign-out  signs a device out, by the name sign-ins gives
#   novadeck-server status    says what is installed and whether it runs
#   novadeck-server tunnel    on, off, status, invite, forget, secret, take-over: phones anywhere
#   novadeck-server update    installs the newest release on its channel, if newer; --check
#                             only says the newest, --detached runs it in a unit of its own,
#                             and --running says whether that unit still runs
#   novadeck-server uninstall removes the server, leaving its data and settings
#   novadeck-server version   prints the version
#
# Its settings are KEY=value lines in ~/.config/novadeck-server/env (NOVADECK_SERVER_ENV names
# another file), read here as plain lines, not run; the environment's own values win. See the runner's
# NOVADECK_* settings in dev-docs/server.md. Its data defaults to
# ~/.local/share/novadeck-server/data, apart from a desktop app's on the same computer.

set -eu

# This release's folder, through links to this file (as ~/.local/bin/novadeck-server) but not
# through the `current` link above it, so the service keeps naming `current` across updates.
self="$0"
while [ -L "$self" ]; do
  target="$(readlink "$self")"
  case "$target" in
    /*) self="$target" ;;
    *) self="$(dirname "$self")/$target" ;;
  esac
done
release="$(cd "$(dirname "$self")/.." && pwd -L)"

# XDG folders, which the XDG spec says to ignore unless they are absolute.
case "${XDG_DATA_HOME:-}" in
  /*) data_home="$XDG_DATA_HOME" ;;
  *) data_home="$HOME/.local/share" ;;
esac
case "${XDG_CONFIG_HOME:-}" in
  /*) config_home="$XDG_CONFIG_HOME" ;;
  *) config_home="$HOME/.config" ;;
esac

settings="${NOVADECK_SERVER_ENV:-$config_home/novadeck-server/env}"
data="$data_home/novadeck-server/data"

# The settings file, under what the environment already sets: each of its names is read
# only where the environment has none.
load_settings() {
  [ -f "$settings" ] || return 0
  given="$(env | sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p')"
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in
      '' | '#'*) continue ;;
    esac
    name="${line%%=*}"
    case "$name" in
      *[!A-Za-z0-9_]* | [0-9]*) continue ;;
    esac
    if printf '%s\n' "$given" | grep -qx "$name"; then
      continue
    fi
    value="${line#*=}"
    # Quotes around a whole value, as systemd's environment files allow, are taken off.
    case "$value" in
      \"*\") value="${value#\"}" value="${value%\"}" ;;
      \'*\') value="${value#\'}" value="${value%\'}" ;;
    esac
    export "$name=$value"
  done < "$settings"
}

# What this release ships, where it ships it, unless the settings name others.
runner_environment() {
  load_settings
  : "${NOVADECK_DATABASE:=$data/workspace.sqlite}"
  : "${NOVADECK_WEB:=$release/web}"
  : "${NOVADECK_RELAY:=$release/relay/novadeck-relay}"
  : "${NOVADECK_TOUR:=$release/tour}"
  # The release's version, which the runner's runner.json names.
  NOVADECK_VERSION="$(cat "$release/VERSION")"
  # What the runner needs to check for and start an update: where the install keeps its channel
  # and the update's status, this command, and whether it runs as its service, which an update
  # restarts: whether this process is in the service's control group (NOVADECK_SERVER_CGROUP
  # names another file, for tests). INVOCATION_ID won't do: every terminal of the server
  # inherits it.
  NOVADECK_SERVER_HOME="$data_home/novadeck-server"
  NOVADECK_SERVER_COMMAND="$release/bin/novadeck-server"
  NOVADECK_SERVER_SERVICE=""
  if grep -q '/novadeck-server\.service$' "${NOVADECK_SERVER_CGROUP:-/proc/self/cgroup}" 2> /dev/null; then
    NOVADECK_SERVER_SERVICE=1
  fi
  export NOVADECK_DATABASE NOVADECK_WEB NOVADECK_RELAY NOVADECK_TOUR NOVADECK_VERSION
  export NOVADECK_SERVER_HOME NOVADECK_SERVER_COMMAND NOVADECK_SERVER_SERVICE
}

# `update`, run in a systemd user unit of its own, apart from the service it restarts, so it
# outlives the runner that asks for it. It answers once the unit starts; the unit's name keeps
# it to one at a time. The update follows the settings this one has: where its files are, its
# test hooks, and the file its steps go to (NOVADECK_UPDATE_STATUS).
detached_update() {
  if ! command -v systemd-run > /dev/null 2>&1; then
    printf 'novadeck-server: an update apart from the server needs systemd-run, which is not here\n' >&2
    exit 3
  fi
  # The GitHub CLI that checks the attestation, where a person's own shell would find it: in
  # ~/.local/bin or Homebrew's folder too, signed in by its own files or a token.
  path="$HOME/.local/bin:$PATH:/home/linuxbrew/.linuxbrew/bin"
  set -- --user --quiet --collect --unit=novadeck-server-update --setenv=HOME="$HOME" --setenv=PATH="$path"
  for name in XDG_DATA_HOME XDG_CONFIG_HOME NOVADECK_SERVER_ENV NOVADECK_UPDATE_STATUS NOVADECK_UPDATE_FROM \
    GH_TOKEN GH_HOST GH_CONFIG_DIR \
    NOVADECK_INSTALL_BASE_URL NOVADECK_INSTALL_RELEASES_URL NOVADECK_INSTALL_API_URL; do
    eval "value=\${$name-}"
    # shellcheck disable=SC2154 # Set by the eval above.
    [ -z "$value" ] || set -- "$@" "--setenv=$name=$value"
  done
  exec systemd-run "$@" -- "$release/bin/novadeck-server" update
}

runner() {
  runner_environment
  mkdir -p "$(dirname "$NOVADECK_DATABASE")"
  # In the data folder, so no .env of the folder it was started in is read as settings.
  cd "$(dirname "$NOVADECK_DATABASE")"
  exec "$release/node/bin/node" "$release/lib/cli.js" "$@"
}

status() {
  runner_environment
  printf 'Novadeck server %s\n' "$(cat "$release/VERSION")"
  printf '  release   %s\n' "$release"
  printf '  settings  %s\n' "$settings"
  printf '  data      %s\n' "$(dirname "$NOVADECK_DATABASE")"
  channel="$(cat "$data_home/novadeck-server/channel" 2> /dev/null || printf 'stable')"
  printf '  channel   %s\n' "$channel"
  printf '  address   %s\n' "${NOVADECK_PUBLIC_URL:-none set (NOVADECK_PUBLIC_URL)}"
  if command -v systemctl > /dev/null 2>&1 && systemctl --user cat novadeck-server.service > /dev/null 2>&1; then
    printf '  service   %s\n' "$(systemctl --user is-active novadeck-server.service 2> /dev/null || true)"
  else
    printf '  service   not installed\n'
  fi
  port="${PORT:-8787}"
  host="${HOST:-127.0.0.1}"
  case "$host" in
    0.0.0.0 | '') host=127.0.0.1 ;;
    *:*) host="[$host]" ;;
  esac
  if "$release/node/bin/node" -e 'fetch(process.argv[1], { signal: AbortSignal.timeout(3000) }).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))' "http://$host:$port/api/status"; then
    printf '  runner    answering at http://%s:%s\n' "$host" "$port"
  else
    printf '  runner    not answering at http://%s:%s\n' "$host" "$port"
    return 1
  fi
}

command="${1:-start}"
case "$command" in
  start)
    [ "$#" -gt 0 ] && shift
    runner "$@"
    ;;
  sign-in)
    shift
    runner sign-in "$@"
    ;;
  invite | join | sign-ins | sign-out | tunnel)
    runner "$@"
    ;;
  status) status ;;
  update)
    shift
    case "${1:-}" in
      --detached) detached_update ;;
      # Whether an update started apart still runs.
      --running) exec systemctl --user is-active --quiet novadeck-server-update.service ;;
      --check) exec sh "$release/install-server.sh" --check ;;
      *) exec sh "$release/install-server.sh" --update "$@" ;;
    esac
    ;;
  uninstall)
    shift
    exec sh "$release/install-server.sh" --uninstall "$@"
    ;;
  version | --version) cat "$release/VERSION" ;;
  help | --help | -h)
    sed -n '2,17s/^# \{0,1\}//p' "$self"
    ;;
  *)
    printf 'novadeck-server: no command %s; try novadeck-server help\n' "$command" >&2
    exit 2
    ;;
esac
