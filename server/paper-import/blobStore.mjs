import {
  createReadStream, constants, openSync, closeSync, fstatSync, readSync,
  mkdirSync, linkSync, unlinkSync, lstatSync,
} from 'node:fs'
import { chmod, lstat, mkdir, open as openFile, readFile, writeFile, link, unlink, rename } from 'node:fs/promises'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { S3Client, GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { readReviewFileSync, reviewFileAtRest } from '../import-review/reviewFileAtRest.mjs'
import { assertPaperStorageMounted } from './paperStorageMount.mjs'

// Private, content-addressed storage. No bucket administration, deletion,
// public URL, or fallback from a configured remote store to local files.
const MAX_BYTES = 512 * 1024 * 1024
function checkDescriptor(file) {
  if (!/^sha256:[a-f0-9]{64}$/.test(file?.sha256 || '')
    || !Number.isSafeInteger(file.byteLength) || file.byteLength < 0 || file.byteLength > MAX_BYTES) {
    throw new Error('Invalid immutable blob descriptor')
  }
}
function checked(bytes, file) {
  checkDescriptor(file)
  if (bytes.length !== file.byteLength || sha256(bytes) !== file.sha256) throw new Error('Immutable blob byte integrity failure')
  return bytes
}

async function checkFile(filePath, file) {
  checkDescriptor(file)
  const stat = await lstat(filePath)
  if (!stat.isFile() || stat.size !== file.byteLength) throw new Error('Immutable blob byte integrity failure')
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of createReadStream(filePath)) {
    size += chunk.length
    if (size > file.byteLength) throw new Error('Immutable blob byte integrity failure')
    hash.update(chunk)
  }
  if (size !== file.byteLength || `sha256:${hash.digest('hex')}` !== file.sha256) {
    throw new Error('Immutable blob byte integrity failure')
  }
}

function checkLocalFile(filePath, file) {
  checkDescriptor(file)
  let fd
  try {
    fd = openSync(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size !== file.byteLength) return false
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(64 * 1024)
    let length
    let size = 0
    while ((length = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      size += length
      if (size > file.byteLength) return false
      hash.update(buffer.subarray(0, length))
    }
    return size === file.byteLength && `sha256:${hash.digest('hex')}` === file.sha256 ? stat : false
  } catch (error) {
    if (['ENOENT', 'ELOOP'].includes(error.code)) return false
    throw error
  } finally { if (fd !== undefined) closeSync(fd) }
}

// BUB-492: the same check without holding the event loop (POST revisions hashed 40–70 MB of reused MP3/PDF
// blobs with readSync on the main thread, 0.5–0.8 s per upload on prod). Hashing now yields, so the file may
// change meanwhile: after the hash the open descriptor and the path must still name the same unchanged file
// (dev, inode, size, mtime), or the check fails.
const sameFileState = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs
async function checkLocalFileAsync(filePath, file, { afterHash } = {}) {
  checkDescriptor(file)
  let handle
  try {
    handle = await openFile(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size !== file.byteLength) return false
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(256 * 1024)
    let size = 0
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null)
      if (bytesRead === 0) break
      size += bytesRead
      if (size > file.byteLength) return false
      hash.update(buffer.subarray(0, bytesRead))
    }
    if (size !== file.byteLength || `sha256:${hash.digest('hex')}` !== file.sha256) return false
    await afterHash?.()
    const [after, atPath] = [await handle.stat(), await lstat(filePath)]
    // ctime too here (utimes can put an old mtime back); not after linking, which itself changes ctime.
    const unchanged = other => sameFileState(stat, other) && other.ctimeMs === stat.ctimeMs
    return unchanged(after) && unchanged(atPath) ? stat : false
  } catch (error) {
    if (['ENOENT', 'ELOOP'].includes(error.code)) return false
    throw error
  } finally { await handle?.close() }
}

