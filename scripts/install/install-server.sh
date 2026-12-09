#!/bin/sh
# Installs the headless Novadeck server on Linux, x86_64 or arm64, for the account that runs it,
# with no root:
#
#   curl -fsSL https://github.com/@REPOSITORY@/releases/latest/download/install-server.sh | sh
#
# It downloads this release's server, checks it against the release's SHA256SUMS (and its build
# attestation when the GitHub CLI is signed in), and unpacks it to
# ~/.local/share/novadeck-server/<version> with a `current` link and a `novadeck-server`
# command in ~/.local/bin. The first install writes ~/.config/novadeck-server/env, mode 600,
# with a new NOVADECK_TOKEN and the address phones and browsers open (NOVADECK_PUBLIC_URL),
# which it asks for unless --public-url gives it. Then it installs and starts a systemd user
# service, novadeck-server, and prints a sign-in link. The server's data is kept in
# ~/.local/share/novadeck-server/data, apart from a desktop app's.
#
# Run again, it updates in place: settings and data stay. Options:
#
#   --public-url URL   the address the server is reached at, such as https://vps.example.com
#                      or a Tailscale name; set on every run it's given
#   --port N           the port the server listens on, 8787 unless set (first install only)
#   --from FILE        installs this server tarball rather than downloading one; it is checked
#                      against a SHA256SUMS beside it when there is one
#   --channel NAME     stable or prerelease: what `novadeck-server update` follows. The first
#                      install takes the channel of the release it installs.
#   --no-start         installs without touching the service or signing in
#   --update           installs the newest release on the channel, if newer than this one
#   --check            says the newest release on the channel, as key=value lines, and changes
#                      nothing: installed=, channel=, newest=; or failed=unreachable (GitHub
#                      can't be reached) or failed=no-server (its newest shipped without the
#                      server), with why on standard error
#   --uninstall        removes the server, its service and command; its data and settings stay
#
# The release workflow replaces @REPOSITORY@ with the repository it publishes from, and
# @VERSION@ with the version it releases; an unrendered copy installs only with --from. Test
# hooks and mirrors, not for use otherwise:
#
#   NOVADECK_INSTALL_BASE_URL      The folder this release's files are downloaded from.
#   NOVADECK_INSTALL_RELEASES_URL  The releases page --update looks in, in place of
#                                  https://github.com/@REPOSITORY@/releases.
#   NOVADECK_INSTALL_API_URL       The repository's API --update lists prereleases from, in
#                                  place of https://api.github.com/repos/@REPOSITORY@.
#
# The runner that starts an update (novadeck-server update --detached) follows it through one
# more: NOVADECK_UPDATE_STATUS names a file each step replaces with key=value lines: phase=
# (downloading, verifying, installing, restarting, done, current or failed), at= (epoch
# seconds), from= and to= (versions, where known), and words= (why it failed, or what it found).
#
# Every definition comes before the one call on the last line, so a download that is cut
# short runs nothing.

# Colour codes, each only on a terminal and never with NO_COLOR.
style() {
  TEAL='' YELLOW='' DIM='' BOLD='' RESET=''
  ERR_RED='' ERR_BOLD='' ERR_RESET=''
  [ -z "${NO_COLOR:-}" ] && [ "${TERM:-}" != dumb ] || return 0
  if [ -t 1 ]; then
    TEAL="$(printf '\033[96m')"
    YELLOW="$(printf '\033[93m')"
    DIM="$(printf '\033[2m')"
    BOLD="$(printf '\033[1m')"
    RESET="$(printf '\033[0m')"
  fi
  if [ -t 2 ]; then
    ERR_RED="$(printf '\033[91m')"
    ERR_BOLD="$(printf '\033[1m')"
    ERR_RESET="$(printf '\033[0m')"
  fi
}

fail() {
  report failed "$1"
  printf '\n    %s%s✗ flatlined%s — %s\n\n' "${ERR_RED:-}" "${ERR_BOLD:-}" "${ERR_RESET:-}" "$1" >&2
  exit 1
}

