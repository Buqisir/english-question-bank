#!/usr/bin/env bash
# Daily off-site backup to Cloudflare R2 (S3-compatible, via rclone).
#
# Scope (plan.md PM #6): all sqlite dbs (question-bank.sqlite +
# user-data.sqlite + import-ops.sqlite, plus the otter dictionary index when present) + app/public/paper-assets/ (incl.
# versions/) + data/user-space/files/ + data/import-ops/files/ + the local
# private blob root (immutable objects shared by Review/publication). A backup is a
# read-only off-site snapshot, so
# user-data.sqlite IS in scope here — this is the opposite of the
# pull-run-push (Slice 4) rule that never touches user-data.
#
# SQLite dbs are never `cp`'d live: each is snapshotted online via
# `sqlite3 "$src" ".backup '$snap'"`, then gated on
# `PRAGMA integrity_check` == 'ok' before anything is pushed. A corrupt
# snapshot aborts the whole run rather than getting pushed.
#
# Push uses rclone `copy` (never `sync`, SW-1), which leaves destination-only
# objects intact. Immutable files share a fixed prefix across dated snapshots.
# Retention/pruning of old dated prefixes is a separate, explicitly-guarded
# step — never `sync`, never an unguarded `rm -rf`.
#
# Usage:
#   scripts/backup-to-r2.sh              # real run: snapshot + push + prune
#   scripts/backup-to-r2.sh --dry-run    # snapshot + integrity_check + print
#                                         # manifest only; passes --dry-run to
#                                         # rclone if installed; if rclone is
#                                         # absent, prints the plan and exits 0
#
# Env overrides (mirror server/api.mjs defaults so this can be pointed at a
# throwaway fixture without touching real data/):
#   QUESTION_BANK_DB              default: data/question-bank.sqlite
#   USER_DATA_DB                  default: data/user-data.sqlite
#   QUESTION_BANK_PAPER_ASSET_ROOT default: app/public/paper-assets
#   QUESTION_BANK_USER_SPACE_ROOT  default: data/user-space/files
#   QUESTION_BANK_IMPORT_OPS_DB    default: data/import-ops.sqlite
#   QUESTION_BANK_IMPORT_OPS_ROOT  default: data/import-ops/files
#   QUESTION_BANK_BLOB_ROOT        default: data/published-blobs (local store)
#   QUESTION_BANK_WORD_AUDIO_ROOT  default: data/word-audio (word recordings, BUB-785)
#   QUESTION_BANK_PAPER_STORAGE_UUID / QUESTION_BANK_PAPER_STORAGE_MOUNT
#                                  optional reviewed data-disk guard; never mounts
#   EQB_R2_REMOTE                 default: r2:eqb-backup (rclone remote:bucket)
#   EQB_R2_BWLIMIT                default: 1M (rclone bandwidth limit, 1 MiB/s)
#   EQB_SNAPSHOT_DIR               if set, snapshots are written there and NOT
#                                  cleaned up (lets a caller/verifier inspect
#                                  them); otherwise a mktemp -d dir is used and
#                                  cleaned up via trap.
#   EQB_BACKUP_RETENTION_COUNT     default: 14 (dated prefixes to keep)
#   EQB_R2_COPY_DEST               default: on (off: upload dated trees in full, no --copy-dest seed)
#   EQB_R2_RETRIES / EQB_R2_RETRIES_SLEEP  default: 10 / 60s, rclone passes for every
#                                  copy to R2
#   EQB_BACKUP_MAX_DEFERRED        default: 500. Files written after the snapshots may miss this
#                                  run (listed in DEFERRED-new-files.txt, picked up by the next);
#                                  more than this many still fails the run
#   EQB_BACKUP_MAX_VANISHED        default: 500. Local files of one tree that disappear during the
#                                  copy (publishing swaps directories); more fails the run
#   QUESTION_BANK_SIMILAR_VECTORS_ROOT / QUESTION_BANK_SIMILAR_FEEDBACK_ROOT /
#   QUESTION_BANK_LISTENING_REC_ROOT  small app data, defaults as server/api.mjs. Search phrases
#                                  (BUB-382, QUESTION_BANK_SEARCH_PHRASES_ROOT) default to a
#                                  subdirectory of the vectors root and are backed up with it;
#                                  an override outside that root is not backed up.
#   QUESTION_BANK_OTTER_INDEX_PATH default: data/paper-dictionary/otter.sqlite
#                                  (dictionary sense index, WAL). Optional: snapshotted
#                                  with the other dbs when present, skipped when absent.
#   EQB_OTTER_EXPORT_WEEKDAY       default: 1 (`date +%u`, Monday). On that day the sense
#                                  annotations are exported from the otter snapshot to
#                                  ndjson and copied to <remote>/otter-annotations/
#                                  (outside the dated prefixes, so never pruned).
#                                  EQB_OTTER_EXPORT_FORCE=1 exports on any day.
#   EQB_OTTER_EXPORT_SCRIPT        default: scripts/paper-dictionary/otter-index/export-annotations.mjs
#                                  (skipped when this release does not ship it)
#   EQB_R2_DEDUPE                  default: on (BUB-752). Content already in R2 is copied there,
#                                  not uploaded again; every file is compared by MD5; databases go
#                                  compressed; uploads are held to 800k/s (EQB_R2_BWLIMIT).
#                                  `off` is the earlier way, its speed limits included (but a file
#                                  whose content rclone cannot compare fails the run)
#   EQB_BACKUP_LEDGER              default: backup-ledger/files.sqlite beside question-bank.sqlite
#   EQB_BACKUP_UPLOAD_NOTE_GIB     default: 6. More than this to upload sends a phone note; the run goes on
#   EQB_APP_ENV_FILE               default: /opt/eqb/shared/.env. When readable, the
#                                  app-owned path keys it sets (not IMPORT_OPS_ROOT or
#                                  BLOB_ROOT, which stay with the unit) win over the variables
#                                  above (health check D5, 2026-12-09); point it at a
#                                  missing file to use only the variables above.
#
# rclone reads R2 credentials from rclone.conf (gitignored) — never embed
# creds in this script or pass them as literal flags.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

DRY_RUN=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    *)
      echo "Unknown argument: $arg" >&2
      echo "Usage: $0 [--dry-run]" >&2
      exit 1
      ;;
  esac
done

