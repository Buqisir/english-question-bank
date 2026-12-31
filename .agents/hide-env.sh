# Sourced by every bash command of a cloud session (BASH_ENV in the cloud environment settings).
# Moves the five secrets below out of the environment into files only this user can read, so that no
# `env | grep`, `set` or os.environ under a bash command prints them into a session transcript (BUB-661).
# Other variables, processes not started by bash and /proc/<pid>/environ are not covered.
# A changed value in the settings replaces the file at the next command; a deleted one leaves it behind.
# Readers: scripts/lib/cloudEnv.mjs, scripts/import-pipeline/drive-inbox.py, scripts/cloud-env.sh.
# Never print here, and never fail: this runs before every command. Tracing goes off first, because
# `bash -x` would write the values out.
case $- in *x*) set +x; _eqb_trace=1 ;; esac
for _eqb_name in EQB_DRIVE_SA_JSON_B64 TENCENTCLOUD_SECRET_ID TENCENTCLOUD_SECRET_KEY \
  EQBANK_AGENT_CLOUD_PASSWORD QUESTION_BANK_IMPORT_OPS_AGENT_PASSWORD; do
  [ -n "${!_eqb_name:-}" ] && [ -n "${HOME:-}" ] || continue
  if (
    umask 077
    dir="$HOME/.config/eqb-secrets"
    [ "$(cat "$dir/$_eqb_name")" = "${!_eqb_name}" ] && exit 0
    mkdir -p "$dir" && printf '%s' "${!_eqb_name}" > "$dir/.$_eqb_name.$BASHPID" \
      && mv -f "$dir/.$_eqb_name.$BASHPID" "$dir/$_eqb_name"
  ) >/dev/null 2>&1; then
    unset "$_eqb_name"
  fi
done
unset _eqb_name
if [ -n "${_eqb_trace:-}" ]; then unset _eqb_trace; set -x; fi
