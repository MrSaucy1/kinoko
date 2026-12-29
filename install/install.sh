#!/usr/bin/env bash
# Installs Kinoko on Debian 12/13 or Ubuntu 22.04+ (container, VM or bare metal).
#
#   bash -c "$(curl -fsSL https://raw.githubusercontent.com/MrSaucy1/kinoko/main/install/install.sh)"
#
# or from a clone: sudo bash kinoko/install/install.sh (installs that checkout).
#
# Environment:
#   KINOKO_REPO    git URL to install from (default: https://github.com/MrSaucy1/kinoko.git)
#   KINOKO_TOKEN   only for a private fork: GitHub token with read access
#   KINOKO_PORT    port to listen on (default: 8096, or the port it already uses)
#
# Running it again updates Kinoko and keeps the settings in /etc/kinoko/kinoko.env.
set -euo pipefail

REPO="${KINOKO_REPO:-https://github.com/MrSaucy1/kinoko.git}"
PORT="${KINOKO_PORT:-}"
TOKEN="${KINOKO_TOKEN:-}"
DIR=/opt/kinoko
DATA=/var/lib/kinoko
UNIT=/etc/systemd/system/kinoko.service
SETTINGS=/etc/kinoko/kinoko.env
# The checkout this script lives in, if any.
SRC="$(cd "$(dirname "${BASH_SOURCE[0]:-.}")/.." 2>/dev/null && pwd || true)"
[ -f "$SRC/server/package.json" ] || SRC=""

case "$PORT" in *[!0-9]*) echo "KINOKO_PORT moet een getal zijn."; exit 1 ;; esac

# --- settings (tested by server/test/install.test.js) ---
# Settings live in one file that this script creates and never overwrites. Older
# installations had them in the unit itself, which was rewritten on every run.
get_setting() { # NAME
  [ ! -f "$SETTINGS" ] || sed -n "s/^$1=//p" "$SETTINGS" | tail -n 1 | sed 's/^"\(.*\)"$/\1/'
}
set_setting() { # NAME VALUE
  local escaped
  escaped="$(printf '%s' "$2" | sed 's/[\\"]/\\&/g')"
  # Written into the file itself, so its owner and rights stay as they are.
  local rest
  rest="$(grep -v "^$1=" "$SETTINGS" || true)"
  { [ -z "$rest" ] || printf '%s\n' "$rest"; printf '%s="%s"\n' "$1" "$escaped"; } > "$SETTINGS"
}
prepare_settings() {
  if [ ! -f "$SETTINGS" ]; then
    install -d -m 755 "$(dirname "$SETTINGS")"
    (umask 077; printf '# Settings for Kinoko. After a change: systemctl restart kinoko\n' > "$SETTINGS")
    if [ -f "$UNIT" ]; then
      # Environment=A=1 "B=two words" -> one per line, quotes removed.
      local pair
      while IFS= read -r pair; do
        [[ "$pair" != [A-Za-z_]*=* ]] || set_setting "${pair%%=*}" "${pair#*=}"
      done < <(sed -n 's/^Environment=//p' "$UNIT" | xargs -r -n 1 printf '%s\n')
    fi
  fi
  [ -n "$(get_setting KINOKO_DATA)" ] || set_setting KINOKO_DATA "$DATA"
  [ -n "$(get_setting NODE_ENV)" ] || set_setting NODE_ENV production
  # Only a port asked for right now replaces the one in use.
  if [ -n "$PORT" ]; then set_setting KINOKO_PORT "$PORT"
  elif [ -z "$(get_setting KINOKO_PORT)" ]; then set_setting KINOKO_PORT 8096; fi
  PORT="$(get_setting KINOKO_PORT)"
  DATA="$(get_setting KINOKO_DATA)"
}
# --- end of settings ---

say() { printf '\033[1;35m▸\033[0m %s\n' "$*"; }
# The repository address with the token for a private fork, if one was given.
REPO_AUTH="$REPO"
[ -z "$TOKEN" ] || REPO_AUTH="${REPO/https:\/\//https://x-access-token:$TOKEN@}"
# Where the root helper is installed from. It must never be a file the kinoko
# user can write (that user may run the helper as root), so it is not taken
# from $DIR once that belongs to kinoko.
HELPER_SRC=""
[ "$(id -u)" -eq 0 ] || { echo "Voer dit script uit als root."; exit 1; }
command -v apt-get >/dev/null || { echo "Dit script ondersteunt alleen Debian en Ubuntu."; exit 1; }

say "Pakketten installeren (ffmpeg, git, videodrivers)…"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq curl ca-certificates git ffmpeg sudo gnupg >/dev/null
# Hardware transcoding drivers; harmless when there is no GPU. Names differ per release.
for pkg in vainfo intel-media-va-driver-non-free intel-media-va-driver mesa-va-drivers; do
  apt-get install -y -qq "$pkg" >/dev/null 2>&1 || true
done

if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  say "Node.js 22 installeren…"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi

prepare_settings

say "Gebruiker en mappen aanmaken…"
id kinoko >/dev/null 2>&1 || useradd --system --home-dir "$DATA" --shell /usr/sbin/nologin kinoko
for grp in video render; do getent group "$grp" >/dev/null && usermod -aG "$grp" kinoko; done
mkdir -p "$DATA"
chown -R kinoko:kinoko "$DATA"

