import { randomUUID } from 'node:crypto'
import { constants, fstatSync, fsyncSync, linkSync, lstatSync, openSync, closeSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { importOwnershipJournal, resolvePaperAssetReadPaths } from '../paper-import/assetPaths.mjs'
import { loadCanonicalSourceAssetRepresentation } from './sourceAssetRepresentation.mjs'
import { canSelectLatest, latestPublicationMatches } from './visibility.mjs'

export { importOwnershipJournal }
export const canonicalOwnershipJournal = '.canonical-latest-swap-v1.json'
const journals = [importOwnershipJournal, canonicalOwnershipJournal]

export function ownershipUnavailable(cause) {
  return Object.assign(new Error('Paper group ownership is unavailable', { cause }),
    { code: 'PAPER_GROUP_OWNERSHIP_UNAVAILABLE', status: 503 })
}

function existingOwnershipJournal(root, paperId, name) {
  const file = path.join(root, paperId, name)
  return lstatSync(file, { throwIfNoEntry: false }) ? file : null
}

export function assertNoOwnershipJournal(root, paperId, ownJournal = null) {
  for (const name of journals) {
    if (name === ownJournal) continue
    const file = existingOwnershipJournal(root, paperId, name)
    if (file) throw new Error(`Unresolved publication journal at ${file}`)
  }
}

export function listOwnershipJournals(root) {
  inspectOwnershipRoot(root)
  const pending = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() && !(entry.isSymbolicLink()
      && statSync(path.join(root, entry.name), { throwIfNoEntry: false })?.isDirectory())) continue
    for (const name of journals) {
      const file = existingOwnershipJournal(root, entry.name, name)
      if (file) pending.push(file)
    }
  }
  return pending.sort()
}

// Recovery owns its lock. A deferred transaction is only a read snapshot
// until SQLite grants a write lock, even when isTransaction is true.
export function withPublicationJournalLock(db, root, paperId, ownJournal, action) {
  if (db.isTransaction) throw new Error('Publication journal lock requires a connection without an active transaction')
  db.exec('BEGIN IMMEDIATE')
  let result
  try {
    // An idle read-only WAL connection can report a transaction here.
    // A write of the unchanged header value proves this lock covers main.
    const { user_version: version } = db.prepare('PRAGMA main.user_version').get()
    if (!Number.isSafeInteger(version)) throw new Error('Invalid main bank user_version')
    db.exec(`PRAGMA main.user_version = ${version}`)
    assertNoOwnershipJournal(root, paperId, ownJournal)
    result = action()
  } catch (error) {
    try { db.exec('ROLLBACK') } catch {}
    throw error
  }
  db.exec('ROLLBACK')
  return result
}

export function publicationPathStamp(stat) {
  return stat && [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
}

export function observePublicationFile(file, { expectedBytes, role = 'evidence', privateFileLimit } = {}) {
  const entry = lstatSync(file, { bigint: true, throwIfNoEntry: false })
  const identity = publicationPathStamp(entry) ?? null
  const assertUnchanged = () => {
    if ((publicationPathStamp(lstatSync(file, { bigint: true, throwIfNoEntry: false })) ?? null) !== identity) {
      throw new Error(`Publication ${role} changed: ${file}`)
    }
  }
  if (!entry) return { bytes: null, identity, assertUnchanged }
  if (!entry.isFile()) {
    const error = new Error(`Invalid publication ${role} path: ${file}`)
    if (entry.isSymbolicLink()) error.code = 'ELOOP'
    throw error
  }
  if (privateFileLimit && (entry.size > BigInt(privateFileLimit) || entry.uid !== BigInt(process.getuid())
    || (entry.mode & 0o077n))) throw new Error(`Invalid private publication ${role}: ${file}`)
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (publicationPathStamp(fstatSync(fd, { bigint: true })) !== identity) {
      throw new Error(`Publication ${role} changed: ${file}`)
    }
    const bytes = readFileSync(fd)
    if (publicationPathStamp(fstatSync(fd, { bigint: true })) !== identity) {
      throw new Error(`Publication ${role} changed: ${file}`)
    }
    assertUnchanged()
    if (expectedBytes && !bytes.equals(expectedBytes)) throw new Error(`Publication ${role} content changed: ${file}`)
    return { bytes, identity, inode: `${entry.dev}:${entry.ino}`, assertUnchanged }
  } finally { closeSync(fd) }
}

export function observePublicationJson(file, options) {
  const observation = observePublicationFile(file, options)
  const value = observation.bytes ? JSON.parse(observation.bytes) : null
  if (observation.bytes && (!value || typeof value !== 'object' || Array.isArray(value))) {
    throw new Error(`Invalid publication ${options?.role ?? 'evidence'}: ${file}`)
  }
  return { ...observation, value }
}

