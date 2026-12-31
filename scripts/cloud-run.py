#!/usr/bin/env python3
"""Run a command the way CI runners do, inside a cloud session container.

  python3 scripts/cloud-run.py node scripts/verify-a3-imposition.mjs

Two things differ from a GitHub runner and turned good checks red (2026-12-22):
- PID 1 there collects dead orphans only every second or two. Until then a killed process
  group still "exists", so cleanup checks report survivors (verify-a3-cleanup). This process
  adopts orphans of everything below it (PR_SET_CHILD_SUBREAPER) and collects them at once.
- No UTF-8 locale is set, and Chromium then saves a Chinese file name as "download"
  (smoke-c8-my-space).
ship-main enters it by itself (scripts/lib/cloudCheckRuntime.mjs).
"""
import ctypes
import os
import signal
import sys

PR_SET_PDEATHSIG = 1
PR_SET_CHILD_SUBREAPER = 36

if len(sys.argv) < 2:
    sys.exit('Usage: cloud-run.py <command> [args...]')
prctl = ctypes.CDLL(None, use_errno=True).prctl
if prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
    print('cloud-run: cannot adopt orphans; cleanup checks may misreport survivors', file=sys.stderr)

# Python 3.7+ already sets LC_CTYPE=C.UTF-8 when no locale is given; this covers an explicit C.
env = dict(os.environ, EQB_CLOUD_RUN='1')
if 'utf' not in (env.get('LC_ALL') or env.get('LC_CTYPE') or env.get('LANG') or '').lower():
    env['LC_ALL'] = 'C.UTF-8'

# Block the signals until the handlers know the child, so an early Ctrl-C is not lost.
forwarded = {signal.SIGINT, signal.SIGTERM, signal.SIGHUP}
signal.pthread_sigmask(signal.SIG_BLOCK, forwarded)
wrapper = os.getpid()
child = os.fork()
if child == 0:
    # kill -9 on this wrapper must stop the command too: a ship-main left behind could still push.
    prctl(PR_SET_PDEATHSIG, signal.SIGKILL, 0, 0, 0)
    if os.getppid() != wrapper:
        os._exit(137)
    signal.pthread_sigmask(signal.SIG_UNBLOCK, forwarded)
    # Python ignores these two; the command must not inherit that.
    signal.signal(signal.SIGPIPE, signal.SIG_DFL)
    signal.signal(signal.SIGXFSZ, signal.SIG_DFL)
    signal.signal(signal.SIGINT, signal.SIG_DFL)
    try:
        os.execvpe(sys.argv[1], sys.argv[1:], env)
    except OSError as error:
        print(f'cloud-run: {sys.argv[1]}: {error.strerror}', file=sys.stderr)
        os._exit(127)


def forward(number, _frame):
    try:
        os.kill(child, number)
    except ProcessLookupError:
        pass


for number in forwarded:
    signal.signal(number, forward)
signal.pthread_sigmask(signal.SIG_UNBLOCK, forwarded)
while True:
    pid, status = os.wait()
    if pid == child:
        code = os.waitstatus_to_exitcode(status)
        os._exit(code if code >= 0 else 128 - code)
