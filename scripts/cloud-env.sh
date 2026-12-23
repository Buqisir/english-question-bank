#!/usr/bin/env bash
# The way to look at environment variables without printing a value (BUB-661).
#   scripts/cloud-env.sh names [text]          names only, hidden secrets included
#   scripts/cloud-env.sh run NAME... -- cmd    gives those secrets to this one command
set +x # bash -x would print the values
set -euo pipefail
dir="$HOME/.config/eqb-secrets"

case "${1:-}" in
  names)
    { compgen -e; [ ! -d "$dir" ] || ls "$dir"; } | sort -u | { grep -iF -- "${2:-}" || true; }
    ;;
  run)
    shift
    while [ $# -gt 0 ] && [ "$1" != -- ]; do
      if [ -z "${!1:-}" ]; then
        [ -r "$dir/$1" ] || { echo "$1 is not set on this machine" >&2; exit 1; }
        export "$1=$(cat "$dir/$1")"
      fi
      shift
    done
    [ $# -gt 1 ] || { echo 'usage: cloud-env.sh run NAME... -- command' >&2; exit 2; }
    shift
    # Without BASH_ENV, or a bash script run here would hide them again.
    unset BASH_ENV
    exec "$@"
    ;;
  *) sed -n '2,4p' "$0" >&2; exit 2 ;;
esac
