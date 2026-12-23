#!/bin/bash
# BUB-532 (2026-12-17 22:21 PT incident): during a soft publish the eqb cgroup
# sat at MemoryHigh for minutes. The kernel throttled every task
# (memory.pressure full avg10 96 %), MemoryMax was never reached, so nothing
# was OOM-killed and the API timed out until a manual restart.
#
# This watchdog is started by ExecStartPost of eqb.service as the eqb user and
# lives in the unit's own cgroup, so every stop/restart of eqb kills it too.
# It only reads memory.pressure and the main process's /proc stat, using shell
# builtins between checks (no fork, so no new memory charges while the cgroup is
# throttled). When "full" avg60 stays at or above the threshold and the Node main
# thread is stuck in D state for STREAK consecutive checks, it logs one JSON line and
# SIGKILLs the main Node process; Restart=always brings eqb back, and promotion
# reconciliation handles any publication that was in flight.
#
#   eqb-pressure-watchdog.sh start <MAINPID>   detach a watcher and return at once
#   eqb-pressure-watchdog.sh run <MAINPID>     watch in the foreground (tests)
#
# Tuning (unit environment, e.g. a systemd drop-in; /opt/eqb/shared/.env is read
# by Node only, not by this script): EQB_PRESSURE_WATCHDOG=off disables it;
# EQB_PRESSURE_WATCHDOG_FILE, _INTERVAL (s, default 60), _THRESHOLD (% full
# avg60, default 50), _STREAK (default 3); _STAT overrides /proc/<pid>/stat and
# _TRACE=1 logs every check (tests).
set -u

mode=${1:-}
main_pid=${2:-}
[[ ${EQB_PRESSURE_WATCHDOG:-on} == off ]] && exit 0
[[ $main_pid =~ ^[1-9][0-9]*$ ]] || { echo "eqb-pressure-watchdog: bad MAINPID '$main_pid'" >&2; exit 0; }

pressure_file() {
  if [[ -n ${EQB_PRESSURE_WATCHDOG_FILE:-} ]]; then printf '%s' "$EQB_PRESSURE_WATCHDOG_FILE"; return; fi
  # The unit's cgroup, read from the main process: with Delegate=/DelegateSubgroup= (BUB-553) the
  # main process sits in eqb.service/main and this ExecStartPost watcher in another subgroup, so
  # neither /proc/self nor the main leaf alone is the whole unit. Strip the delegated subgroup.
  local line cgroup
  while IFS= read -r line; do
    [[ $line == 0::* ]] && { cgroup=${line#0::}; break; }
  done < "${EQB_PRESSURE_WATCHDOG_PROC:-/proc}/$main_pid/cgroup"
  [[ -n ${cgroup:-} ]] || return
  [[ $cgroup == */eqb.service/* ]] && cgroup=${cgroup%%/eqb.service/*}/eqb.service
  printf '/sys/fs/cgroup%s/memory.pressure' "$cgroup"
}

case $mode in
  start)
    setsid "$BASH" "$0" run "$main_pid" < /dev/null &
    exit 0 ;;
  run) ;;
  pressure-file) pressure_file; echo; exit 0 ;;  # for scripts/verify-launch-deploy.mjs
  *) echo "usage: $0 start|run <MAINPID>" >&2; exit 0 ;;
esac

file=$(pressure_file)
interval=${EQB_PRESSURE_WATCHDOG_INTERVAL:-60}
threshold=${EQB_PRESSURE_WATCHDOG_THRESHOLD:-50}
streak_needed=${EQB_PRESSURE_WATCHDOG_STREAK:-3}
[[ -n $file && -r $file ]] || { echo "eqb-pressure-watchdog: no readable memory.pressure ($file)" >&2; exit 0; }

# A pipe nobody writes to: read -t on it is a builtin sleep.
exec {nap}<> <(:)
stat_file=${EQB_PRESSURE_WATCHDOG_STAT:-/proc/$main_pid/stat}
printf '{"ev":"memory-pressure-watchdog","action":"watching","pid":%s,"threshold":%s,"checks":%s,"intervalS":%s}\n' \
  "$main_pid" "$threshold" "$streak_needed" "$interval" >&2

# "full" pressure counts only non-idle tasks, so a stalled worker or Chromium can
# push it up while the API thread idles fine. Also require the Node main thread
# to be stuck: uninterruptible (D, where MemoryHigh throttling sleeps) in at
# least 2 of 5 samples 0.2 s apart.
main_stuck() {
  local i stat stuck=0
  for i in 1 2 3 4 5; do
    stat=
    IFS= read -r stat < "$stat_file" 2>/dev/null || return 1
    stat=${stat##*) }
    [[ ${stat:0:1} == D ]] && stuck=$((stuck + 1))
    (( i < 5 )) && { read -r -t 0.2 -u "$nap" _ || true; }
  done
  (( stuck >= 2 ))
}

streak=0
while kill -0 "$main_pid" 2>/dev/null; do
  read -r -t "$interval" -u "$nap" _ || true
  avg60=
  while IFS= read -r line; do
    if [[ $line == full* && $line =~ avg60=([0-9]+) ]]; then avg60=${BASH_REMATCH[1]}; fi
  done < "$file"
  [[ -n $avg60 ]] || continue
  if (( avg60 >= threshold )) && main_stuck; then streak=$((streak + 1)); else streak=0; fi
  # Tests follow the checks by this line instead of by wall-clock windows (builtin printf, no fork).
  [[ ${EQB_PRESSURE_WATCHDOG_TRACE:-} == 1 ]] && printf '{"ev":"memory-pressure-watchdog","action":"check","fullAvg60":%s,"streak":%s}\n' "$avg60" "$streak" >&2
  if (( streak >= streak_needed )); then
    kill -0 "$main_pid" 2>/dev/null || exit 0
    printf '{"ev":"memory-pressure-watchdog","action":"kill-main","pid":%s,"fullAvg60":%s,"threshold":%s,"checks":%s,"intervalS":%s}\n' \
      "$main_pid" "$avg60" "$threshold" "$streak" "$interval" >&2
    kill -KILL "$main_pid" 2>/dev/null
    exit 0
  fi
done
exit 0