// B1 (health check 2026-12-09): playback is served by byte range from disk or
// R2 instead of reading the whole blob into memory and re-hashing it on every
// request (each Range and HEAD did). Integrity is still proven by a full
// sha256 over the stored bytes, once per process per stored file identity:
// local (dev, inode, size, mtime) — an opened descriptor must match a verified
// identity before any byte is sent — or the content address for R2, whose
// objects are immutable and private. Bounded so a long-lived process cannot grow it.
const VERIFIED_LIMIT = 2048
const verifiedIdentities = new Map()
const verifications = new Map()
const verifiedEtags = new Map() // R2 verified key -> ETag of the proven object
function rememberVerified(identity) {
  verifiedIdentities.delete(identity)
  verifiedIdentities.set(identity, true)
  if (verifiedIdentities.size > VERIFIED_LIMIT) {
    const oldest = verifiedIdentities.keys().next().value
    verifiedIdentities.delete(oldest)
    verifiedEtags.delete(oldest)
  }
}
function verifyOnce(identity, verify) {
  if (verifiedIdentities.has(identity)) return Promise.resolve()
  let pending = verifications.get(identity)
  if (!pending) {
    pending = verify().then(() => rememberVerified(identity))
      .finally(() => verifications.delete(identity))
    verifications.set(identity, pending)
  }
  return pending
}
async function hashStream(stream, file) {
  const hash = createHash('sha256')
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    if (size > file.byteLength) throw new Error('Immutable blob byte integrity failure')
    hash.update(chunk)
  }
  if (size !== file.byteLength || `sha256:${hash.digest('hex')}` !== file.sha256) {
    throw new Error('Immutable blob byte integrity failure')
  }
}
// Test seam: forget verified identities (a verify script corrupts a blob in place).
export function resetVerifiedBlobIdentities() {
  verifiedIdentities.clear()
  verifiedEtags.clear()
}

