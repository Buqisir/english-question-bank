// BUB-527: a new version of a paper repeats most bytes of the version before it
// (recordings, source evidence). Such a file becomes one more name of the earlier
// version's file instead of another copy on disk.
//
// Only versions of the same paper share. Files are never linked to
// published-blobs: every review upload adds a link there, which changes ctime and
// so drops the paper's entry in the validated consumption cache.
//
// A shared file is made read-only: version directories are immutable, and a write
// in place would now reach every version that holds the file.
import { chmodSync, closeSync, constants, fstatSync, linkSync, lstatSync, openSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { publicationDiskOrdinals } from './assetPaths.mjs'

export const SHARED_FILE_MIN_BYTES = 64 * 1024
const PREVIOUS_VERSIONS = 2

function readUnchanged(file, byteLength) {
  let fd
  try {
    const named = lstatSync(file, { bigint: true })
    if (!named.isFile() || named.size !== BigInt(byteLength)) return null
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const bytes = readFileSync(fd)
    const stat = fstatSync(fd, { bigint: true })
    return stat.ino === named.ino && stat.dev === named.dev ? { bytes, stat } : null
  } finally { if (fd !== undefined) closeSync(fd) }
}

/**
 * Returns share(relative, target, bytes): true when `target` now names an earlier
 * version's file with exactly these bytes, false when the caller must write it.
 * Sharing only saves space, so any problem means a plain write.
 */
export function createVersionFileSharing({ versionsDir, version, env = process.env, link = linkSync }) {
  if (env.EQB_SHARE_VERSION_FILES === '0') return () => false
  const previous = publicationDiskOrdinals(versionsDir).filter(ordinal => ordinal < BigInt(version))
    .sort((a, b) => (a < b ? 1 : -1)).slice(0, PREVIOUS_VERSIONS)
    .map(ordinal => path.join(versionsDir, `v${ordinal}`))
  return (relative, target, content) => {
    const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content)
    if (bytes.length < SHARED_FILE_MIN_BYTES) return false
    for (const directory of previous) {
      let linked = false
      try {
        const source = path.join(directory, ...relative.split('/'))
        const found = readUnchanged(source, bytes.length)
        if (!found?.bytes.equals(bytes)) continue
        link(source, target)
        linked = true
        const installed = lstatSync(target, { bigint: true })
        if (installed.ino === found.stat.ino && installed.dev === found.stat.dev
          && installed.size === found.stat.size && installed.mtimeNs === found.stat.mtimeNs) {
          chmodSync(target, 0o400)
          return true
        }
      } catch { /* fall through: the caller writes its own copy */ }
      if (linked) rmSync(target, { force: true })
    }
    return false
  }
}
