#!/bin/bash
# Waits for the runner to calm down after a simulator's first boot, which keeps it busy for a
# few minutes more: tests started in that time have stalled. Three minutes at most.
# Usage: scripts/settle.sh [load to wait for, default 3]
want="${1:-3}"
for _ in $(seq 1 18); do
  load="$(sysctl -n vm.loadavg | awk '{print $2}')"
  if awk -v l="$load" -v w="$want" 'BEGIN { exit !(l < w) }'; then break; fi
  sleep 10
done
echo "load $(sysctl -n vm.loadavg), $(sysctl -n hw.ncpu) cores, $(( $(sysctl -n hw.memsize) / 1073741824 )) GB"
