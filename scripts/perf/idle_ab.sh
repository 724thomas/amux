#!/usr/bin/env bash
# Measures one idle-cost trial amux (set up by scripts/perf/e2e-idle.ts) that
# was launched separately (see the launch line in the memory notes): waits
# until it is set up and settled, measures the CPU of its app and WebKit
# processes, prints what the page reported, and stops it again (only its
# own session, by its leader's PID) together with the collector.
# Usage: bash scripts/perf/idle_ab.sh <label> <leader pid> <collector pid>
set -u
cd "$(dirname "$0")/../.."
label=$1
leader=$2
collector=$3
log=target/perf/e2e/idle-$label.log

for _ in $(seq 1 180); do grep -q '"msg":"ready"' "$log" && break; sleep 1; done
grep -q '"msg":"ready"' "$log" || echo "NOT READY"
sleep 15
app=$(ps -C amux-app -o pid=,sid= | awk -v s="$leader" '$2==s {print $1}' | head -1)
web=$(ps -C WebKitWebProcess -o pid=,ppid= | awk -v a="$app" '$2==a {print $1}' | head -1)
echo "label=$label trial amux-app=$app WebKitWebProcess=$web"
python3 -I scripts/perf/cpu_pids.py 30 "$app" "$web"
echo "--- WebKit threads (5s)"
top -H -b -d 5 -n 2 -p "$web" -w 200 | awk '/^top -/{n++} n==2' | sed -n '8,11p' | awk '{printf "%6s%%  %s %s\n", $9, $12, $13}'
echo "--- page reports (idle phase)"
grep '"msg":"rate"' "$log" | grep '"phase":"idle"' | tail -3 | cut -c1-700

kill -- -"$leader" 2>/dev/null
kill "$collector" 2>/dev/null
sleep 2
echo "after stop: amux-app processes: $(ps -C amux-app -o pid= | tr '\n' ' ')"
