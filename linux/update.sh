#!/usr/bin/env bash
# Updates Dock5 when the panel asks for it. systemd runs this as root; nothing
# the panel writes is read, so all it can ever do is install the latest Dock5.
set -euo pipefail
exec > /opt/dock5/update.log 2>&1
chmod 644 /opt/dock5/update.log

repo=$(cat /etc/dock5/repo)
echo "Update started $(date)"
export DEBIAN_FRONTEND=noninteractive
# Published releases only, so unfinished work never installs itself.
tag=$(curl -fsSL -H "User-Agent: Dock5" https://api.github.com/repos/TenTypeeek/Dock5/releases/latest \
  | sed -n 's/.*"tag_name": *"\(v\{0,1\}[0-9]*\.[0-9]*\.[0-9]*\)".*/\1/p' | head -n 1)
[[ -n $tag ]] || { echo "No release to update to."; exit 1; }
echo "Installing $tag"
git -C "$repo" fetch --depth 1 origin "refs/tags/$tag"
git -C "$repo" checkout -q -f --detach FETCH_HEAD
bash "$repo/linux/install.sh" </dev/null
echo "Update finished $(date)"