if [ -n "$SRC" ] && [ "$SRC" != "$DIR" ]; then
  say "Kinoko kopiëren vanuit $SRC…"
  mkdir -p "$DIR"
  # Replace the code, keep nothing stale; user data lives in $DATA, not here.
  find "$DIR" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
  cp -a "$SRC/." "$DIR/"
  rm -rf "$DIR/server/node_modules" "$DIR/data"
  [ -d "$DIR/.git" ] && git -C "$DIR" -c safe.directory="$DIR" remote set-url origin "$REPO" || true
  HELPER_SRC="$SRC/install/kinoko-helper"
elif [ -d "$DIR/.git" ]; then
  say "Bestaande installatie bijwerken…"
  chown -R kinoko:kinoko "$DIR"
  sudo -u kinoko git -C "$DIR" pull --ff-only
  # This checkout has been writable by kinoko, so fetch the helper of the same
  # commit straight from the repository, into a directory only root can touch.
  SHA="$(sudo -u kinoko git -C "$DIR" rev-parse HEAD)"
  HELPER_TMP="$(mktemp -d)"
  if GIT_CONFIG_GLOBAL=/dev/null git init -q --bare "$HELPER_TMP/repo" \
    && GIT_CONFIG_GLOBAL=/dev/null git -C "$HELPER_TMP/repo" fetch -q --depth 1 "$REPO_AUTH" "$SHA" \
    && GIT_CONFIG_GLOBAL=/dev/null git -C "$HELPER_TMP/repo" show "$SHA:install/kinoko-helper" > "$HELPER_TMP/kinoko-helper"; then
    HELPER_SRC="$HELPER_TMP/kinoko-helper"
  else
    echo "De installatie in $DIR komt niet overeen met $REPO. Verwijder $DIR en voer dit script opnieuw uit (je gegevens in $DATA blijven staan)." >&2
    exit 1
  fi
else
  say "Kinoko ophalen van $REPO…"
  git clone --depth 1 "$REPO_AUTH" "$DIR"
  # Still owned by root here: keep a copy of the helper before kinoko gets the checkout.
  HELPER_TMP="$(mktemp -d)"
  cp "$DIR/install/kinoko-helper" "$HELPER_TMP/kinoko-helper"
  HELPER_SRC="$HELPER_TMP/kinoko-helper"
fi
chown -R kinoko:kinoko "$DIR"
chmod 750 "$DIR"
if [ -n "$TOKEN" ] && [ -d "$DIR/.git" ]; then
  # Stored in the checkout's git config, readable by the kinoko user only.
  sudo -u kinoko git -C "$DIR" remote set-url origin "$REPO_AUTH"
  chmod 600 "$DIR/.git/config"
fi

say "Afhankelijkheden installeren…"
(cd "$DIR/server" && sudo -u kinoko npm ci --omit=dev --no-audit --no-fund >/dev/null)

say "Beheerhulp en service instellen…"
# The helper and everything it trusts belong to root; kinoko can only run it.
install -o root -g root -m 755 "$HELPER_SRC" /usr/local/bin/kinoko-helper
[ -z "${HELPER_TMP:-}" ] || rm -rf "$HELPER_TMP"
# The address the helper fetches its own updates from (may hold a token: root only).
install -d -o root -g root -m 755 /etc/kinoko
(umask 077; printf '%s\n' "$REPO_AUTH" > /etc/kinoko/repo)
chown root:root /etc/kinoko/repo
chmod 600 /etc/kinoko/repo
cat > /etc/sudoers.d/kinoko <<SUDO
# The Kinoko server may run its root helper, and nothing else.
kinoko ALL=(root) NOPASSWD: /usr/local/bin/kinoko-helper
SUDO
chown root:root /etc/sudoers.d/kinoko
chmod 440 /etc/sudoers.d/kinoko
visudo -cf /etc/sudoers.d/kinoko >/dev/null

chown root:kinoko "$SETTINGS"
chmod 640 "$SETTINGS"
[ ! -f "$UNIT" ] || cp -p "$UNIT" "$UNIT.oud"
cat > "$UNIT" <<UNIT
# Written by install.sh. Settings belong in $SETTINGS; other changes in
# "systemctl edit kinoko". Both survive an update, changes in this file do not.
[Unit]
Description=Kinoko media server
After=network-online.target
Wants=network-online.target

[Service]
User=kinoko
Group=kinoko
WorkingDirectory=$DIR/server
EnvironmentFile=$SETTINGS
ExecStart=$(command -v node) src/index.js
Restart=on-failure
RestartSec=3
TimeoutStopSec=20

[Install]
WantedBy=multi-user.target
UNIT
if [ -f "$UNIT.oud" ] && cmp -s "$UNIT" "$UNIT.oud"; then rm -f "$UNIT.oud"
elif [ -f "$UNIT.oud" ]; then echo "    De vorige service staat in $UNIT.oud; je instellingen staan nu in $SETTINGS."; fi
systemctl daemon-reload
systemctl enable --now kinoko >/dev/null
systemctl restart kinoko

ip="$(hostname -I 2>/dev/null | awk '{print $1}')"
echo
say "Klaar. Open Kinoko in je browser om de installatie af te ronden:"
echo "    http://${ip:-<ip-adres>}:$PORT"
echo
echo "    Status:    systemctl status kinoko"
echo "    Instellingen: $SETTINGS"
echo "    Logboek:   journalctl -u kinoko -f"
echo "    Bijwerken: via Beheer → Overzicht → Kinoko bijwerken"
