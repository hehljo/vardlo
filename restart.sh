#!/bin/bash
# Neustart des Dashboards.
#
# NICHT nach dem Prozessnamen suchen: Node heisst im Kernel je nach
# Startweg `node` ODER `MainThread` (gemessen am 29.08.2026 — `pgrep -x
# node` fand den laufenden Server nicht, und der alte Prozess lief mit
# altem Code weiter, waehrend die API "200" meldete). Verlaesslich ist
# die Kommandozeile in /proc/<pid>/cmdline.
#
# Und der Suchlauf muss die AUFRUFENDE Shell ausnehmen: passt das Muster
# auch auf deren Kommandozeile, beendet das Skript den eigenen Aufrufer.
ME=$$
for p in /proc/[0-9]*; do
  pid=${p#/proc/}
  [ "$pid" = "$ME" ] && continue
  grep -qa "server/index\.mjs" "$p/cmdline" 2>/dev/null || continue
  grep -qa "^node" "$p/cmdline" 2>/dev/null || continue
  kill "$pid" 2>/dev/null
done
sleep 2
cd /root/vps-dashboard
setsid nohup node server/index.mjs > /tmp/serverwacht.log 2>&1 < /dev/null &
sleep 4
curl -s -o /dev/null -w "server=%{http_code}\n" http://127.0.0.1:8899/api/setup-state
