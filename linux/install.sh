#!/usr/bin/env bash
# Installs or updates the Dock5 web panel on Ubuntu 24.04 or newer.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "Run this with sudo: sudo bash linux/install.sh" >&2
  exit 1
fi
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

apt-get update
apt-get install -y build-essential curl unzip xz-utils mariadb-server mariadb-client

if ! command -v cargo >/dev/null; then
  apt-get install -y rustup
fi
if command -v rustup >/dev/null; then
  rustup default stable
fi

# Without link-time optimisation the build also fits on a small VPS.
CARGO_PROFILE_RELEASE_LTO=false cargo build --release -p dock5-server --manifest-path "$repo/Cargo.toml"

if ! id dock5 >/dev/null 2>&1; then
  useradd --system --create-home --home-dir /var/lib/dock5 --shell /usr/sbin/nologin dock5
fi
install -d -o dock5 -g dock5 -m 750 /var/lib/dock5
# dock5 controls its home folder, so root never acts inside it: a link planted there
# would otherwise hand dock5 whatever it points at.
runuser -u dock5 -- install -d -m 750 /var/lib/dock5/data
# Root's own folder, whatever it was before: the script in it runs as root.
install -d -o root -g root -m 755 /opt/dock5
install -d -o dock5 -g dock5 -m 750 /opt/dock5/servers

# Ubuntu confines MariaDB with AppArmor. Let it use Dock5's data folder, and nothing more.
if [[ -f /etc/apparmor.d/mariadbd ]]; then
  install -d /etc/apparmor.d/local
  if ! grep -qs '/var/lib/dock5/data/' /etc/apparmor.d/local/mariadbd; then
    printf '/var/lib/dock5/data/ r,\n/var/lib/dock5/data/** rwk,\n' >> /etc/apparmor.d/local/mariadbd
  fi
  apparmor_parser -r /etc/apparmor.d/mariadbd
fi
# How the panel is reached. A choice made once is kept by later updates.
#   DOCK5_DOMAIN=panel.example.com   HTTPS on your domain (needed for passkeys)
#   DOCK5_IP=203.0.113.7             HTTPS on this address instead of the detected one
#   DOCK5_LOCAL=1                    no open ports; reach it through an SSH tunnel
install -d -m 755 /etc/dock5
mode=https
if [[ ${DOCK5_LOCAL:-} == 1 ]]; then
  mode=local
elif [[ -n ${DOCK5_DOMAIN:-} ]]; then
  SITE=$DOCK5_DOMAIN TLS=""
elif [[ -n ${DOCK5_IP:-} ]]; then
  SITE=$DOCK5_IP TLS=internal
elif [[ -f /etc/dock5/web.env ]]; then
  SITE="" TLS=""
  . /etc/dock5/web.env
elif [[ -f /etc/dock5/local ]]; then
  mode=local
else
  SITE=$(ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p') TLS=internal
  [[ -n $SITE ]] || mode=local
fi
if [[ $mode == https && ! ${SITE:-} =~ ^[A-Za-z0-9.-]+$ ]]; then
  echo "That is not a domain name or IP address: ${SITE:-}" >&2
  exit 1
fi
if [[ $mode == https ]]; then
  # Never take over a web server that is already in use here.
  if ss -ltnH '( sport = :443 )' | grep -q . && ! systemctl is-active --quiet caddy; then
    echo "Port 443 is already in use, so Dock5 stays on localhost. Free it and run this again." >&2
    mode=local
  elif [[ -f /etc/caddy/Caddyfile ]] && ! grep -q -e 'Written by Dock5' -e '/usr/share/caddy' /etc/caddy/Caddyfile; then
    echo "Caddy already has its own config, so Dock5 leaves it alone and stays on localhost." >&2
    mode=local
  fi
fi

systemctl stop dock5 2>/dev/null || true
install -m 755 "$repo/target/release/dock5-server" /opt/dock5/dock5-server
install -m 644 "$repo/linux/dock5.service" /etc/systemd/system/dock5.service
if [[ $mode == https ]]; then
  apt-get install -y caddy
  rm -f /etc/dock5/local
  printf 'SITE=%s\nTLS=%s\n' "$SITE" "${TLS:-}" > /etc/dock5/web.env
  printf 'DOCK5_ORIGIN=https://%s\nDOCK5_TXADMIN_OFFSET=20000\n' "$SITE" > /etc/dock5/panel.env
  install -m 755 "$repo/linux/web.sh" /opt/dock5/web.sh
  install -m 644 "$repo/linux/dock5-web.path" "$repo/linux/dock5-web.service" /etc/systemd/system/
else
  systemctl disable --now dock5-web.path 2>/dev/null || true
  if grep -qs 'Written by Dock5' /etc/caddy/Caddyfile; then
    systemctl disable --now caddy 2>/dev/null || true
  fi
  rm -f /etc/dock5/web.env /etc/dock5/panel.env
  touch /etc/dock5/local
fi
systemctl daemon-reload
systemctl enable --now dock5

# The update button in the panel. Only for a copy that root owns: root will run it.
if [[ -d $repo/.git && $(stat -c %u "$repo") == 0 ]]; then
  printf '%s\n' "$repo" > /etc/dock5/repo
  git -C "$repo" rev-parse HEAD > /opt/dock5/version
  chmod 644 /opt/dock5/version
  install -m 755 "$repo/linux/update.sh" /opt/dock5/update.sh
  install -m 644 "$repo/linux/dock5-update.path" "$repo/linux/dock5-update.service" /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --now dock5-update.path
fi

for _ in $(seq 30); do
  [[ -s /var/lib/dock5/data/token ]] && break
  sleep 1
done
if [[ ! -s /var/lib/dock5/data/token ]]; then
  echo "Dock5 did not start. See: journalctl -u dock5" >&2
  exit 1
fi

if [[ $mode == https ]]; then
  systemctl enable --now dock5-web.path caddy
  /opt/dock5/web.sh
  # Open the panel and txAdmin's HTTPS ports if this server's firewall is on.
  if command -v ufw >/dev/null && ufw status | grep -q '^Status: active'; then
    ufw allow 80/tcp
    ufw allow 443/tcp
    ufw allow 60200:61000/tcp
  fi
fi

echo
if [[ $mode == https ]]; then
  echo "Dock5 is running at:  https://$SITE"
  if [[ ${TLS:-} == internal ]]; then
    echo "Your browser warns about the certificate the first time, because it is self-made."
    echo "For a trusted one, and for passkeys, point a domain here and run again with DOCK5_DOMAIN=your.domain"
  fi
  echo "If it does not load, open ports 443 and 60200-61000 at your hosting provider or router."
else
  echo "Dock5 only listens on this server. On your own PC run:"
  echo "    ssh -L 4500:127.0.0.1:4500 YOUR_USER@YOUR_SERVER_IP"
  echo "then open http://localhost:4500"
fi
if [[ ! -s /var/lib/dock5/data/accounts.json ]]; then
  echo
  echo "Setup key, to create the owner account (keep it private):"
  echo "    $(cat /var/lib/dock5/data/token)"
fi
cat <<DONE

New servers are created in /opt/dock5/servers.
Players need each server's game port open (TCP and UDP); Dock5 shows the commands.
Files are reachable over SFTP on port 2022, from this server only until you allow more on the Files page.
Forgot the owner password: delete /var/lib/dock5/data/accounts.json, restart dock5, and set up again.
DONE
