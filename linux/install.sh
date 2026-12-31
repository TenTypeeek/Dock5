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
install -d -o dock5 -g dock5 -m 750 /var/lib/dock5 /var/lib/dock5/data
install -d /opt/dock5
install -d -o dock5 -g dock5 -m 750 /opt/dock5/servers

# Ubuntu confines MariaDB with AppArmor. Let it use Dock5's data folder, and nothing more.
if [[ -f /etc/apparmor.d/mariadbd ]]; then
  install -d /etc/apparmor.d/local
  if ! grep -qs '/var/lib/dock5/data/' /etc/apparmor.d/local/mariadbd; then
    printf '/var/lib/dock5/data/ r,\n/var/lib/dock5/data/** rwk,\n' >> /etc/apparmor.d/local/mariadbd
  fi
  apparmor_parser -r /etc/apparmor.d/mariadbd
fi
systemctl stop dock5 2>/dev/null || true
install -m 755 "$repo/target/release/dock5-server" /opt/dock5/dock5-server
install -m 644 "$repo/linux/dock5.service" /etc/systemd/system/dock5.service
systemctl daemon-reload
systemctl enable --now dock5

for _ in $(seq 30); do
  [[ -s /var/lib/dock5/data/token ]] && break
  sleep 1
done
if [[ ! -s /var/lib/dock5/data/token ]]; then
  echo "Dock5 did not start. See: journalctl -u dock5" >&2
  exit 1
fi

cat <<DONE

Dock5 is running. It only listens on this server, so reach it through SSH.

1. On your own PC, run:   ssh -L 4500:127.0.0.1:4500 -L 40120:127.0.0.1:40120 -L 40121:127.0.0.1:40121 YOUR_USER@YOUR_SERVER_IP
2. Keep that open and go to http://localhost:4500
3. Sign in with this token (it gives full control, keep it private):

   $(cat /var/lib/dock5/data/token)

New servers are created in /opt/dock5/servers.
The first uses port 30120 for players and 40120 for txAdmin, the next 30121 and 40121, and so on.
To open txAdmin through SSH, add for example:  -L 40120:127.0.0.1:40120
Players need the game port open (TCP and UDP). Keep txAdmin ports closed in your firewall.
Files are reachable over SFTP on port 2022, from this server only until you allow more on the Files page.
DONE