# A step of an update, for the runner that started it, written whole to the file
# NOVADECK_UPDATE_STATUS names; nothing without one. $2 is its words, on one line.
report() {
  [ -n "${NOVADECK_UPDATE_STATUS:-}" ] || return 0
  {
    printf 'phase=%s\n' "$1"
    printf 'at=%s\n' "$(date +%s)"
    [ -z "${update_from:-}" ] || printf 'from=%s\n' "$update_from"
    [ -z "${update_to:-}" ] || printf 'to=%s\n' "$update_to"
    [ -z "${2:-}" ] || printf 'words=%s\n' "$(printf '%s' "$2" | tr '\n' ' ')"
  } > "$NOVADECK_UPDATE_STATUS.$$" 2> /dev/null && mv -f "$NOVADECK_UPDATE_STATUS.$$" "$NOVADECK_UPDATE_STATUS" 2> /dev/null || true
}

# A failure --check names (unreachable, no-server or other) on standard output before failing.
refuse() {
  [ "$mode" != check ] || printf 'failed=%s\n' "$1"
  fail "$2"
}

say() {
  printf '        %s›%s %s\n' "${DIM:-}" "${RESET:-}" "$1"
}

# A command to copy, on a line of its own, so the whole line pastes as is.
command_line() {
  printf '          %s\n' "$1"
}

section() {
  printf '\n    %s>>>%s %s%s%s\n' "${DIM:-}" "${RESET:-}" "${BOLD:-}" "$1" "${RESET:-}"
}

ok() { say "${TEAL:-}✓${RESET:-} $1"; }
warn() { say "${YELLOW:-}!${RESET:-} $1"; }
gone() { say "${DIM:-}−${RESET:-} $1"; }

quiet() {
  printf '%s%s%s' "${DIM:-}" "$1" "${RESET:-}"
}

# A path as the person reads it, with their home folder as ~.
tidy() {
  # shellcheck disable=SC2088 # A ~ to read, not to expand.
  case "${HOME:+$1}" in
    "$HOME"/*) printf '~/%s\n' "${1#"$HOME"/}" ;;
    *) printf '%s\n' "$1" ;;
  esac
}

closing() {
  printf '\n    %s%s━━━%s %s%s%s\n' "$TEAL" "$BOLD" "$RESET" "$BOLD" "$1" "$RESET"
  shift
  for line in "$@"; do
    printf '        %s\n' "$line"
  done
  printf '\n'
}

has() {
  command -v "$1" > /dev/null 2>&1
}

# This computer's architecture by the server's names: x64 or arm64.
architecture() {
  case "$(uname -s)" in
    Linux) ;;
    *) fail "the Novadeck server runs on Linux; this is $(uname -s)." ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) printf 'x64\n' ;;
    aarch64 | arm64) printf 'arm64\n' ;;
    *) fail "the Novadeck server is built for x86_64 and arm64, and this computer is $(uname -m)." ;;
  esac
}

# Node and the terminal library need glibc 2.28 or newer; musl systems, as Alpine, have none.
check_libc() {
  found="$(getconf GNU_LIBC_VERSION 2> /dev/null | awk '{ print $2 }')" || found=""
  [ -n "$found" ] || fail "the Novadeck server needs glibc 2.28 or newer, and this system has no glibc (Alpine and other musl systems can't run it)."
  major="${found%%.*}"
  minor="${found#*.}"
  minor="${minor%%.*}"
  if [ "$major" -lt 2 ] || { [ "$major" -eq 2 ] && [ "$minor" -lt 28 ]; }; then
    fail "the Novadeck server needs glibc 2.28 or newer, and this system has $found."
  fi
}

data_home() {
  case "${XDG_DATA_HOME:-}" in
    /*) printf '%s\n' "$XDG_DATA_HOME" ;;
    *) printf '%s\n' "$HOME/.local/share" ;;
  esac
}

config_home() {
  case "${XDG_CONFIG_HOME:-}" in
    /*) printf '%s\n' "$XDG_CONFIG_HOME" ;;
    *) printf '%s\n' "$HOME/.config" ;;
  esac
}

download() {
  curl -fsSL --retry 3 --retry-connrefused -o "$2" "$1" || fail "could not download $1"
}

checksum() {
  if has sha256sum; then
    sha256sum "$1"
  else
    shasum -a 256 "$1"
  fi | awk '{ print $1 }'
}

# Succeeds only when the file's SHA-256 is the one `sums` lists for its name.
verify() {
  file="$1"
  sums="$2"
  name="${file##*/}"
  expected="$(awk -v name="$name" '$2 == name || $2 == "*" name { print $1; exit }' "$sums")"
  [ -n "$expected" ] || fail "SHA256SUMS lists no $name."
  [ "$expected" = "$(checksum "$file")" ] || fail "$name does not match its checksum in SHA256SUMS; try again, and report it if it persists."
}

