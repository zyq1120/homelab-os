#!/bin/sh
# HomeLab OS R5C trial install. Does not touch PPPoE/firewall/OpenClash rules/existing pages.
set -e
APP=/mnt/mmc0-1/apps/hl-home
SRC=$(cd "$(dirname "$0")" && pwd)
[ "$(uname -m)" = aarch64 ] || { echo "ARM64 only"; exit 1; }
grep -q ' /mnt/mmc0-1 ' /proc/mounts || { echo "SD card not mounted at /mnt/mmc0-1"; exit 1; }
mkdir -p "$APP/dist" /usr/local/bin
cp "$SRC/bin/homelab-agent-arm64" /usr/local/bin/homelab-agent
cp "$SRC/bin/homelab-agent-arm64" /usr/local/bin/homelab-guard
chmod 755 /usr/local/bin/homelab-agent /usr/local/bin/homelab-guard
cp -r "$SRC/dist/." "$APP/dist/"
[ -f "$APP/site.json" ] || cp "$SRC/site.r5c.json" "$APP/site.json"
chmod 600 "$APP/site.json"
# Mihomo secret from existing OpenClash config, never printed
if [ ! -f "$APP/agent.env" ]; then
  SEC=$(sed -n 's/^secret:[[:space:]]*//p' /etc/openclash/hk-rule.yaml | head -1 | tr -d '"'"'"' ')
  if [ -n "$SEC" ]; then
    umask 077; printf 'MIHOMO_SECRET=%s\n' "$SEC" > "$APP/agent.env"; chmod 600 "$APP/agent.env"
  fi
  unset SEC
fi
cp "$SRC/deploy/homelab-agent.init" /etc/init.d/homelab-agent
cp "$SRC/deploy/homelab-guardian.init" /etc/init.d/homelab-guardian
chmod +x /etc/init.d/homelab-agent /etc/init.d/homelab-guardian
/etc/init.d/homelab-guardian enable; /etc/init.d/homelab-guardian restart || true
/etc/init.d/homelab-agent enable; /etc/init.d/homelab-agent restart
sleep 3
curl -fsS http://127.0.0.1:4180/api/v1/health && echo
echo "Installed. Open http://192.168.6.1:4180 (LAN/Tailscale only; WAN rejected by fw4)"
echo "If auth locked, set password in your own terminal:"
echo "  ssh root@192.168.6.1"
echo "  printf %s \"YOUR_PASSWORD\" | /usr/local/bin/homelab-agent --init-auth -out $APP/auth.json && /etc/init.d/homelab-agent restart"