export function createBlobStore({ backend = 'local', rootDir, bucket, endpoint, credentials, client, storageEnv = process.env,
  remoteHeaderTimeoutMs = 120_000 } = {}) {
  if (!['local', 'r2'].includes(backend)) throw new Error('Unknown file-storage backend')
  if (backend === 'local' && !rootDir) throw new Error('Private blob directory is required')
  if (backend === 'r2' && (!bucket || !endpoint || (!client && (!credentials?.accessKeyId || !credentials?.secretAccessKey)))) {
    throw new Error('R2 file storage is selected but not fully configured')
  }
  const s3 = backend === 'r2' ? client || new S3Client({ region: 'auto', endpoint, credentials,
    maxAttempts: 1, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED' }) : null
  const key = file => { checkDescriptor(file); return `eqb-blobs/v1/sha256/${file.sha256.slice(7)}` }
  const identity = backend === 'local' ? 'local' : `r2:${new URL(endpoint).host}/${bucket}`
  async function get(file, { signal } = {}) {
    const name = key(file)
    if (!s3) {
      assertPaperStorageMounted([rootDir], storageEnv)
      return checked(await readFile(path.join(rootDir, name), { signal }), file)
    }
    const deadline = AbortSignal.timeout(120_000)
    const abortSignal = signal ? AbortSignal.any([signal, deadline]) : deadline
    const result = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: name }), { abortSignal })
    const body = result.Body
    // Let iteration report the abort after closing the body, even if a custom
    // client returned headers as cancellation was already being delivered.
    const abort = () => body?.destroy()
    abortSignal.addEventListener('abort', abort, { once: true })
    try {
      abortSignal.throwIfAborted()
      if (result.ContentLength !== file.byteLength) throw new Error('Remote blob length mismatch')
      const chunks = []
      let size = 0
      for await (const chunk of body) {
        abortSignal.throwIfAborted()
        size += chunk.length
        if (size > file.byteLength) throw new Error('Remote blob exceeds its bound')
        chunks.push(chunk)
      }
      abortSignal.throwIfAborted()
      return checked(Buffer.concat(chunks), file)
    } catch (error) {
      abortSignal.throwIfAborted()
      throw error
    } finally {
      abortSignal.removeEventListener('abort', abort)
      if (!body?.readableEnded) body?.destroy()
    }
  }
  // A byte-range source over one immutable blob: { byteLength, open(start, end) }.
  // open() resolves to a readable of exactly bytes start..end (inclusive), after
  // the whole blob has been proven once against its descriptor (see above).
  function rangeSource(file) {
    const name = key(file)
    if (!s3) {
      assertPaperStorageMounted([rootDir], storageEnv)
      const filePath = path.join(rootDir, name)
      return {
        byteLength: file.byteLength,
        async open(start, end) {
          const handle = await openFile(filePath, constants.O_RDONLY | constants.O_NOFOLLOW)
          try {
            const stat = await handle.stat()
            if (!stat.isFile() || stat.size !== file.byteLength) throw new Error('Immutable blob byte integrity failure')
            const identity = `local:${file.sha256}:${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}`
            await verifyOnce(identity, async () => {
              const verifier = await openFile(filePath, constants.O_RDONLY | constants.O_NOFOLLOW)
              try {
                const again = await verifier.stat()
                if (again.dev !== stat.dev || again.ino !== stat.ino) throw new Error('Immutable blob byte integrity failure')
                await hashStream(verifier.createReadStream({ autoClose: false }), file)
              } finally { await verifier.close() }
            })
            return handle.createReadStream({ start, end })
          } catch (error) {
            await handle.close().catch(() => {})
            throw error
          }
        },
      }
    }
    // The 120 s deadline covers the request until R2 answers with headers only:
    // the body is then piped to a browser that may read slowly (a paused
    // <audio> stops reading), and a whole-request abort would truncate a 206
    // that is already on the wire. A closed client destroys the body instead.
    const fetchRange = async (range, length, ifMatch) => {
      const controller = new AbortController()
      const deadline = setTimeout(() => controller.abort(new Error('Remote blob request timed out')), remoteHeaderTimeoutMs)
      let result
      try {
        result = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: name,
          ...(range ? { Range: range } : {}), ...(ifMatch ? { IfMatch: ifMatch } : {}) }), { abortSignal: controller.signal })
      } finally { clearTimeout(deadline) }
      if (result.ContentLength !== length || (ifMatch && result.ETag && result.ETag !== ifMatch)) {
        result.Body?.destroy?.()
        throw Object.assign(new Error('Remote blob length mismatch'), { code: 'REMOTE_BLOB_CHANGED' })
      }
      return result
    }
    const verifiedKey = `r2:${identity}:${file.sha256}`
    return {
      byteLength: file.byteLength,
      async open(start, end) {
        await verifyOnce(verifiedKey, async () => {
          const { Body: body, ETag } = await fetchRange(null, file.byteLength)
          try { await hashStream(body, file) } finally { if (!body?.readableEnded) body?.destroy?.() }
          // Later ranges must come from the very object version that was proven.
          if (ETag) verifiedEtags.set(verifiedKey, ETag)
          else verifiedEtags.delete(verifiedKey)
        })
        const ifMatch = verifiedEtags.get(verifiedKey)
        try {
          return (await fetchRange(`bytes=${start}-${end}`, end - start + 1, ifMatch)).Body
        } catch (error) {
          // The object changed since it was proven (412 / ETag mismatch): forget
          // the proof so the next request verifies the new version once more.
          const status = error?.$metadata?.httpStatusCode
          if (ifMatch && (status === 412 || error?.name === 'PreconditionFailed' || error?.code === 'REMOTE_BLOB_CHANGED')) {
            verifiedIdentities.delete(verifiedKey)
            verifiedEtags.delete(verifiedKey)
          }
          throw error
        }
      },
    }
  }

  async function put(bytes, mediaType = 'application/octet-stream') {
    const file = { sha256: sha256(bytes), byteLength: bytes.length, mediaType }
    const name = key(file)
    if (s3) {
      try {
        await s3.send(new PutObjectCommand({ Bucket: bucket, Key: name, Body: bytes,
          IfNoneMatch: '*', ContentLength: bytes.length, ContentType: mediaType,
          CacheControl: 'private, no-store', ChecksumSHA256: Buffer.from(file.sha256.slice(7), 'hex').toString('base64'),
        }), { abortSignal: AbortSignal.timeout(120_000) })
      } catch (error) {
        // A lost response is UNKNOWN, not proof of failure. Reconcile by reading
        // the same content address; never overwrite or repeat a blind PUT.
        try { await get(file); return file } catch { throw error }
      }
    } else {
      assertPaperStorageMounted([rootDir], storageEnv)
      const target = path.join(rootDir, name)
      try {
        await checkFile(target, file)
        return file
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
      }
      await mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
      const temporary = `${target}.${randomUUID()}.tmp`
      await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 })
      try {
        try { await link(temporary, target) } catch (error) { if (error.code !== 'EEXIST') throw error }
      } finally { await unlink(temporary) }
    }
    await get(file) // HEAD/ETag is not an actual-byte proof.
    return file
  }

  // Transfers an exclusively owned upload temporary into immutable local
  // custody. Both paths must be on the same filesystem; EXDEV is a configuration
  // failure, not permission to silently retain another full copy. Callers must
  // never edit the adopted file in place, including after its final rename.
  async function adoptLocalFile(filePath, file) {
    assertPaperStorageMounted([rootDir, path.dirname(filePath)], storageEnv)
    const target = path.join(rootDir, key(file))
    await checkFile(filePath, file)
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 })
    await chmod(filePath, 0o400)
    try { await link(filePath, target) } catch (error) { if (error.code !== 'EEXIST') throw error }
    await checkFile(target, file)
    const temporary = `${filePath}.blob-${randomUUID()}`
    try {
      await link(target, temporary)
      await rename(temporary, filePath)
    } finally {
      await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error })
    }
  }
  // Internal local-only reuse. Hash outside SQLite transactions, reject symlinks,
  // and install without replacing any existing destination. No EXDEV copying.
  function reuseLocalFile(destination, file) {
    assertPaperStorageMounted([rootDir, path.dirname(destination)], storageEnv)
    const source = path.join(rootDir, key(file))
    const verified = checkLocalFile(source, file)
    if (!verified) return false
    const sameInode = candidate => candidate.isFile() && candidate.dev === verified.dev
      && candidate.ino === verified.ino && candidate.size === file.byteLength
    mkdirSync(path.dirname(destination), { recursive: true })
    const temporary = `${destination}.reuse-${randomUUID()}`
    try {
      linkSync(source, temporary)
      if (!sameInode(lstatSync(temporary))) return false
      try { linkSync(temporary, destination) } catch (error) {
        if (error.code !== 'EEXIST') throw error
      }
      const installed = lstatSync(destination)
      if (!installed.isFile()) return false
      return sameInode(installed) || Boolean(checkLocalFile(destination, file))
    } finally {
      try { unlinkSync(temporary) } catch (error) { if (error.code !== 'ENOENT') throw error }
    }
  }
  // BUB-492: async twin of reuseLocalFile for the main thread (the sealing worker keeps the sync one).
  async function reuseLocalFileAsync(destination, file, { afterHash } = {}) {
    assertPaperStorageMounted([rootDir, path.dirname(destination)], storageEnv)
    const source = path.join(rootDir, key(file))
    const verified = await checkLocalFileAsync(source, file, { afterHash })
    if (!verified) return false
    const sameInode = candidate => candidate.isFile() && sameFileState(candidate, verified)
    await mkdir(path.dirname(destination), { recursive: true })
    const temporary = `${destination}.reuse-${randomUUID()}`
    try {
      // Linking pins the verified inode; anything swapped in since the hash fails sameInode.
      await link(source, temporary)
      if (!sameInode(await lstat(temporary))) return false
      try { await link(temporary, destination) } catch (error) {
        if (error.code !== 'EEXIST') throw error
      }
      const installed = await lstat(destination)
      if (!installed.isFile()) return false
      return sameInode(installed) || Boolean(await checkLocalFileAsync(destination, file))
    } finally {
      try { await unlink(temporary) } catch (error) { if (error.code !== 'ENOENT') throw error }
    }
  }
  // Presence and length only, no bytes read (readiness probe, health check O2).
  async function has(file, { signal } = {}) {
    const name = key(file)
    if (!s3) {
      assertPaperStorageMounted([rootDir], storageEnv)
      try {
        const stat = await lstat(path.join(rootDir, name))
        return stat.isFile() && stat.size === file.byteLength
      } catch (error) {
        if (error.code === 'ENOENT') return false
        throw error
      }
    }
    try {
      const result = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: name }),
        { abortSignal: signal || AbortSignal.timeout(10_000) })
      return result.ContentLength === file.byteLength
    } catch (error) {
      if (error?.$metadata?.httpStatusCode === 404 || error?.name === 'NotFound') return false
      throw error
    }
  }
  return { identity, get, has, put, rangeSource, ...(!s3 ? { adoptLocalFile, reuseLocalFile, reuseLocalFileAsync } : {}) }
}

