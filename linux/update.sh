#!/usr/bin/env bash
# Updates Dock5 when the panel asks for it. systemd runs this as root; nothing
# the panel writes is read, so all it can ever do is install a published Dock5:
# the latest release, or the newest pre-release if the flag file is there.
set -euo pipefail
exec > /opt/dock5/update.log 2>&1
chmod 644 /opt/dock5/update.log

repo=$(cat /etc/dock5/repo)
echo "Update started $(date)"
export DEBIAN_FRONTEND=noninteractive
# Published releases only, so unfinished work never installs itself.
flag=/var/lib/dock5/data/update_prerelease
query=releases/latest
if [[ -e $flag ]]; then
  rm -f "$flag"
  query='releases?per_page=20'
fi
tag=$(curl -fsSL -H "User-Agent: Dock5" "https://api.github.com/repos/TenTypeeek/Dock5/$query" \
  | grep -oE '"tag_name": *"v?[0-9]+\.[0-9]+\.[0-9]+"' | cut -d '"' -f 4 \
  | sed 's/^v\(.*\)/\1 v\1/; t; s/.*/& &/' | sort -V -k1,1 | tail -n 1 | cut -d ' ' -f 2 || true)
[[ -n $tag ]] || { echo "No release to update to."; exit 1; }
echo "Installing $tag"
git -C "$repo" fetch --depth 1 origin "refs/tags/$tag"
git -C "$repo" checkout -q -f --detach FETCH_HEAD
bash "$repo/linux/install.sh" </dev/null
echo "Update finished $(date)"