# Health check D5 (2026-12-09): back up what the running app reads. The backup unit
# set QUESTION_BANK_PAPER_ASSET_ROOT=/opt/eqb/shared/paper-assets (an old 3.8 MB
# directory) while the app's env file points it at the live 1.7 GB asset root, so
# R2 never received the live paper assets. A path the app env file sets wins.
APP_ENV_FILE="${EQB_APP_ENV_FILE:-/opt/eqb/shared/.env}"
# Keys the storage EnvironmentFile and the disk guard own (import-ops files, blob
# root) stay with the unit; only these app-owned paths follow the app env file.
APP_PATH_KEYS=(QUESTION_BANK_DB USER_DATA_DB QUESTION_BANK_IMPORT_OPS_DB QUESTION_BANK_PAPER_ASSET_ROOT
  QUESTION_BANK_USER_SPACE_ROOT QUESTION_BANK_SIMILAR_VECTORS_ROOT QUESTION_BANK_SIMILAR_FEEDBACK_ROOT
  QUESTION_BANK_LISTENING_REC_ROOT QUESTION_BANK_WORD_AUDIO_ROOT QUESTION_BANK_OTTER_INDEX_PATH)
if [[ -r "$APP_ENV_FILE" ]]; then
  # Parse exactly as the app does (node --env-file), in a clean environment so the
  # file's value is read even when the unit sets the same key; print only these keys.
  app_paths="$(env -i PATH="$PATH" node --env-file="$APP_ENV_FILE" -e '
    for (const key of process.argv.slice(1)) {
      const value = process.env[key]
      if (value !== undefined) process.stdout.write(`${key}\t${value}\n`)
    }' "${APP_PATH_KEYS[@]}")"
  while IFS=$'\t' read -r key value; do
    # An empty value means the app falls back to its default (`||` in server/api.mjs).
    [[ -n "$key" && -n "$value" ]] || continue
    if [[ "$value" != /* ]]; then
      echo "FATAL: $key in the app env file is not an absolute path" >&2
      exit 1
    fi
    if [[ "$value" != "${!key:-}" ]]; then
      [[ -n "${!key:-}" ]] && echo "NOTE: $key follows the app env file ($APP_ENV_FILE), not the backup unit" >&2
      printf -v "$key" '%s' "$value"
      export "${key?}"
    fi
  done <<< "$app_paths"
fi

QUESTION_BANK_DB="${QUESTION_BANK_DB:-$ROOT_DIR/data/question-bank.sqlite}"
USER_DATA_DB="${USER_DATA_DB:-$ROOT_DIR/data/user-data.sqlite}"
PAPER_ASSET_ROOT="${QUESTION_BANK_PAPER_ASSET_ROOT:-$ROOT_DIR/app/public/paper-assets}"
USER_SPACE_ROOT="${QUESTION_BANK_USER_SPACE_ROOT:-$ROOT_DIR/data/user-space/files}"
IMPORT_OPS_DB="${QUESTION_BANK_IMPORT_OPS_DB:-$ROOT_DIR/data/import-ops.sqlite}"
IMPORT_OPS_ROOT="${QUESTION_BANK_IMPORT_OPS_ROOT:-$ROOT_DIR/data/import-ops/files}"
BLOB_ROOT="${QUESTION_BANK_BLOB_ROOT:-$ROOT_DIR/data/published-blobs}"
OTTER_INDEX_DB="${QUESTION_BANK_OTTER_INDEX_PATH:-$ROOT_DIR/data/paper-dictionary/otter.sqlite}"
OTTER_EXPORT_SCRIPT="${EQB_OTTER_EXPORT_SCRIPT:-$ROOT_DIR/scripts/paper-dictionary/otter-index/export-annotations.mjs}"
# On the host (app env file present) the paper assets must exist: a missing root would otherwise skip silently.
if [[ -r "$APP_ENV_FILE" && ! -d "$PAPER_ASSET_ROOT" ]]; then
  echo "FATAL: paper-asset root $PAPER_ASSET_ROOT is not a directory" >&2
  exit 1
fi
# Small mutable app data that nothing else rebuilds (D5): uploaded similar-passage
# vectors, the similar-passage feedback log and listening practice labels.
SIMILAR_VECTORS_ROOT="${QUESTION_BANK_SIMILAR_VECTORS_ROOT:-$ROOT_DIR/data/similar-vectors}"
SIMILAR_FEEDBACK_ROOT="${QUESTION_BANK_SIMILAR_FEEDBACK_ROOT:-$ROOT_DIR/data/logs/similar-feedback}"
LISTENING_REC_ROOT="${QUESTION_BANK_LISTENING_REC_ROOT:-$ROOT_DIR/data/listening-rec}"
EXTRA_ROOTS=("$SIMILAR_VECTORS_ROOT:similar-vectors" "$SIMILAR_FEEDBACK_ROOT:similar-feedback" "$LISTENING_REC_ROOT:listening-rec")
# Word recordings (BUB-785): files named by their content, only ever added. Copied once to the fixed
# files/ prefix like the blobs, not into every dated prefix (about 15,000 small files).
WORD_AUDIO_ROOT="${QUESTION_BANK_WORD_AUDIO_ROOT:-$ROOT_DIR/data/word-audio}"
R2_REMOTE="${EQB_R2_REMOTE:-r2:eqb-backup}"
RETENTION_COUNT="${EQB_BACKUP_RETENTION_COUNT:-14}"

REAL_PUSH=$((1 - DRY_RUN))
CLEANUP_SNAPSHOT_DIR=0
SNAPSHOT_DIR=""
WORK_DIR=""
FAIL_REASONS=() # Chinese, counts only: sent to the Owner's phone
cleanup() {
  local status=$?
  # BUB-705: a failed run used to say so only in this log.
  if [[ "$status" -ne 0 && "$REAL_PUSH" -eq 1 && -r "$APP_ENV_FILE" ]]; then
    (cd / && timeout 60 node --env-file="$APP_ENV_FILE" "$ROOT_DIR/scripts/send-backup-alert.mjs" "${FAIL_REASONS[@]}") \
      || echo "WARN: could not send the backup failure note" >&2
  fi
  if [[ "$CLEANUP_SNAPSHOT_DIR" -eq 1 ]]; then
    rm -rf "$SNAPSHOT_DIR"
  fi
  if [[ -n "$WORK_DIR" ]]; then rm -rf "$WORK_DIR"; fi
}
trap cleanup EXIT
# systemd stops the unit with TERM; without these the EXIT trap would see status 0.
trap 'exit 143' TERM
trap 'exit 130' INT
trap 'exit 129' HUP

# Run before creating snapshots or copying anything. An absent configured disk
# must not yield a superficially successful backup of empty system-disk paths.
# The real path: started through the /opt/eqb/current link, the guard did nothing and exited 0.
MOUNT_GUARD="$(cd "$ROOT_DIR" && pwd -P)/server/paper-import/paperStorageMount.mjs"
if [[ "${QUESTION_BANK_FILE_STORE:-local}" == "local" ]]; then
  node "$MOUNT_GUARD" "$IMPORT_OPS_ROOT" "$BLOB_ROOT"
else
  node "$MOUNT_GUARD" "$IMPORT_OPS_ROOT"
  BLOB_ROOT="" # Remote primary storage needs its own independent backup proof.
fi

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
REMOTE_PREFIX="$R2_REMOTE/$STAMP"
FILES_PREFIX="$R2_REMOTE/files"

# Only the staging tree at the root is transient. Nested paths with the same
# name may belong to a revision and are still covered.
IMPORT_OPS_BACKUP_EXCLUDE='/.review-upload-parts/**'
import_ops_copy=(rclone copy "$IMPORT_OPS_ROOT" "$FILES_PREFIX/import-ops/files" --exclude "$IMPORT_OPS_BACKUP_EXCLUDE")

# ── Snapshot dir (VA6 seam) ──────────────────────────────────────────────
if [[ -n "${EQB_SNAPSHOT_DIR:-}" ]]; then
  SNAPSHOT_DIR="$EQB_SNAPSHOT_DIR"
  mkdir -p "$SNAPSHOT_DIR"
else
  SNAPSHOT_DIR="$(mktemp -d)"
  CLEANUP_SNAPSHOT_DIR=1
fi

echo "==> Snapshot dir: $SNAPSHOT_DIR"
WORK_DIR="$(mktemp -d)"

# ── SQLite online snapshots + integrity gate ─────────────────────────────
snapshot_db() {
  local src="$1"
  local name="$2"
  local snap="$SNAPSHOT_DIR/$name"

  if [[ ! -f "$src" ]]; then
    echo "Source db not found, skipping: $src" >&2
    return 1
  fi

  echo "==> Snapshotting $src -> $snap"
  sqlite3 "$src" ".backup '$snap'"

  local check
  check="$(sqlite3 "$snap" "PRAGMA integrity_check")"
  if [[ "$check" != "ok" ]]; then
    echo "FATAL: integrity_check failed for snapshot of $src (got: $check)" >&2
    exit 1
  fi
  echo "    integrity_check: ok"
}

snapshot_db "$QUESTION_BANK_DB" "question-bank.sqlite"
snapshot_db "$USER_DATA_DB" "user-data.sqlite"
snapshot_db "$IMPORT_OPS_DB" "import-ops.sqlite"
# Every file the snapshots can refer to is on disk by now, so it belongs to this backup. Remember
# what each one is: ctime cannot tell old from new, a hard link made later changes it (BUB-752).
STATE_FORMAT='%P\t%i\t%s\t%T@\n'
state_of() { LC_ALL=C find "$1/" -type f -not -path "$1/.review-upload-parts/*" -printf "$STATE_FORMAT"; }
for entry in "$PAPER_ASSET_ROOT:paper-assets" "$USER_SPACE_ROOT:user-space" "${EXTRA_ROOTS[@]}" "$IMPORT_OPS_ROOT:import-ops-files" "$BLOB_ROOT:published-blobs" "$WORD_AUDIO_ROOT:word-audio"; do
  [[ -n "${entry%:*}" && -d "${entry%:*}" ]] || continue
  # Publishing renames directories under find; any other error shows up in the later listing.
  state_of "${entry%:*}" 2> "$WORK_DIR/list.err" > "$WORK_DIR/list.raw" || true
  LC_ALL=C sort "$WORK_DIR/list.raw" > "$WORK_DIR/snapshot-state.${entry##*:}"
done

# Dictionary sense index (otter): optional until it is backfilled on the host. Any otter
# failure (snapshot, integrity, export) must not cost the day's backup: everything else
# is pushed, then the run exits non-zero.
HAVE_OTTER=0
OTTER_EXPORT=""
OTTER_FAILED=0
otter_failed() {
  echo "ERROR: $1; the rest of the backup continues" >&2
  OTTER_FAILED=1
}
if [[ -f "$OTTER_INDEX_DB" ]]; then
  otter_snap="$SNAPSHOT_DIR/otter.sqlite"
  echo "==> Snapshotting $OTTER_INDEX_DB -> $otter_snap"
  if ! sqlite3 "$OTTER_INDEX_DB" ".backup '$otter_snap'"; then
    otter_failed "otter index snapshot failed"
  elif [[ "$(sqlite3 "$otter_snap" "PRAGMA integrity_check" 2>&1)" != "ok" ]]; then
    otter_failed "integrity_check failed for the otter index snapshot"
  else
    echo "    integrity_check: ok"
    HAVE_OTTER=1
  fi
  if [[ "$HAVE_OTTER" -eq 1 ]] && [[ "${EQB_OTTER_EXPORT_FORCE:-0}" == "1" || "$(date +%u)" == "${EQB_OTTER_EXPORT_WEEKDAY:-1}" ]]; then
    if [[ -f "$OTTER_EXPORT_SCRIPT" ]]; then
      OTTER_EXPORT="$SNAPSHOT_DIR/otter-annotations-$STAMP.ndjson"
      echo "==> Exporting otter sense annotations from the snapshot -> $OTTER_EXPORT"
      # Read the integrity-checked snapshot, never the live database; bounded so a
      # hung export cannot hold the push.
      if ! QUESTION_BANK_OTTER_INDEX_PATH="$otter_snap" timeout "${EQB_OTTER_EXPORT_TIMEOUT:-1800}" \
          node "$OTTER_EXPORT_SCRIPT" --out "$OTTER_EXPORT" || [[ ! -f "$OTTER_EXPORT" ]]; then
        otter_failed "otter annotation export failed"
        OTTER_EXPORT=""
      fi
    else
      echo "NOTE: otter export script not in this release, skipping the weekly export: $OTTER_EXPORT_SCRIPT" >&2
    fi
  fi
else
  echo "NOTE: otter dictionary index not present, skipping: $OTTER_INDEX_DB" >&2
fi

# ── Manifest of what would be pushed ─────────────────────────────────────
echo ""
echo "==> Backup manifest (-> $REMOTE_PREFIX):"
echo "    $SNAPSHOT_DIR/question-bank.sqlite"
echo "    $SNAPSHOT_DIR/user-data.sqlite"
echo "    $SNAPSHOT_DIR/import-ops.sqlite"
[[ "$HAVE_OTTER" -eq 1 ]] && echo "    $SNAPSHOT_DIR/otter.sqlite"
[[ -n "$OTTER_EXPORT" ]] && echo "    $OTTER_EXPORT -> $R2_REMOTE/otter-annotations/"
[[ -d "$PAPER_ASSET_ROOT" ]] && echo "    $PAPER_ASSET_ROOT/ (paper-assets, incl. versions/)"
[[ -d "$USER_SPACE_ROOT" ]] && echo "    $USER_SPACE_ROOT/ (user-space files)"
for entry in "${EXTRA_ROOTS[@]}"; do [[ -d "${entry%:*}" ]] && echo "    ${entry%:*}/ (${entry##*:})"; done
[[ -d "$IMPORT_OPS_ROOT" ]] && echo "    $IMPORT_OPS_ROOT/ (import-review files) -> $FILES_PREFIX/import-ops/files (excludes $IMPORT_OPS_BACKUP_EXCLUDE)"
[[ -d "$BLOB_ROOT" ]] && echo "    $BLOB_ROOT/ (private immutable blobs) -> $FILES_PREFIX/published-blobs"
[[ -d "$WORD_AUDIO_ROOT" ]] && echo "    $WORD_AUDIO_ROOT/ (word recordings) -> $FILES_PREFIX/word-audio"

HAVE_RCLONE=1
if ! command -v rclone >/dev/null 2>&1; then
  HAVE_RCLONE=0
fi

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo ""
  if [[ "$HAVE_RCLONE" -eq 0 ]]; then
    echo "NOTE: rclone is not installed on this machine — real push is unavailable."
    echo "Plan (would run when rclone is present):"
    if [[ -d "$IMPORT_OPS_ROOT" ]]; then
      printf '  '
      printf '%q ' "${import_ops_copy[@]}"
      printf '\n'
    fi
    [[ -d "$BLOB_ROOT" ]] && echo "  rclone copy \"$BLOB_ROOT\" \"$FILES_PREFIX/published-blobs\""
    [[ -d "$WORD_AUDIO_ROOT" ]] && echo "  rclone copy \"$WORD_AUDIO_ROOT\" \"$FILES_PREFIX/word-audio\""
    echo "  rclone copy \"$SNAPSHOT_DIR/question-bank.sqlite\" \"$REMOTE_PREFIX/\""
    echo "  rclone copy \"$SNAPSHOT_DIR/user-data.sqlite\" \"$REMOTE_PREFIX/\""
    echo "  rclone copy \"$SNAPSHOT_DIR/import-ops.sqlite\" \"$REMOTE_PREFIX/\""
    [[ "$HAVE_OTTER" -eq 1 ]] && echo "  rclone copy \"$SNAPSHOT_DIR/otter.sqlite\" \"$REMOTE_PREFIX/\""
    [[ -n "$OTTER_EXPORT" ]] && echo "  rclone copy \"$OTTER_EXPORT\" \"$R2_REMOTE/otter-annotations/\""
    [[ -d "$PAPER_ASSET_ROOT" ]] && echo "  rclone copy \"$PAPER_ASSET_ROOT\" \"$REMOTE_PREFIX/paper-assets\""
    [[ -d "$USER_SPACE_ROOT" ]] && echo "  rclone copy \"$USER_SPACE_ROOT\" \"$REMOTE_PREFIX/user-space\""
    for entry in "${EXTRA_ROOTS[@]}"; do [[ -d "${entry%:*}" ]] && echo "  rclone copy \"${entry%:*}\" \"$REMOTE_PREFIX/${entry##*:}\""; done
    echo "==> Dry run complete (no rclone binary present, no push attempted)."
    exit "$OTTER_FAILED"
  fi

  echo "==> Dry run: invoking rclone copy --dry-run"
  [[ -d "$IMPORT_OPS_ROOT" ]] && "${import_ops_copy[@]}" --dry-run
  [[ -d "$BLOB_ROOT" ]] && rclone copy "$BLOB_ROOT" "$FILES_PREFIX/published-blobs" --dry-run
  [[ -d "$WORD_AUDIO_ROOT" ]] && rclone copy "$WORD_AUDIO_ROOT" "$FILES_PREFIX/word-audio" --dry-run
  rclone copy "$SNAPSHOT_DIR/question-bank.sqlite" "$REMOTE_PREFIX/" --dry-run
  rclone copy "$SNAPSHOT_DIR/user-data.sqlite" "$REMOTE_PREFIX/" --dry-run
  rclone copy "$SNAPSHOT_DIR/import-ops.sqlite" "$REMOTE_PREFIX/" --dry-run
  [[ "$HAVE_OTTER" -eq 1 ]] && rclone copy "$SNAPSHOT_DIR/otter.sqlite" "$REMOTE_PREFIX/" --dry-run
  [[ -n "$OTTER_EXPORT" ]] && rclone copy "$OTTER_EXPORT" "$R2_REMOTE/otter-annotations/" --dry-run
  [[ -d "$PAPER_ASSET_ROOT" ]] && rclone copy "$PAPER_ASSET_ROOT" "$REMOTE_PREFIX/paper-assets" --dry-run
  [[ -d "$USER_SPACE_ROOT" ]] && rclone copy "$USER_SPACE_ROOT" "$REMOTE_PREFIX/user-space" --dry-run
  for entry in "${EXTRA_ROOTS[@]}"; do [[ -d "${entry%:*}" ]] && rclone copy "${entry%:*}" "$REMOTE_PREFIX/${entry##*:}" --dry-run; done
  echo "==> Dry run complete."
  exit "$OTTER_FAILED"
fi

# ── Real push ─────────────────────────────────────────────────────────────
if [[ "$HAVE_RCLONE" -eq 0 ]]; then
  echo "FATAL: rclone is not installed — cannot push to R2. Install rclone or run with --dry-run." >&2
  exit 1
fi

# A push takes hours, and a later deploy can delete the release directory this run started in,
# so do not depend on it. The paths used from here on must be absolute.
TREES=() # dated trees present now; one that is gone later is a failure, not a skip
for entry in "$PAPER_ASSET_ROOT:paper-assets" "$USER_SPACE_ROOT:user-space" "${EXTRA_ROOTS[@]}" "$IMPORT_OPS_ROOT:" "$BLOB_ROOT:" "$WORD_AUDIO_ROOT:"; do
  [[ "$entry" == ":" ]] && continue
  if [[ "$entry" != /* ]]; then
    echo "FATAL: ${entry%:*} is not an absolute path" >&2
    exit 1
  fi
  if [[ -n "${entry##*:}" && -d "${entry%:*}" ]]; then TREES+=("$entry"); fi
done
LEDGER="${EQB_BACKUP_LEDGER:-$(dirname "$QUESTION_BANK_DB")/backup-ledger/files.sqlite}"
if [[ "$LEDGER" != /* ]]; then echo "FATAL: $LEDGER is not an absolute path" >&2; exit 1; fi
cat "$ROOT_DIR/scripts/backup-r2-content.mjs" > "$WORK_DIR/backup-r2-content.mjs"
cd /

# Copy the files referenced by the snapshots before exposing the dated prefix.
# 2026-12-17: R2 answers some PUTs of files written during the run with 501 NotImplemented;
# rclone's default 3 quick passes left 6-13 such files and the whole backup stopped here
# for three nights, so no database snapshot went out. Retry longer, and if files are
# still missing, push the snapshots anyway with an INCOMPLETE marker and fail the run.
# 2026-12-18: every later copy (snapshots, paper assets) also sees first-pass 501s; paper
# assets needed rclone's 3rd and last default pass, so all copies use the longer retry.
# 2026-12-24 (BUB-705): those 501s were not failed uploads. rclone 1.60 (the Ubuntu package)
# HEADs each new object with the version id R2 returned; R2 has no versions and answers 501,
# though the object is there. Every new file failed one pass, so a run that overlapped
# publishing never finished a clean pass. Skip that HEAD: each upload still carries
# its MD5, and the snapshots and dated trees are compared with R2 after the copy (below).
export RCLONE_S3_NO_HEAD=true
DEDUPE=1
[[ "${EQB_R2_DEDUPE:-on}" == "off" ]] && DEDUPE=0
# An explicit --bwlimit beats rclone's RCLONE_BWLIMIT, so the host unit's day/night
# timetable (RCLONE_BWLIMIT="08:00,1M 23:30,3M") never applied. Pass a flag only when
# EQB_R2_BWLIMIT is set, or as the 1M default when no timetable is given either.
if [[ -n "${EQB_R2_BWLIMIT:-}" ]]; then BWLIMIT=(--bwlimit "$EQB_R2_BWLIMIT")
elif [[ "$DEDUPE" -eq 1 ]]; then BWLIMIT=(--bwlimit 800k) # a day's new content takes about an hour
elif [[ -z "${RCLONE_BWLIMIT:-}" ]]; then BWLIMIT=(--bwlimit 1M)
else BWLIMIT=(); fi
R2_RETRY=(--retries "${EQB_R2_RETRIES:-10}" --retries-sleep "${EQB_R2_RETRIES_SLEEP:-60s}")
IMMUTABLE_FAILED=0
PLANNED_BYTES=0
NOTE_SENT=0
content() { node --max-old-space-size=700 "$WORK_DIR/backup-r2-content.mjs" "$@" --ledger "$LEDGER"; }
plan_upload() { # <bytes>
  PLANNED_BYTES=$((PLANNED_BYTES + $1))
  if (( NOTE_SENT == 0 && PLANNED_BYTES > ${EQB_BACKUP_UPLOAD_NOTE_GIB:-6} * 1024 * 1024 * 1024 )); then
    NOTE_SENT=1
    echo "NOTE: at least $((PLANNED_BYTES / 1048576)) MiB to upload today; this run takes longer" >&2
    if [[ -r "$APP_ENV_FILE" ]]; then
      timeout 60 node --env-file="$APP_ENV_FILE" "$ROOT_DIR/scripts/send-backup-alert.mjs" --large "$((PLANNED_BYTES / 1073741824))" \
        || echo "WARN: could not send the note about the large upload" >&2
    fi
  fi
}
SEEDED=0 # did the last seed_inside_r2 finish?
seed_inside_r2() { # <local dir> <remote dir> [--from <remote dir>]...
  local dir="$1" remote="$2" left
  shift 2
  SEEDED=0
  [[ "$DEDUPE" -eq 1 ]] || return 0
  # Again after a failure: a fresh rclone process, and what was copied is not copied twice.
  if content seed --local "$dir" --remote "$remote" "$@" > "$WORK_DIR/seed.log" \
    || content seed --local "$dir" --remote "$remote" "$@" > "$WORK_DIR/seed.log"; then SEEDED=1
  else echo "WARN: could not copy known content of $remote inside R2; it is uploaded instead" >&2; fi
  cat "$WORK_DIR/seed.log"
  left="$(sed -n 's/^{.*"leftBytes":\([0-9]*\).*/\1/p' "$WORK_DIR/seed.log")"
  plan_upload "${left:-0}"
}
copy_immutable() { # <copy command>...; an object that differs is never replaced, contents are compared below
  local flags=()
  [[ "$DEDUPE" -eq 1 ]] && flags=(--size-only --immutable --checkers 16)
  "$@" "${flags[@]}" "${BWLIMIT[@]}" "${R2_RETRY[@]}"
}
echo "==> Copying immutable files to $FILES_PREFIX"
# Blobs first: what is new today is mostly there, and import-ops files are copied from them.
if [[ -d "$BLOB_ROOT" ]]; then
  seed_inside_r2 "$BLOB_ROOT" "$FILES_PREFIX/published-blobs"
  if ! copy_immutable rclone copy "$BLOB_ROOT" "$FILES_PREFIX/published-blobs"; then
    echo "ERROR: private blobs did not all reach $FILES_PREFIX; snapshots still go out" >&2
    IMMUTABLE_FAILED=1
    FAIL_REASONS+=("已发布的私有文件没有全部传上")
  fi
fi
if [[ -d "$IMPORT_OPS_ROOT" ]]; then
  seed_inside_r2 "$IMPORT_OPS_ROOT" "$FILES_PREFIX/import-ops/files" --from "$FILES_PREFIX/published-blobs"
  if ! copy_immutable "${import_ops_copy[@]}"; then
    echo "ERROR: import-ops files did not all reach $FILES_PREFIX; snapshots still go out" >&2
    IMMUTABLE_FAILED=1
    FAIL_REASONS+=("导题原件没有全部传上")
  fi
fi
if [[ -d "$WORD_AUDIO_ROOT" ]]; then
  if ! copy_immutable rclone copy "$WORD_AUDIO_ROOT" "$FILES_PREFIX/word-audio"; then
    echo "ERROR: word recordings did not all reach $FILES_PREFIX; snapshots still go out" >&2
    IMMUTABLE_FAILED=1
    FAIL_REASONS+=("单词录音没有全部传上")
  fi
fi
if [[ "$IMMUTABLE_FAILED" -eq 1 ]]; then
  printf 'Immutable files were incomplete when this prefix was written (%s). A later run copies them.\n' "$STAMP" \
    > "$SNAPSHOT_DIR/INCOMPLETE-immutable-files.txt"
  rclone copy "$SNAPSHOT_DIR/INCOMPLETE-immutable-files.txt" "$REMOTE_PREFIX/" "${R2_RETRY[@]}" \
    || echo "WARN: could not upload the INCOMPLETE marker" >&2
fi

# BUB-540 (2026-12-18): paper assets grew to 28 GB (about half are byte-identical copies
# between versions of a paper) and every run uploaded all of it into its dated prefix:
# 1M/s in the day, many hours per run. Seed each dated tree from the newest earlier
# prefix with --copy-dest: a file whose size and modtime match there is copied inside
# R2 (no upload), anything new or changed is uploaded. Each dated prefix still holds a
# full, independent copy, so pruning an old prefix never breaks a newer one.
PREVIOUS_PREFIX=""
if [[ "${EQB_R2_COPY_DEST:-on}" != "off" ]]; then
  # A failed listing only means a full upload, as before.
  while IFS= read -r prefix; do
    if [[ "$prefix" < "$STAMP/" ]]; then PREVIOUS_PREFIX="$prefix"; fi
  done < <(rclone lsf "$R2_REMOTE" --dirs-only | grep -E '^[0-9]{8}T[0-9]{6}Z/$' | sort)
fi
if [[ -n "$PREVIOUS_PREFIX" ]]; then
  echo "==> Unchanged files are copied inside R2 from $R2_REMOTE/$PREVIOUS_PREFIX"
elif [[ "${EQB_R2_COPY_DEST:-on}" != "off" ]]; then
  echo "WARN: no earlier dated prefix found under $R2_REMOTE (or the listing failed); dated trees upload in full" >&2
fi
# One failed copy must not skip the steps after it (2026-12-24: paper assets failed, so user
# files, vectors, feedback and listening labels were never copied). Each step reports here;
# the run goes on and fails at the end.
DATED_FAILED=0
DEFERRED_COUNT=0
dated_failed() { # <English for the log> <Chinese for the phone>
  echo "ERROR: $1; the rest of the backup continues" >&2
  [[ " ${FAIL_REASONS[*]} " == *" $2 "* ]] || FAIL_REASONS+=("$2")
  DATED_FAILED=1
}
# What decides whether a tree is complete is a comparison, not rclone's exit code. A file that
# was there when the snapshots were taken and is the same file now must match in R2, or the run
# fails. A file written or replaced since (a paper published meanwhile) is newer than this run's
# database snapshots: if it does not match it is only listed, and the next run, for which it is
# an old file, must have it.
list_tree() { # <dir> <output, sorted> <name>
  local dir="$1" out="$2" name="$3"
  : > "$out"
  if [[ ! -d "$dir" ]]; then
    dated_failed "$name is no longer a directory" "$name 的目录在备份中途不见了"
    return 0
  fi
  # Publishing renames directories under find, which then exits 1; any other error counts.
  if ! state_of "$dir" > "$WORK_DIR/list.raw" 2> "$WORK_DIR/list.err" \
    && { [[ ! -s "$WORK_DIR/list.err" ]] || grep -qv 'No such file or directory$' "$WORK_DIR/list.err"; }; then
    dated_failed "could not list all of $name" "$name 没能完整列出文件"
  fi
  LC_ALL=C sort "$WORK_DIR/list.raw" > "$out"
}
RESEND=()
compare_tree() { # <local dir> <remote dir> [rclone check flags, for EQB_R2_DEDUPE=off]
  if [[ "$DEDUPE" -eq 0 ]]; then compare_with_r2 "$@"; return; fi
  : > "$WORK_DIR/match"
  content check --local "$1" --remote "$2" --match "$WORK_DIR/match" "${RESEND[@]}" > "$WORK_DIR/check.log" 2>&1 \
    || dated_failed "the comparison with $2 did not run to its end (ledger: $LEDGER)" "和 R2 的比对没能跑完（多半是校验台账打不开）"
  sed -n '1,20{p;b};$p' "$WORK_DIR/check.log"
  local damaged both unsure
  damaged="$(sed -n 's/^{.*"localDamaged":\([0-9]*\).*/\1/p' "$WORK_DIR/check.log")"
  both="$(sed -n 's/^{.*"bothDamaged":\([0-9]*\).*/\1/p' "$WORK_DIR/check.log")"
  unsure="$(sed -n 's/^{.*"localUnsure":\([0-9]*\).*/\1/p' "$WORK_DIR/check.log")"
  if (( ${damaged:-0} > 0 )); then
    dated_failed "$damaged local file(s) are damaged on this disk; R2 keeps the good copy" "本机有 $damaged 个文件坏了，R2 上那份是好的，要从 R2 取回来"
  fi
  if (( ${both:-0} > 0 )); then
    dated_failed "$both file(s) are damaged on this disk and in R2 alike" "有 $both 个文件本机和 R2 上都坏了，要重新发布或从别处找"
  fi
  if (( ${unsure:-0} > 0 )); then
    dated_failed "$unsure local file(s) are damaged on this disk; the copy in R2 is not confirmed" "本机有 $unsure 个文件坏了，先核对 R2 那份再取"
  fi
  LC_ALL=C sort "$WORK_DIR/match" > "$WORK_DIR/matched"
}
compare_with_r2() { # <local dir> <remote dir> [rclone check flags]; fills $WORK_DIR/matched
  local dir="$1" remote="$2"
  shift 2
  : > "$WORK_DIR/match"
  # A non-zero exit only says that something differs; the match list says what does not.
  rclone check "$dir" "$remote" --one-way --match "$WORK_DIR/match" "$@" > "$WORK_DIR/check.log" 2>&1 || true
  # rclone counts a file it has no hash for as a match.
  if [[ " $* " != *" --size-only "* ]] && grep -qE '[1-9][0-9]* hashes could not be checked' "$WORK_DIR/check.log"; then
    dated_failed "some files of $remote have no hash to compare" "有文件算不出校验值，没法确认传对了"
  fi
  LC_ALL=C sort "$WORK_DIR/match" > "$WORK_DIR/matched"
}
GONE=0
require_matched() { # <required list, sorted> <name> [local dir: skip and count files that just left it]
  local missing file
  GONE=0
  LC_ALL=C comm -23 "$1" "$WORK_DIR/matched" > "$WORK_DIR/missing"
  if [[ -n "${3:-}" && -s "$WORK_DIR/missing" ]]; then
    # Publishing may have renamed the directory between the comparison and the listing.
    : > "$WORK_DIR/still"
    while IFS= read -r file; do
      if [[ -e "$3/$file" ]]; then printf '%s\n' "$file" >> "$WORK_DIR/still"; else GONE=$((GONE + 1)); fi
    done < "$WORK_DIR/missing"
    mv "$WORK_DIR/still" "$WORK_DIR/missing"
  fi
  missing="$(wc -l < "$WORK_DIR/missing")"
  if (( missing > 0 )); then
    sed -n "1,20s|^|    not in R2: $2/|p" "$WORK_DIR/missing" >&2
    tail -n 3 "$WORK_DIR/check.log" >&2
    dated_failed "$missing file(s) of $2 are not in this backup" "$2 有 $missing 个旧文件没有传上"
  fi
}
split_by_age() { # <dir> <name>; fills before, old (same file as at the snapshots) and new
  local state="$WORK_DIR/snapshot-state.$2"
  [[ -f "$state" ]] || : > "$state"
  list_tree "$1" "$WORK_DIR/now.rows" "$2"
  sed 's/\t.*//' "$state" | LC_ALL=C sort > "$WORK_DIR/before"
  LC_ALL=C comm -12 "$state" "$WORK_DIR/now.rows" | sed 's/\t.*//' | LC_ALL=C sort > "$WORK_DIR/old"
  sed 's/\t.*//' "$WORK_DIR/now.rows" | LC_ALL=C sort | LC_ALL=C comm -23 - "$WORK_DIR/old" > "$WORK_DIR/new"
}
dated_tree_copy() { # <source dir> <name under the dated prefix>
  local copy=() check=(--size-only) from=() before vanished deferred
  if [[ -n "$PREVIOUS_PREFIX" ]]; then
    copy=(--copy-dest "$R2_REMOTE/${PREVIOUS_PREFIX%/}/$2")
    [[ "$DEDUPE" -eq 1 ]] && copy+=(--checkers 16)
    from=(--from "$R2_REMOTE/${PREVIOUS_PREFIX%/}/$2")
  fi
  # Known content first, 16 at a time; --copy-dest copies the files of one directory one by one.
  seed_inside_r2 "$1" "$REMOTE_PREFIX/$2" "${from[@]}" --from "$FILES_PREFIX/published-blobs"
  [[ "$SEEDED" -eq 1 ]] && copy=(--size-only --checkers 16)
  if ! rclone copy "$1" "$REMOTE_PREFIX/$2" "${copy[@]}" "${BWLIMIT[@]}" "${R2_RETRY[@]}"; then
    echo "WARN: rclone reported errors for $2; comparing contents, not only sizes" >&2
    check=()
  fi
  RESEND=(--resend --bwlimit "${EQB_R2_BWLIMIT:-800k}")
  compare_tree "$1" "$REMOTE_PREFIX/$2" "${check[@]}"
  split_by_age "$1" "$2"
  require_matched "$WORK_DIR/old" "$2" "$1"
  LC_ALL=C comm -23 "$WORK_DIR/new" "$WORK_DIR/matched" | sed "s|^|$2/|" > "$WORK_DIR/deferred.part"
  deferred="$(wc -l < "$WORK_DIR/deferred.part")"
  cat "$WORK_DIR/deferred.part" >> "$WORK_DIR/DEFERRED-new-files.txt"
  DEFERRED_COUNT=$((DEFERRED_COUNT + deferred))
  # Directories swapped by publishing lose a few files; a tree that empties out lost its disk.
  before="$(wc -l < "$WORK_DIR/before")"
  vanished="$(LC_ALL=C sort -u "$WORK_DIR/old" "$WORK_DIR/new" | LC_ALL=C comm -23 "$WORK_DIR/before" - | wc -l)"
  vanished=$((vanished + GONE))
  (( vanished > 0 )) && echo "NOTE: $vanished of $before local file(s) of $2 disappeared during the copy" >&2
  if (( vanished > ${EQB_BACKUP_MAX_VANISHED:-500} || (before >= 20 && vanished >= before) )); then
    dated_failed "$vanished of $before local files of $2 disappeared during the copy" "$2 有 $vanished 个本地文件在备份中途消失"
  fi
}

if [[ "$DEDUPE" -eq 1 ]]; then
  # rclone's exit code was all that vouched for these before.
  for entry in "$BLOB_ROOT:published-blobs:published-blobs" "$IMPORT_OPS_ROOT:import-ops-files:import-ops/files" "$WORD_AUDIO_ROOT:word-audio:word-audio"; do
    dir="${entry%%:*}" rest="${entry#*:}"
    [[ -n "$dir" && -d "$dir" ]] || continue
    compare_tree "$dir" "$FILES_PREFIX/${rest#*:}"
    split_by_age "$dir" "${rest%%:*}"
    require_matched "$WORK_DIR/old" "${rest%%:*}" "$dir"
  done
fi

echo "==> Copying snapshots and mutable files to $REMOTE_PREFIX"
snapshots=(import-ops.sqlite question-bank.sqlite user-data.sqlite)
[[ "$HAVE_OTTER" -eq 1 ]] && snapshots+=(otter.sqlite)
if [[ "$DEDUPE" -eq 1 ]] && command -v zstd > /dev/null 2>&1; then
  # 5.9 GB of databases a day compress to about a fifth. Each archive is unpacked and compared
  # before it is sent; SHA256SUMS.txt names the digests of the unpacked files.
  packed=()
  : > "$SNAPSHOT_DIR/SHA256SUMS.txt"
  for name in "${snapshots[@]}"; do
    digest="$(sha256sum < "$SNAPSHOT_DIR/$name")" || digest=""
    if [[ -n "$digest" ]] && zstd -q -f -3 -T1 "$SNAPSHOT_DIR/$name" -o "$SNAPSHOT_DIR/$name.zst" \
      && [[ "$(zstd -q -d -c "$SNAPSHOT_DIR/$name.zst" | sha256sum)" == "$digest" ]]; then
      printf '%s  %s\n' "${digest%% *}" "$name" >> "$SNAPSHOT_DIR/SHA256SUMS.txt"
      packed+=("$name.zst")
      [[ "$CLEANUP_SNAPSHOT_DIR" -eq 1 ]] && rm -f "$SNAPSHOT_DIR/$name"
    else
      echo "WARN: could not compress $name; it is sent as it is" >&2
      packed+=("$name")
    fi
  done
  snapshots=("${packed[@]}" SHA256SUMS.txt)
  for name in "${snapshots[@]}"; do plan_upload "$(wc -c < "$SNAPSHOT_DIR/$name")"; done
fi
for name in "${snapshots[@]}"; do
  rclone copy "$SNAPSHOT_DIR/$name" "$REMOTE_PREFIX/" "${BWLIMIT[@]}" "${R2_RETRY[@]}" \
    || echo "WARN: rclone reported errors for $name" >&2
done
printf '%s\n' "${snapshots[@]}" | LC_ALL=C sort > "$WORK_DIR/snapshots"
compare_with_r2 "$SNAPSHOT_DIR" "$REMOTE_PREFIX" --files-from-raw "$WORK_DIR/snapshots"
require_matched "$WORK_DIR/snapshots" database-snapshots
if [[ -n "$OTTER_EXPORT" ]] && ! rclone copy "$OTTER_EXPORT" "$R2_REMOTE/otter-annotations/" "${BWLIMIT[@]}" "${R2_RETRY[@]}"; then
  otter_failed "otter annotation export did not reach R2"
fi
for entry in "${TREES[@]}"; do dated_tree_copy "${entry%:*}" "${entry##*:}"; done
if (( DEFERRED_COUNT > 0 )); then
  echo "NOTE: $DEFERRED_COUNT file(s) written during this run are left to the next one (DEFERRED-new-files.txt)" >&2
  rclone copy "$WORK_DIR/DEFERRED-new-files.txt" "$REMOTE_PREFIX/" "${R2_RETRY[@]}" \
    || echo "WARN: could not upload DEFERRED-new-files.txt" >&2
  if (( DEFERRED_COUNT > ${EQB_BACKUP_MAX_DEFERRED:-500} )); then
    dated_failed "$DEFERRED_COUNT new files missed this run, over the limit of ${EQB_BACKUP_MAX_DEFERRED:-500}" \
      "备份期间新写的 $DEFERRED_COUNT 个文件没有赶上，数量不正常"
  fi
fi
if [[ "$DATED_FAILED" -eq 1 ]]; then
  printf 'This dated prefix (%s) is incomplete; do not restore from it alone.\n' "$STAMP" > "$WORK_DIR/INCOMPLETE-dated-files.txt"
  rclone copy "$WORK_DIR/INCOMPLETE-dated-files.txt" "$REMOTE_PREFIX/" "${R2_RETRY[@]}" \
    || echo "WARN: could not upload the INCOMPLETE marker" >&2
fi

# Restore only from a prefix that holds COMPLETE.txt: a run that was killed leaves no marker.
COMPLETE=0
if [[ "$IMMUTABLE_FAILED" -eq 0 && "$DATED_FAILED" -eq 0 && "$OTTER_FAILED" -eq 0 ]]; then
  printf 'Backup %s is complete; %s file(s) written during the run are left to the next one.\n' "$STAMP" "$DEFERRED_COUNT" > "$WORK_DIR/COMPLETE.txt"
  if rclone copy "$WORK_DIR/COMPLETE.txt" "$REMOTE_PREFIX/" "${R2_RETRY[@]}"; then COMPLETE=1
  else dated_failed "could not upload COMPLETE.txt" "完成标记没有传上"; fi
fi

echo "==> Push complete. Remote size/manifest:"
rclone size "$REMOTE_PREFIX" || true
rclone lsf "$REMOTE_PREFIX" || true

# ── Prune (independent retention step, never sync) ───────────────────────
echo ""
echo "==> Pruning: keeping last $RETENTION_COUNT dated prefixes under $R2_REMOTE"
# Only ever consider our own timestamped backup prefixes (date -u
# %Y%m%dT%H%M%SZ) as prune candidates, so `rclone purge` can never touch an
# unrelated dir that happens to share the bucket root. Lexical sort ==
# chronological for this fixed-width stamp format.
mapfile -t DATED_PREFIXES < <(rclone lsf "$R2_REMOTE" --dirs-only | grep -E '^[0-9]{8}T[0-9]{6}Z/$' | sort)
TOTAL_PREFIXES="${#DATED_PREFIXES[@]}"
if [[ "$COMPLETE" -eq 0 ]]; then
  echo "    skipped: this run is incomplete, so no earlier backup is removed"
elif (( TOTAL_PREFIXES > RETENTION_COUNT )); then
  TO_DELETE_COUNT=$(( TOTAL_PREFIXES - RETENTION_COUNT ))
  for ((i = 0; i < TO_DELETE_COUNT; i++)); do
    prefix="${DATED_PREFIXES[$i]}"
    echo "    pruning old prefix: $R2_REMOTE/$prefix"
    rclone purge "$R2_REMOTE/$prefix"
  done
else
  echo "    nothing to prune ($TOTAL_PREFIXES prefixes <= retention $RETENTION_COUNT)"
fi

[[ "$IMMUTABLE_FAILED" -eq 1 ]] && echo "FATAL: snapshots pushed, but some immutable files did not reach R2 (see ERROR above)" >&2
[[ "$OTTER_FAILED" -eq 1 ]] && echo "FATAL: backup pushed, but the otter dictionary index step failed (see ERROR above)" >&2
[[ "$DATED_FAILED" -eq 1 ]] && echo "FATAL: this dated backup is incomplete (see ERROR above)" >&2
[[ "$OTTER_FAILED" -eq 1 ]] && FAIL_REASONS+=("词典索引这一步失败，其余已传上")
if [[ "$IMMUTABLE_FAILED" -eq 1 || "$OTTER_FAILED" -eq 1 || "$DATED_FAILED" -eq 1 ]]; then
  exit 1
fi
echo "==> Backup complete."
