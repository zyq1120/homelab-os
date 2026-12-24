#!/bin/sh
# Remove HomeLab OS R5C trial. Keeps data dir unless --purge.
set -e
APP=/mnt/mmc0-1/apps/hl-home
/etc/init.d/homelab-agent stop 2>/dev/null || true
/etc/init.d/homelab-agent disable 2>/dev/null || true
/etc/init.d/homelab-guardian stop 2>/dev/null || true
/etc/init.d/homelab-guardian disable 2>/dev/null || true
rm -f /etc/init.d/homelab-agent /etc/init.d/homelab-guardian
rm -f /usr/local/bin/homelab-agent /usr/local/bin/homelab-guard
rm -rf /etc/homelab-safeops
if [ "$1" = "--purge" ]; then rm -rf "$APP"; echo "Purged $APP"; else echo "Kept data at $APP (use --purge to delete)"; fi
echo "Uninstalled."