# The build attestation, checked with the GitHub CLI when it is installed and signed in; see
# install.sh, which checks the desktop app's the same way.
attest() {
  if ! has gh || ! gh attestation verify --help > /dev/null 2>&1 || ! gh auth status --hostname github.com > /dev/null 2>&1; then
    say "attestation $(quiet "not checked, checksums only: a signed-in GitHub CLI (gh) checks it too")"
  elif output="$(gh attestation verify "$1" --repo "$repository" --hostname github.com --signer-workflow "$repository/.github/workflows/release.yml" 2>&1)"; then
    ok "attestation $(quiet "built by $repository's release workflow")"
  elif printf '%s\n' "$output" | grep -Eiq 'no attestations? found|no matching attestation|verification failed|failed to verify|digest|signature|mismatch|does not match'; then
    printf '%s\n' "$output" >&2
    fail "${1##*/} has no valid build attestation from $repository; do not use it, and report it if it persists."
  else
    warn "attestation $(quiet "could not be checked; checksums only")"
  fi
}

# Whether version $1 is newer than $2, by their numbers (sort -V); releases are plain X.Y.Z.
newer() {
  [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n 1)" = "$1" ]
}

# An address a browser can open: http or https, with no spaces or quotes, and no trailing /.
check_url() {
  case "$1" in
    https://?* | http://?*) ;;
    *) fail "the public URL $1 must start with https:// or http://, as https://vps.example.com." ;;
  esac
  case "$1" in
    *[[:space:]\"\'\\]*) fail "the public URL $1 holds a space, a quote or a backslash." ;;
  esac
  printf '%s\n' "${1%/}"
}

# The address phones and browsers open, asked for on the terminal when there is one.
ask_url() {
  default="http://127.0.0.1:$port"
  if (: < /dev/tty) 2> /dev/null; then
    {
      printf '\n        Where will phones and browsers reach this server? Novadeck needs https\n'
      printf '        anywhere but this computer: put it behind Tailscale (tailscale serve) or\n'
      printf '        a reverse proxy such as Caddy, and give its https address here.\n'
      printf '        Press Enter for %s (this computer, or an ssh tunnel).\n\n' "$default"
      printf '        public URL › '
    } > /dev/tty
    answer=""
    read -r answer < /dev/tty || answer=""
    printf '%s\n' "${answer:-$default}"
  else
    printf '%s\n' "$default"
  fi
}

