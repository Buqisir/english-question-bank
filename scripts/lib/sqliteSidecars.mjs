// Health check D1: shell command run before a SQLite file is copied or replaced by
// rename, with the service stopped. In WAL mode a clean stop can still leave a
// non-empty -wal (a read-only connection closed last cannot checkpoint, and a
// killed process never does), so committed pages may live only in -wal. The command
// first checkpoints any -wal into the main file (sqlite3, TRUNCATE; a busy result
// refuses), then refuses a
// -wal/-journal that is still non-empty, and removes empty sidecars and -shm, which
// would otherwise be applied to a replacement file.
const quote = value => `'${String(value).replaceAll("'", "'\\''")}'`

export function discardIdleSidecarsCommand(file) {
  const f = quote(file)
  return [
    `if [ -s ${f}-wal ]; then sqlite3 ${f} 'PRAGMA wal_checkpoint(TRUNCATE);' | grep -q '^0|' || { echo "refusing: WAL checkpoint failed" >&2; exit 1; }; fi`,
    `for s in -wal -journal; do if [ -s ${f}"$s" ]; then echo "refusing: $s sidecar holds unflushed data" >&2; exit 1; fi; done`,
    `rm -f ${quote(`${file}-wal`)} ${quote(`${file}-journal`)} ${quote(`${file}-shm`)}`,
  ].join('; ')
}