export function configuredBlobStore(env = process.env) {
  return createBlobStore({ backend: env.QUESTION_BANK_FILE_STORE || 'local',
    rootDir: env.QUESTION_BANK_BLOB_ROOT || path.resolve(import.meta.dirname, '../../data/published-blobs'),
    storageEnv: env,
    endpoint: env.QUESTION_BANK_R2_ENDPOINT, bucket: env.QUESTION_BANK_R2_BUCKET,
    credentials: { accessKeyId: env.QUESTION_BANK_R2_ACCESS_KEY_ID, secretAccessKey: env.QUESTION_BANK_R2_SECRET_ACCESS_KEY },
  })
}

export async function archiveReviewFiles({ rootDir, manifest, blobStore }) {
  const files = {}
  for (const descriptor of manifest.files) {
    if (typeof descriptor.path !== 'string' || descriptor.path.includes('..') || descriptor.path.includes('\\')
      || path.isAbsolute(descriptor.path)) throw new Error('Invalid Review file path')
    // Storage rule S4: a compressed revision file is archived as its original bytes.
    const whole = path.join(rootDir, descriptor.path)
    const bytes = checked(reviewFileAtRest(whole, descriptor.path)?.compressed
      ? readReviewFileSync(whole, descriptor.path, descriptor) : await readFile(whole), descriptor)
    files[descriptor.path] = await blobStore.put(bytes, descriptor.mediaType)
  }
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest)}\n`)
  const reviewManifest = await blobStore.put(manifestBytes, 'application/json')
  return { schemaVersion: 'review-file-storage-v1', store: blobStore.identity,
    bundleDigest: manifest.bundleDigest, reviewManifest, files }
}

function storedPlaybackFile({ db, consumption, blobStore }) {
  if (!consumption.listeningAudio) throw new Error('This publication has no listening audio')
  const runs = db.prepare(`SELECT publish_report_json FROM paper_import_runs
    WHERE paper_id = ? AND asset_version = ? AND status = 'published'`).all(consumption.paperId, consumption.sourceAssetVersion)
  if (runs.length > 1) throw new Error('Ambiguous audio publication')
  const report = runs.length ? JSON.parse(runs[0].publish_report_json) : null
  if (!report?.fileStorage) return null // immutable pre-storage publications
  const storage = report.fileStorage
  if (report.canonicalPublicationDigest !== consumption.publicationDigest
    || storage.schemaVersion !== 'review-file-storage-v1' || storage.store !== blobStore.identity
    || storage.bundleDigest !== report.pdfProducts?.bundleDigest) throw new Error('Audio storage binding differs from the publication')
  const file = Object.values(storage.files).find(file => file.sha256 === consumption.listeningAudio.sha256
    && file.byteLength === consumption.listeningAudio.byteLength && file.mediaType === 'audio/mpeg')
  if (!file) throw new Error('Published playback is absent from formal storage')
  return file
}

// Resolves the stored playback descriptor for a publication (null for
// immutable pre-storage publications) and returns a byte-range source over it.
export function storedPlaybackSource({ db, consumption, blobStore = configuredBlobStore() }) {
  const file = storedPlaybackFile({ db, consumption, blobStore })
  return file ? blobStore.rangeSource(file) : null
}