# The value of a setting in the settings file, or nothing, read as novadeck-server reads it:
# the last line that sets it, with quotes around the whole value taken off.
setting() {
  value="$(sed -n "s/^$1=//p" "$settings" 2> /dev/null | tail -n 1)"
  case "$value" in
    \"*\") value="${value#\"}" value="${value%\"}" ;;
    \'*\') value="${value#\'}" value="${value%\'}" ;;
  esac
  printf '%s\n' "$value"
}

# Sets a setting in the settings file, in place of the lines that set it before, or at its end.
set_setting() {
  awk -v name="$1" -v value="$2" '
    index($0, name "=") == 1 { if (!done) print name "=" value; done = 1; next }
    { print }
    END { if (!done) print name "=" value }
  ' "$settings" > "$settings.new"
  chmod 600 "$settings.new"
  mv -f "$settings.new" "$settings"
}

# The settings file: written once with a new token, and on later runs left as it is but for
# the public URL and the port, when given.
write_settings() {
  section "settings"
  mkdir -p "${settings%/*}"
  if [ -f "$settings" ]; then
    updated=true
    if [ -n "$public_url" ]; then
      set_setting NOVADECK_PUBLIC_URL "$public_url"
      ok "public URL $(quiet "$public_url")"
    fi
    if [ -n "$port_given" ]; then
      set_setting PORT "$port"
      ok "port $(quiet "$port")"
    fi
    ok "kept $(quiet "$(tidy "$settings")")"
    port="$(setting PORT)"
    port="${port:-8787}"
    return 0
  fi
  [ -n "$public_url" ] || public_url="$(check_url "$(ask_url)")"
  token="$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')"
  [ "${#token}" -eq 64 ] || fail "could not make a token from /dev/urandom."
  (
    umask 077
    cat > "$settings" << EOF
# The Novadeck server's settings, read by novadeck-server on every start. KEY=value lines;
# see dev-docs/server.md for the rest of the NOVADECK_* settings.

# The token the server's own command and an owner's tools sign in with. Keep it secret.
NOVADECK_TOKEN=$token

# Where phones and browsers reach this server, and other machines link to it.
NOVADECK_PUBLIC_URL=$public_url

# The runner's data, kept across updates and an uninstall.
NOVADECK_DATABASE=$home/data/workspace.sqlite

# The port the server listens on, on this computer only (HOST=127.0.0.1): put https in front
# of it with Tailscale or a reverse proxy. HOST=0.0.0.0 also needs NOVADECK_ALLOW_REMOTE_HOST=1.
PORT=$port

# The runner's name on other machines; this computer's name unless set.
#NOVADECK_RUNNER_NAME=vps
EOF
  )
  chmod 600 "$settings"
  ok "token $(quiet "new, in $(tidy "$settings"), mode 600")"
  ok "public URL $(quiet "$public_url")"
}

# Unpacks the tarball beside the releases, as the folder of its version, and points `current`
# at it. A release already there is replaced whole.
place() {
  tarball="$1"
  section "installing"
  report installing
  mkdir -p "$home"
  unpack="$home/.unpack.$$"
  rm -rf "$unpack"
  mkdir "$unpack"
  staging="$unpack"
  tar -xzf "$tarball" -C "$unpack" || fail "could not unpack ${tarball##*/}."
  set -- "$unpack"/*
  [ "$#" -eq 1 ] && [ -f "$1/VERSION" ] && [ -x "$1/bin/novadeck-server" ] || fail "${tarball##*/} is not a Novadeck server."
  installed="$(cat "$1/VERSION")"
  case "$installed" in
    [0-9]*) ;;
    *) fail "${tarball##*/} names no version." ;;
  esac
  case "$installed" in
    *[!0-9A-Za-z.+-]*) fail "${tarball##*/} names no version." ;;
  esac
  # A download is this release's; a tarball given with --from may be any.
  [ -n "$from" ] || [ "$installed" = "$version" ] || fail "${tarball##*/} holds $installed, not $version."
  if ! "$1/node/bin/node" --version > /dev/null 2>&1; then
    fail "${tarball##*/}'s Node does not run here."
  fi

  previous="$(readlink "$home/current" 2> /dev/null || true)"
  if [ "$previous" = "$installed" ]; then
    # Reinstalling the running release: the old one moves aside until the new one is in.
    rm -rf "$home/.previous.$$"
    mv "$home/$installed" "$home/.previous.$$"
  else
    rm -rf "${home:?}/$installed"
  fi
  mv "$1" "$home/$installed"
  rm -rf "$unpack" "$home/.previous.$$"
  staging=""
  ln -sfn "$installed" "$home/current.new"
  mv -fT "$home/current.new" "$home/current"
  ok "release $(quiet "$installed → $(tidy "$home/$installed")")"

  # The release before stays, to go back to; older ones go. A reinstall of the same release
  # can't tell which one was before it, so it removes none.
  if [ "$previous" != "$installed" ]; then
    for folder in "$home"/*; do
      name="${folder##*/}"
      case "$name" in
        [0-9]*) ;;
        *) continue ;;
      esac
      [ -d "$folder" ] && [ ! -L "$folder" ] || continue
      if [ "$name" != "$installed" ] && [ "$name" != "$previous" ]; then
        rm -rf "$folder"
        gone "release $(quiet "$name")"
      fi
    done
  fi

  mkdir -p "$bin" "$home/data"
  ln -sfn "$home/current/bin/novadeck-server" "$bin/novadeck-server"
  ok "command $(quiet "→ $(tidy "$bin/novadeck-server")")"
  case ":$PATH:" in
    *":$bin:"*) ;;
    *) warn "PATH $(quiet "lacks $(tidy "$bin"); add it to run \`novadeck-server\` by name")" ;;
  esac
}

# The channel `update` follows: as given, else as before, else the installed release's own.
choose_channel() {
  if [ -n "$channel" ]; then
    :
  elif [ -f "$home/channel" ]; then
    channel="$(cat "$home/channel")"
  elif output="$(curl -fsSL "$api/releases/tags/v$installed" 2> /dev/null)" &&
    printf '%s\n' "$output" | grep -Eq '"prerelease": *true'; then
    channel=prerelease
  else
    channel=stable
  fi
  printf '%s\n' "$channel" > "$home/channel"
  ok "channel $(quiet "$channel: novadeck-server update follows it")"
}

# Whether this account has a systemd user manager to run the service.
has_systemd() {
  has systemctl && systemctl --user show-environment > /dev/null 2>&1
}

service_unit() {
  cat << EOF
[Unit]
Description=Novadeck server
After=network-online.target

[Service]
# The settings this install wrote, wherever they are: the user manager's environment may name
# other XDG folders than the shell that installed it.
Environment="NOVADECK_SERVER_ENV=$settings"
ExecStart="$home/current/bin/novadeck-server" start
Restart=on-failure
RestartSec=5
# A stop saves every terminal, then ends the shells: the server alone is told, and what is
# left after the timeout is ended.
KillMode=mixed
TimeoutStopSec=30

[Install]
WantedBy=default.target
EOF
}

start_service() {
  section "service"
  units="$(config_home)/systemd/user"
  if ! has_systemd; then
    warn "systemd $(quiet "has no user manager here, so no service was installed. Start it with:")"
    command_line "novadeck-server start"
    say "$(quiet "in tmux or screen, or under your own supervisor, then sign in with")"
    command_line "novadeck-server sign-in"
    if [ -n "$previous" ] && [ "$previous" != "$installed" ]; then
      warn "restart $(quiet "a server still running from before: it runs $previous until then")"
    fi
    return 1
  fi
  running=false
  if systemctl --user is-active --quiet novadeck-server.service 2> /dev/null; then
    running=true
  fi
  mkdir -p "$units"
  service_unit > "$units/novadeck-server.service"
  systemctl --user daemon-reload
  systemctl --user enable novadeck-server.service > /dev/null 2>&1 || fail "systemd could not enable novadeck-server.service."
  linger="$(loginctl show-user "$(id -un)" --property=Linger --value 2> /dev/null || true)"
  if [ "$linger" != yes ]; then
    warn "linger $(quiet "is off: the server stops when you log out. To keep it running:")"
    command_line "loginctl enable-linger $(id -un)"
  fi
  # Run in one of Novadeck's terminals, maybe one of this server's own, the restart may end
  # this run with its terminal: everything is in place first, and the restart is left to
  # systemd once it is said.
  if [ "$running" = true ] && [ -n "${NOVADECK_TERMINAL_ID:-}" ]; then
    restart_last=true
    return 0
  fi
  # A restart starts it when it isn't running, and runs the new release when it is.
  report restarting
  systemctl --user restart novadeck-server.service || fail "novadeck-server.service did not start; see journalctl --user -u novadeck-server."
  ok "novadeck-server.service $(quiet "started, and starts with your user manager")"
  return 0
}

# Waits for the server to answer where it listens, up to 30 seconds.
wait_ready() {
  host="$(setting HOST)"
  case "$host" in
    '' | 0.0.0.0 | ::) host=127.0.0.1 ;;
    *:*) host="[$host]" ;;
  esac
  tries=0
  until curl -fsS -o /dev/null --max-time 2 "http://$host:$port/api/status" 2> /dev/null; do
    tries=$((tries + 1))
    if [ "$tries" -ge 60 ]; then
      fail "the server did not answer at $host:$port; see journalctl --user -u novadeck-server."
    fi
    sleep 0.5 2> /dev/null || sleep 1
  done
}

# Fetches $1 as install-server.sh, a small file, in a minute at most. Answers 0 when it came;
# 1 when the release has none (GitHub's 404, or a missing file:// in tests); 2 when GitHub
# couldn't be reached or answered anything else (a rate limit, an outage), with its HTTP status
# in $http.
fetch_installer() {
  status=0
  http="$(curl -fsSL --retry 3 --connect-timeout 20 --max-time 60 -w '%{http_code}' -o install-server.sh "$1" 2> /dev/null)" || status=$?
  if [ "$status" -eq 0 ]; then
    return 0
  fi
  if [ "$status" -eq 37 ] || { [ "$status" -eq 22 ] && [ "$http" = 404 ]; }; then
    return 1
  fi
  return 2
}

# Why a fetch that answered 2 failed, in words.
unreached() {
  case "${http:-000}" in
    000) printf 'could not reach %s, so GitHub can'"'"'t be reached' "$1" ;;
    *) printf 'GitHub answered %s for %s; try again later' "$http" "$1" ;;
  esac
}

# Fetches the installer of the newest release on the channel that has the server, as
# install-server.sh, and sets $latest to its version and $url to where it came from. A release
# whose server failed to build ships without install-server.sh: the prerelease channel takes the
# newest of the last five that has one, stable says so and stays. Only a missing file counts as a
# release without the server; GitHub out of reach, or answering otherwise, is said as such.
newest() {
  if [ "$channel" = prerelease ]; then
    http=""
    listing="$(curl -fsSL --retry 3 --connect-timeout 20 --max-time 60 "$api/releases" 2> /dev/null)" ||
      refuse unreachable "could not list the releases at $api/releases: GitHub can't be reached, or refused for now; staying on $installed."
    # Newest first, as GitHub lists them; one field to a line, however the JSON is spaced.
    tags="$(printf '%s\n' "$listing" | tr ',' '\n' | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -n 5)"
    [ -n "$tags" ] || refuse no-server "$api/releases lists no release; staying on $installed."
    url=""
    for tag in $tags; do
      found=0
      fetch_installer "$releases/download/$tag/install-server.sh" || found=$?
      case "$found" in
        0)
          url="$releases/download/$tag/install-server.sh"
          break
          ;;
        1) ;;
        *) refuse unreachable "$(unreached "$releases/download/$tag/install-server.sh"); staying on $installed." ;;
      esac
    done
    [ -n "$url" ] || refuse no-server "none of the newest prereleases has the server; staying on $installed."
  else
    url="$releases/latest/download/install-server.sh"
    found=0
    fetch_installer "$url" || found=$?
    case "$found" in
      0) ;;
      1) refuse no-server "the newest stable release shipped without the server; staying on $installed." ;;
      *) refuse unreachable "$(unreached "$url"); staying on $installed." ;;
    esac
  fi
  latest="$(sed -n "s/^  version='\(.*\)'$/\1/p" install-server.sh | head -n 1)"
  [ -n "$latest" ] || refuse other "$url names no version."
}

# The installed release and its channel, as $installed and $channel.
installed_release() {
  current="$home/current/VERSION"
  [ -f "$current" ] || refuse other "no Novadeck server is installed in $(tidy "$home"); install it first."
  installed="$(cat "$current")"
  channel="${channel:-$(cat "$home/channel" 2> /dev/null || printf 'stable')}"
}

# The newest release on the channel, for the runner, as key=value lines; changes nothing.
check() {
  installed_release
  printf 'installed=%s\n' "$installed"
  printf 'channel=%s\n' "$channel"
  newest
  printf 'newest=%s\n' "$latest"
}

# The newest release's installer on the channel, run when its release is newer than this one.
update() {
  installed_release
  # The runner that starts an update names the version it runs, which a hand-run update without
  # a restart may have moved `current` past.
  update_from="${NOVADECK_UPDATE_FROM:-$installed}"
  # Where it goes is known once the newest is found.
  update_to=""
  section "update"
  say "installed $(quiet "$installed, $channel channel")"
  newest
  update_to="$latest"
  if ! newer "$latest" "$installed"; then
    report current "$latest is the newest on the $channel channel."
    ok "up to date $(quiet "($latest is the newest on the $channel channel)")"
    printf '\n'
    return 0
  fi
  say "newest $(quiet "$latest")"
  # Read whole before this run's temporary folder goes, then run in this one's place, which
  # goes on telling the runner how it does.
  script="$(cat install-server.sh)"
  cd /
  rm -rf "$work"
  NOVADECK_UPDATE_FROM="$update_from" exec sh -c "$script" install-server.sh --channel "$channel"
}

# Everything but the data and settings goes first, and the server stops last, left to systemd:
# run in one of its own terminals, this run ends with it.
uninstall() {
  section "uninstalling"
  units="$(config_home)/systemd/user"
  service=false
  if [ -f "$units/novadeck-server.service" ]; then
    service=true
    if has_systemd; then
      systemctl --user disable novadeck-server.service > /dev/null 2>&1 || true
    fi
    rm -f "$units/novadeck-server.service"
    gone "novadeck-server.service"
  fi
  # Only the command this install made: one that points elsewhere is someone else's.
  if [ -L "$bin/novadeck-server" ] && [ "$(readlink "$bin/novadeck-server")" = "$home/current/bin/novadeck-server" ]; then
    rm -f "$bin/novadeck-server"
    gone "$(tidy "$bin/novadeck-server")"
  fi
  if [ -d "$home" ]; then
    for folder in "$home"/*; do
      name="${folder##*/}"
      case "$name" in
        [0-9]*) rm -rf "$folder" && gone "release $(quiet "$name")" ;;
      esac
    done
    rm -rf "$home"/.unpack.* "$home"/.previous.*
    rm -f "$home/current" "$home/channel"
    rmdir "$home/data" "$home" 2> /dev/null || true
  fi
  kept=""
  [ -d "$home/data" ] && kept="$(tidy "$home/data")"
  [ -f "$settings" ] && kept="${kept:+$kept and }$(tidy "$settings")"
  if [ -n "$kept" ]; then
    closing "flatlined the server, kept your data." "Kept: $kept." "Remove them by hand to start over."
  else
    closing "flatlined the server." "Nothing of it is left."
  fi
  if [ "$service" = true ] && has_systemd; then
    systemctl --user daemon-reload || true
    systemctl --user stop --no-block novadeck-server.service > /dev/null 2>&1 || true
  fi
}

usage() {
  printf 'usage: install-server.sh [--public-url URL] [--port N] [--from FILE] [--channel stable|prerelease] [--no-start] | --update | --check | --uninstall\n' >&2
  exit 2
}

main() {
  set -eu
  repository='@REPOSITORY@'
  # Unrendered, as in a checkout, the placeholder names no version.
  version='@VERSION@'
  case "$version" in
    @*@) version="" ;;
  esac
  case "$repository" in
    @*@) repository=novadeck-org/novadeck ;;
  esac
  mode=install public_url="" port=8787 from="" channel="" start=true updated=false port_given="" restart_last=false previous=""
  # An update's versions, for its reports: an update's first run passes on where it came from.
  update_from="${NOVADECK_UPDATE_FROM:-}" update_to="$version"
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --public-url) [ "$#" -ge 2 ] || usage; public_url="$2"; shift ;;
      --port) [ "$#" -ge 2 ] || usage; port="$2"; port_given=1; shift ;;
      --from) [ "$#" -ge 2 ] || usage; from="$2"; shift ;;
      --channel) [ "$#" -ge 2 ] || usage; channel="$2"; shift ;;
      --no-start) start=false ;;
      --update) mode=update ;;
      --check) mode=check ;;
      --uninstall) mode=uninstall ;;
      *) usage ;;
    esac
    shift
  done
  case "$channel" in
    '' | stable | prerelease) ;;
    *) fail "the channel is stable or prerelease, not $channel." ;;
  esac
  case "$port" in
    '' | *[!0-9]*) fail "the port $port is not a number." ;;
  esac
  style

  if [ -z "${HOME:-}" ] || [ ! -d "$HOME" ]; then
    fail "HOME is not set to an existing folder."
  fi
  if [ "$(id -u)" = 0 ] && [ "${SUDO_UID:-0}" != 0 ]; then
    fail "this is running through sudo. Run install-server.sh as the user who runs the server, without sudo."
  fi
  home="$(data_home)/novadeck-server"
  settings="${NOVADECK_SERVER_ENV:-$(config_home)/novadeck-server/env}"
  bin="$HOME/.local/bin"
  releases="${NOVADECK_INSTALL_RELEASES_URL:-https://github.com/$repository/releases}"
  releases="${releases%/}"
  api="${NOVADECK_INSTALL_API_URL:-https://api.github.com/repos/$repository}"
  api="${api%/}"
  [ -z "$public_url" ] || public_url="$(check_url "$public_url")"

  # Relative paths given are the caller's, before the move to the temporary folder.
  case "$from" in
    '' | /*) ;;
    *) from="$(pwd)/$from" ;;
  esac
  work="$(mktemp -d)" || fail "could not create a temporary folder."
  staging=""
  trap 'rm -rf "$work" ${staging:+"$staging"}' EXIT
  trap 'exit 130' INT HUP TERM
  cd "$work" || fail "could not enter $work."

  if [ "$mode" = check ]; then
    has curl || refuse other "curl is required."
    check
    return 0
  fi
  printf '\n    %s%sNOVADECK server%s%s\n' "$TEAL" "$BOLD" "$RESET" "${version:+ $(quiet "v$version")}"
  case "$mode" in
    update)
      has curl || fail "curl is required."
      update
      return 0
      ;;
    uninstall)
      uninstall
      return 0
      ;;
  esac

  has curl || fail "curl is required."
  has tar || fail "tar is required."
  has sha256sum || has shasum || fail "sha256sum is required."
  section "preflight"
  arch="$(architecture)"
  check_libc
  say "linux $arch $(quiet "glibc $(getconf GNU_LIBC_VERSION | awk '{ print $2 }')")"

  if [ -n "$from" ]; then
    [ -f "$from" ] || fail "there is no $from."
    if [ -f "${from%/*}/SHA256SUMS" ]; then
      verify "$from" "${from%/*}/SHA256SUMS"
      ok "checksum $(quiet "matches SHA256SUMS beside it")"
    else
      warn "checksum $(quiet "not checked: no SHA256SUMS beside ${from##*/}")"
    fi
    tarball="$from"
  else
    [ -n "$version" ] || fail "this copy names no release; give --from with a server tarball."
    base="${NOVADECK_INSTALL_BASE_URL:-$releases/download/v$version}"
    base="${base%/}"
    name="novadeck-server-$version-linux-$arch.tar.gz"
    section "downloading"
    report downloading
    download "$base/SHA256SUMS" SHA256SUMS
    download "$base/$name" "$name"
    say "$name"
    report verifying
    verify "$work/$name" SHA256SUMS
    ok "checksum $(quiet "matches SHA256SUMS")"
    attest "$name"
    tarball="$work/$name"
  fi

  place "$tarball"
  choose_channel
  write_settings
  if [ "$start" = false ]; then
    report "done" "Installed $installed; not started."
    closing "installed $installed; not started." "Start it with \`novadeck-server start\`, or run this again without --no-start."
    return 0
  fi
  if ! start_service; then
    report "done" "Installed $installed; start it by hand."
    closing "installed $installed." "Start it as above, then sign in."
    return 0
  fi
  if [ "$restart_last" = true ]; then
    report restarting
    warn "restarting $(quiet "now: a terminal of this server, as this one may be, ends and comes back once it's up")"
    closing "preem, choom. the server's on $installed." "Browsers signed in stay signed in; \`novadeck-server status\` says when it's up."
    systemctl --user restart --no-block novadeck-server.service
    return 0
  fi
  wait_ready
  report "done" "The server runs $installed."
  url="$(setting NOVADECK_PUBLIC_URL)"
  if [ "$updated" = true ]; then
    closing "preem, choom. the server's on $installed." "Browsers signed in stay signed in; \`novadeck-server sign-in\` prints a link for another."
    return 0
  fi
  section "sign in"
  if ! link="$("$home/current/bin/novadeck-server" sign-in)"; then
    printf '%s\n' "$link" >&2
    fail "the server did not give a sign-in link; run \`novadeck-server sign-in\` to try again."
  fi
  printf '%s\n' "$link" | sed 's/^/        /'
  case "$url" in
    https://*) ;;
    *) warn "https $(quiet "is off: a browser elsewhere needs Tailscale or a reverse proxy in front of port $port")" ;;
  esac
  closing "preem, choom. the server's jacked in." "Novadeck server $installed runs as novadeck-server.service." "\`novadeck-server sign-in\` prints another link; \`novadeck-server update\` updates it."
}

main "$@"
