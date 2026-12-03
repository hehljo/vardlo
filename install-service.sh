#!/bin/bash
set -e
# Von Hand gestartete Instanzen beenden, sonst kollidiert der Dienst am
# Port. Suche über /proc/<pid>/cmdline, NICHT über den Prozessnamen:
# Node heisst je nach Startweg `node` oder `MainThread`.
ME=$$
for p in /proc/[0-9]*; do
  pid=${p#/proc/}
  [ "$pid" = "$ME" ] && continue
  grep -qa "server/index\.mjs" "$p/cmdline" 2>/dev/null || continue
  grep -qa "^node" "$p/cmdline" 2>/dev/null || continue
  kill "$pid" 2>/dev/null
done
sleep 2
install -m 644 /root/vps-dashboard/serverwacht.service /etc/systemd/system/serverwacht.service
systemctl daemon-reload
systemctl enable serverwacht
systemctl restart serverwacht
sleep 4
systemctl is-active serverwacht