export function observePublicationJournal(file, options) {
  const { value: journal, identity, inode, assertUnchanged } = observePublicationJson(file, { ...options, role: 'journal' })
  return { journal, identity, inode, assertUnchanged }
}

export function writePublicationJournal(file, value, previousObservation = null) {
  const directory = path.dirname(file)
  const temp = path.join(directory, `${path.basename(file)}.${randomUUID()}.tmp`)
  const payload = Buffer.from(`${JSON.stringify(value, null, 2)}\n`)
  const fd = openSync(temp, 'wx', 0o600)
  let installed = false
  let namingAttempted = false
  let inode, stagedStamp
  const entry = name => lstatSync(name, { bigint: true, throwIfNoEntry: false })
  const isPrivate = stat => stat?.isFile() && `${stat.dev}:${stat.ino}` === inode
  try {
    try {
      const opened = fstatSync(fd, { bigint: true })
      inode = `${opened.dev}:${opened.ino}`
      writeFileSync(fd, payload)
      fsyncSync(fd)
      stagedStamp = publicationPathStamp(fstatSync(fd, { bigint: true }))
    } finally { closeSync(fd) }
    if (previousObservation) previousObservation.assertUnchanged()
    namingAttempted = true
    if (previousObservation) {
      renameSync(temp, file)
      installed = true
    } else {
      linkSync(temp, file)
      installed = true
      unlinkSync(temp)
    }
    const parent = openSync(directory, 'r')
    try { fsyncSync(parent) } finally { closeSync(parent) }
    const observation = observePublicationJournal(file, { expectedBytes: payload })
    if (observation.inode !== inode) throw new Error(`Publication journal changed: ${file}`)
    return observation
  } catch (error) {
    if (installed) {
      error.journalInstalled = true
      error.preserveRecoveryState = true
    } else {
      try {
        const privateEntry = entry(temp)
        if (!namingAttempted) {
          if (isPrivate(privateEntry)) unlinkSync(temp)
          if (previousObservation) previousObservation.assertUnchanged()
        } else {
          const named = entry(file)
          if (isPrivate(named) && (previousObservation ? !privateEntry : (!privateEntry || isPrivate(privateEntry)))) {
            const observation = observePublicationJournal(file, { expectedBytes: payload })
            if (observation.inode !== inode) throw new Error('Publication journal installation changed')
            error.journalInstalled = true
            error.preserveRecoveryState = true
          } else {
            if (!isPrivate(privateEntry) || publicationPathStamp(privateEntry) !== stagedStamp) {
              throw new Error('Uncertain private publication journal')
            }
            if (previousObservation) {
              previousObservation.assertUnchanged()
              error.previousJournalObservation = previousObservation
            } else if (named) throw new Error('Uncertain named publication journal')
            unlinkSync(temp)
          }
        }
      } catch (cause) {
        if (namingAttempted) error.journalInstalled = true
        error.preserveRecoveryState = true
        if (!error.cause && cause !== error) error.cause = cause
        if (!namingAttempted && cause.code === 'ELOOP') error.code = cause.code
      }
    }
    throw error
  }
}

export function inspectOwnershipRoot(root) {
  const info = statSync(root, { bigint: true })
  if (!info.isDirectory()) throw new Error(`Invalid paper-assets root: ${root}`)
  return info
}

class InvalidAsset extends Error {}

