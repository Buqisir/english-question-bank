// BUB-752: consecutive revisions of a paper repeat almost all their bytes (recordings, page
// images). Downloading every file of every revision filled the server's uplink and slowed the
// site, so production files are kept by sha256 and only content nobody has yet is fetched.
//
// The cache is in the folder all project threads share, or in the home directory where there is
// none. Copies are gzipped because that folder rewrites .mp3 and .png files. What is read is
// checked against the digest asked for; a missing, full or damaged cache only means a download.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'
import { isLocalReviewOrigin } from './review-target.mjs'

export const CACHED_FILE_MIN_BYTES = 16 * 1024
const KEEP_MS = 14 * 24 * 3600 * 1000
const SHARED_FOLDER = '/mnt/project-files/revision-cache'

/** EQB_REVIEW_FILE_CACHE: a directory, or `off`. A local server (tests, local review) has no cache of its own. */
export function reviewFileCacheDirectory(origin, env = process.env) {
  if (env.EQB_REVIEW_FILE_CACHE) return env.EQB_REVIEW_FILE_CACHE === 'off' ? null : env.EQB_REVIEW_FILE_CACHE
  if (isLocalReviewOrigin(origin) || env.NODE_TEST_CONTEXT) return null // fixtures stay out of the shared folder
  return path.join(existsSync(SHARED_FOLDER) ? SHARED_FOLDER : path.join(homedir(), '.cache/eqb-review-files'), 'by-sha256')
}

export function createReviewFileCache(directory, now = Date.now) {
  const locate = file => {
    const hex = /^sha256:([a-f0-9]{64})$/u.exec(file.sha256)?.[1]
    return directory && hex && file.byteLength >= CACHED_FILE_MIN_BYTES
      ? { hex, target: path.join(directory, hex.slice(0, 2), `${hex}.gz`) } : null
  }
  return {
    read(file) {
      const entry = locate(file)
      if (!entry) return null
      let stored
      try { stored = readFileSync(entry.target) } catch { return null }
      try {
        const bytes = gunzipSync(stored, { maxOutputLength: file.byteLength })
        if (bytes.length === file.byteLength && createHash('sha256').update(bytes).digest('hex') === entry.hex) return bytes
      } catch { /* damaged */ }
      try { rmSync(entry.target, { force: true }) } catch { /* the download goes on */ }
      return null
    },
    write(file, readBytes) {
      const entry = locate(file)
      if (!entry || existsSync(entry.target)) return
      const shard = path.dirname(entry.target)
      const temporary = path.join(shard, `${entry.hex}.${randomUUID()}.tmp`)
      try {
        const bytes = readBytes()
        if (createHash('sha256').update(bytes).digest('hex') !== entry.hex) return
        mkdirSync(shard, { recursive: true })
        writeFileSync(temporary, gzipSync(bytes, { level: 1 }), { flag: 'wx' })
        renameSync(temporary, entry.target)
        for (const name of readdirSync(shard)) {
          const old = path.join(shard, name)
          if (/^[a-f0-9]{64}\..*(gz|tmp)$/u.test(name) && now() - statSync(old).mtimeMs > KEEP_MS) rmSync(old, { force: true })
        }
      } catch { /* the transfer itself succeeded */ } finally { try { rmSync(temporary, { force: true }) } catch { /* same */ } }
    },
  }
}
