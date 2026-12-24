// BUB-584: check a stored revision file against its manifest digest without
// holding the event loop, then send exactly the file that was checked. The file
// is opened once; it is hashed in small asynchronous reads and, only after the
// digest matches, streamed from the same handle. So a file replaced on disk in
// between is never sent, and a changed file fails before any header or byte.
import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { createGunzip } from 'node:zlib'

export const VERIFY_CHUNK_BYTES = 256 * 1024

const digestOf = hash => `sha256:${hash.digest('hex')}`

/**
 * Hashes the file behind `handle`; one short piece of work per read. `into`
 * (a Buffer of `byteLength`) also keeps the bytes, so they are read once.
 */
async function digestHandle(handle, { signal, into = null } = {}) {
  const hash = createHash('sha256')
  const scratch = into ? null : Buffer.allocUnsafe(VERIFY_CHUNK_BYTES)
  for (let position = 0; ;) {
    signal?.throwIfAborted()
    const target = into ? into.subarray(position, position + VERIFY_CHUNK_BYTES) : scratch
    if (!target.length) break
    const { bytesRead } = await handle.read(target, 0, target.length, position)
    if (!bytesRead) break
    hash.update(target.subarray(0, bytesRead))
    position += bytesRead
  }
  return digestOf(hash)
}

// A FileHandle read stream that must not close its handle would keep it
// referenced and block handle.close(), so read the pieces directly.
async function* handleChunks(handle, signal) {
  for (let position = 0; ;) {
    signal?.throwIfAborted()
    const chunk = Buffer.allocUnsafe(VERIFY_CHUNK_BYTES)
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, position)
    if (!bytesRead) return
    position += bytesRead
    yield chunk.subarray(0, bytesRead)
  }
}

/**
 * Decompresses off the event loop and hashes piece by piece. Output past
 * `byteLength` stops it, like gunzipReviewFile. The pieces are not joined: one
 * join of a 65 MB file is itself a stall.
 */
async function digestCompressedHandle(handle, byteLength, { signal, chunks = null } = {}) {
  const hash = createHash('sha256')
  let total = 0
  let oversized = null
  await pipeline(Readable.from(handleChunks(handle, signal)), createGunzip({ chunkSize: VERIFY_CHUNK_BYTES }),
    async (output) => {
      for await (const chunk of output) {
        total += chunk.length
        if (total > byteLength + 1) {
          oversized = Object.assign(new RangeError(`Cannot create a Buffer larger than ${byteLength + 1} bytes`),
            { code: 'ERR_BUFFER_TOO_LARGE' })
          throw oversized
        }
        hash.update(chunk)
        chunks?.push(chunk)
      }
    }, { signal }).catch((error) => { throw oversized ?? error }) // Node 22 reports the stopped input instead
  return { sha256: digestOf(hash), byteLength: total }
}

// Bytes already in memory go out one piece per turn: a fast client would
// otherwise take the whole file in a single turn of the event loop.
async function* sendChunks(chunks) {
  for (const chunk of chunks) {
    yield chunk
    await nextTurn()
  }
}

const undecodable = error => /^Z_/.test(error?.code || '') || error?.code === 'ERR_BUFFER_TOO_LARGE'

/** Digest of the original bytes, or null when a compressed file cannot be decoded. */
export async function storedReviewFileDigest(atRest, file, { signal } = {}) {
  const handle = await open(atRest.filePath, 'r')
  try {
    if (!atRest.compressed) return await digestHandle(handle, { signal })
    return (await digestCompressedHandle(handle, file.byteLength, { signal })).sha256
  } catch (error) {
    // Undecodable or oversized output means changed bytes; I/O errors surface.
    if (undecodable(error)) return null
    throw error
  } finally { await handle.close() }
}

/**
 * Opens and checks one stored file. Resolves only when the bytes match:
 *   stream(start, end)  one readable of the checked file; it owns the handle
 *   bytes()             the whole file, when opened with `keepBytes`
 *   close()             releases the handle; safe to call more than once, and
 *                       leaves a handle alone that stream() has taken over
 * `changed()` builds the error for a file that differs from the manifest.
 */
export async function openVerifiedReviewFile({ atRest, file, changed, signal, keepBytes = false }) {
  if (!atRest) throw changed()
  const handle = await open(atRest.filePath, 'r')
  let owned = true
  const close = async () => {
    if (!owned) return
    owned = false
    await handle.close()
  }
  try {
    if (atRest.compressed) {
      const chunks = []
      let result
      try {
        result = await digestCompressedHandle(handle, file.byteLength, { signal, chunks })
      } catch (error) {
        if (!undecodable(error)) throw error
        throw Object.assign(new Error(`Compressed Review file is unreadable: ${error.message}`),
          { code: 'IMPORT_REVIEW_FILE_DIGEST_MISMATCH', reasonCode: 'SEALED_FILE_CHANGED' })
      }
      if (result.byteLength !== file.byteLength || result.sha256 !== file.sha256) throw changed()
      await close()
      return { compressed: true, stream: () => Readable.from(sendChunks(chunks), { objectMode: false }),
        bytes: () => Buffer.concat(chunks), close }
    }
    if ((await handle.stat()).size !== file.byteLength) throw changed()
    const into = keepBytes ? Buffer.allocUnsafe(file.byteLength) : null
    if (await digestHandle(handle, { signal, into }) !== file.sha256) throw changed()
    signal?.throwIfAborted()
    return { compressed: false, bytes: () => into, close,
      stream: (start, end) => {
        if (!owned) throw new Error('The verified Review file is already closed or streaming')
        owned = false
        return handle.createReadStream({ start: start ?? 0, ...(end === undefined ? {} : { end }),
          highWaterMark: VERIFY_CHUNK_BYTES })
      } }
  } catch (error) {
    await close()
    throw error
  }
}