function inspectStable(root, paperId, action, metrics) {
  root = path.resolve(root)
  if (path.basename(paperId) !== paperId || !paperId || ['.', '..'].includes(paperId)) {
    throw new Error('Invalid ownership paper path')
  }
  const paperDir = path.join(root, paperId)
  const observed = new Map()
  const data = new Map()
  const json = new Map()
  const rootBefore = inspectOwnershipRoot(root)
  function identify(file) {
    const named = lstatSync(file, { bigint: true, throwIfNoEntry: false })
    const resolved = named?.isSymbolicLink() ? statSync(file, { bigint: true, throwIfNoEntry: false }) : named
    return { named, resolved }
  }
  const inspect = (file) => {
    if (file === root) return { named: rootBefore, resolved: rootBefore }
    if (!observed.has(file)) {
      const parent = inspect(path.dirname(file))
      observed.set(file, parent.resolved?.isDirectory() ? identify(file) : {})
    }
    return observed.get(file)
  }
  function read(file) {
    if (!data.has(file)) {
      const expected = inspect(file).resolved
      if (!expected?.isFile()) {
        data.set(file, null)
      } else {
        const fd = openSync(file, 'r')
        try {
          if (publicationPathStamp(fstatSync(fd, { bigint: true })) !== publicationPathStamp(expected)) {
            throw new Error(`Asset identity changed: ${file}`)
          }
          const bytes = readFileSync(fd)
          if (publicationPathStamp(fstatSync(fd, { bigint: true })) !== publicationPathStamp(expected)) {
            throw new Error(`Asset content changed: ${file}`)
          }
          if (metrics) {
            metrics.files += 1
            metrics.bytes += bytes.byteLength
            if (path.basename(file) === 'paper-asset.json') metrics.representations += 1
          }
          data.set(file, bytes)
        } finally { closeSync(fd) }
      }
    }
    return data.get(file)
  }
  function readJson(file) {
    if (!json.has(file)) {
      const bytes = read(file)
      try {
        json.set(file, bytes ? JSON.parse(bytes) : null)
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error
        json.set(file, null)
      }
    }
    return json.get(file)
  }
  const exists = file => Boolean(inspect(file).resolved)
  function extract(paths) {
    if (!exists(paths.assetPath)) return { disposition: 'absent', header: null, groups: [] }
    try {
      const sourceAsset = readJson(paths.assetPath)
      const { asset } = loadCanonicalSourceAssetRepresentation({
        sourceAsset, versionDir: paths.baseDir,
        reject(message) { throw new InvalidAsset(message) },
        readEvidence(file) {
          const bytes = read(file)
          if (bytes && metrics) metrics.shaBytes += bytes.byteLength
          return bytes
        },
        label: 'Paper group ownership asset',
      })
      const groups = asset.content.groups
      return {
        disposition: 'parsed', asset, sourceAsset, baseDir: paths.baseDir,
        header: typeof asset.paper?.paperId === 'string' ? asset.paper.paperId : null,
        groups: groups && typeof groups === 'object'
          ? Object.keys(groups).filter(id => groups[id]).sort() : [],
      }
    } catch (error) {
      if (!(error instanceof InvalidAsset)) throw error
      return { disposition: 'ignored_invalid', header: null, groups: [] }
    }
  }
  const paperInfo = inspect(paperDir).named
  const result = paperInfo?.isDirectory() ? action({ root, exists, readJson, extract })
    : { disposition: 'absent', header: null, groups: [] }
  for (const [file, before] of observed) {
    const parent = inspect(path.dirname(file))
    const after = parent.resolved?.isDirectory() ? identify(file) : {}
    if (publicationPathStamp(before.named) !== publicationPathStamp(after.named) || publicationPathStamp(before.resolved) !== publicationPathStamp(after.resolved)) {
      throw new Error(`Asset changed during ownership inspection: ${file}`)
    }
  }
  const rootAfter = inspectOwnershipRoot(root)
  if (rootBefore.dev !== rootAfter.dev || rootBefore.ino !== rootAfter.ino || rootBefore.ctimeNs !== rootAfter.ctimeNs) {
    throw new Error(`Asset root changed during ownership inspection: ${root}`)
  }
  return result
}

export function sameOwnership(left, right) {
  return left.disposition === right.disposition && left.header === right.header
    && left.groups.length === right.groups.length && left.groups.every((id, index) => id === right.groups[index])
}

export function inspectBoundOwnership(root, paperId, row, { current = false, reconcile = false, metrics } = {}) {
  if (!/^v[1-9]\d*$/.test(row.version_name)) throw new Error('Invalid ownership binding path')
  return inspectStable(root, paperId, ({ root, exists, readJson, extract }) => {
    const latest = resolvePaperAssetReadPaths(root, paperId, 'latest')
    const archived = resolvePaperAssetReadPaths(root, paperId, row.version_name)
    const latestMatches = current && canSelectLatest(row) && exists(latest.assetPath)
      && latestPublicationMatches(latest, paperId, row, readJson)
    if (!latestMatches) return { ...extract(archived), selectedPath: archived.assetPath }

    const selected = extract(latest)
    const archivedExists = reconcile && exists(archived.assetPath)
    if (archivedExists && !sameOwnership(selected, extract(archived))) {
      throw new Error(`Version and latest ownership disagree for ${paperId} ${row.version_name}`)
    }
    return { ...selected, selectedPath: latest.assetPath,
      missingArchivePath: reconcile && !archivedExists ? archived.assetPath : null }
  }, metrics)
}

export function inspectOfflineOwnership(root, paperId) {
  return inspectStable(root, paperId, ({ root, extract, exists }) =>
    extract(resolvePaperAssetReadPaths(root, paperId, null, { scanVersions: false, assetExists: exists })))
}

export function mergeGroupClaim(matches, id, paperId, evidence) {
  if (evidence.header !== paperId || matches.has(id)) matches.set(id, { identityConflict: true })
  else matches.set(id, { paperId, asset: evidence.asset, group: evidence.asset?.content.groups[id], evidence })
}
