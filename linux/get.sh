#!/usr/bin/env bash
# Downloads Dock5 from GitHub and installs or updates it on Ubuntu:
#   curl -fsSL https://raw.githubusercontent.com/TenTypeeek/Better-XAMPP/main/linux/get.sh | sudo bash
set -euo pipefail

# Wrapped in a function so a half-downloaded script runs nothing.
main() {
  if [[ $EUID -ne 0 ]]; then
    echo "Run this with sudo." >&2
    exit 1
  fi
  local src=/opt/dock5-src
  apt-get update </dev/null
  apt-get install -y git ca-certificates </dev/null
  if [[ -d $src/.git ]]; then
    git -C "$src" pull --ff-only
  else
    git clone --depth 1 https://github.com/TenTypeeek/Better-XAMPP.git "$src"
  fi
  bash "$src/linux/install.sh" </dev/null
}

main
