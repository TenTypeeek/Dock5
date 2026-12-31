#!/usr/bin/env bash
# Writes the HTTPS front end (Caddy) for Dock5 and its txAdmin ports.
# install.sh runs it once; systemd runs it again whenever the ports change.
set -euo pipefail

env_file=/etc/dock5/web.env
ports_file=/var/lib/dock5/data/web_ports
caddyfile=/etc/caddy/Caddyfile
# txAdmin on port P is offered over HTTPS on P + offset.
offset=20000

[[ -f $env_file ]] || exit 0
SITE=""
TLS=""
# shellcheck disable=SC1090
. "$env_file"
# Only a plain host name or IPv4 address may reach the config.
[[ $SITE =~ ^[A-Za-z0-9.-]+$ ]] || { echo "Bad SITE in $env_file" >&2; exit 1; }

tls_line=""
[[ $TLS == internal ]] && tls_line="    tls internal"

# The ports file is written by the unprivileged service, so only numbers are taken from it.
ports=$(head -c 2000 "$ports_file" 2>/dev/null | grep -E '^[0-9]{4,5}$' | sort -un | head -n 50 || true)

{
  echo "# Written by Dock5 (linux/web.sh). Changes here are overwritten."
  # Browsers send no server name for a bare IP address, so Caddy is told which one to use.
  if [[ $TLS == internal ]]; then
    printf '{\n    default_sni %s\n}\n' "$SITE"
  fi
  printf '\nhttps://%s {\n%s\n    reverse_proxy 127.0.0.1:4500\n}\n' "$SITE" "$tls_line"
  for port in $ports; do
    if (( port >= 1024 && port + offset <= 65535 )); then
      printf '\nhttps://%s:%d {\n%s\n    reverse_proxy 127.0.0.1:%d\n}\n' "$SITE" "$((port + offset))" "$tls_line" "$port"
    fi
  done
} > "$caddyfile.new"
chmod 644 "$caddyfile.new"

if ! caddy validate --config "$caddyfile.new" --adapter caddyfile >/dev/null 2>&1; then
  echo "The new Caddy config is not valid; keeping the old one." >&2
  rm -f "$caddyfile.new"
  exit 1
fi
mv "$caddyfile.new" "$caddyfile"
systemctl reload caddy 2>/dev/null || systemctl restart caddy
