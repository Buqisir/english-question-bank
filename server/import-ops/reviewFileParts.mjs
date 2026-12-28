import { createHash } from 'node:crypto'
import { constants, createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, rmdirSync } from 'node:fs'
import { open, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { buffer } from 'node:stream/consumers'
import { decodedUploadBody } from './decodedUploadBody.mjs'

export const FILE_PART_BYTES = 1024 * 1024

function partError(message, status = 400, code = 'IMPORT_REVIEW_FILE_PART_INVALID') {
  return Object.assign(new Error(message), { code, status })
}

// A sibling of all revision roots, outside the namespace of every manifest.
function revisionParts(directory) {
  return path.join(path.dirname(directory), '.review-upload-parts', path.basename(directory))
}

function fileParts(directory, file) {
  const key = createHash('sha256').update(JSON.stringify([file.path, file.sha256, file.byteLength])).digest('hex')
  return path.join(revisionParts(directory), key)
}

export function discardRevisionParts(directory) {
  rmSync(revisionParts(directory), { recursive: true, force: true })
}

export function discardFileParts(directory, file) {
  const parts = fileParts(directory, file)
  if (!existsSync(parts)) return
  rmSync(parts, { recursive: true, force: true })
  try { rmdirSync(revisionParts(directory)) } catch (error) {
    if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error
  }
}

function rangeFor(headers, total) {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(headers['content-range'])
  if (!match || total <= FILE_PART_BYTES) throw partError('Invalid Content-Range for review file')
  const [, start, end, length] = match.map(Number)
  const size = Math.min(FILE_PART_BYTES, total - start)
  if (length !== total || start >= total || start % FILE_PART_BYTES !== 0
    || end !== start + size - 1
    // An encoded part's Content-Length is its compressed size; decodedUploadBody checks the original one.
    || (headers['content-encoding'] === undefined && Number(headers['content-length']) !== size)) {
    throw partError('Range and Content-Length must describe one aligned manifest file part')
  }
  return { start, end, size }
}

function canAppend(stat, offset, total) {
  return stat?.isFile() && stat.nlink === 1 && (stat.mode & 0o200) !== 0
    && stat.size >= offset && stat.size <= Math.min(total, offset + FILE_PART_BYTES)
}

function committedOffset(receipt, data, total) {
  const checkpoint = lstatSync(receipt, { throwIfNoEntry: false })
  if (!checkpoint?.isFile() || checkpoint.size === 0 || checkpoint.size > String(total).length) return 0
  const text = readFileSync(receipt, 'utf8')
  const offset = Number(text)
  if (!Number.isSafeInteger(offset) || String(offset) !== text || offset <= 0 || offset > total) return 0
  const stat = lstatSync(data, { throwIfNoEntry: false })
  // Adoption may already have made a complete file read-only or hard-linked it.
  if (offset === total) return stat?.isFile() && stat.size === total ? total : 0
  return offset % FILE_PART_BYTES === 0 && canAppend(stat, offset, total) ? offset : 0
}

// Caller holds the existing revision/file lease through adoption and DB marking.
export async function receiveReviewFilePart(request, upload, { validateTemporaryFile }) {
  const { directory, destination, file } = upload
  const { start, end, size } = rangeFor(request.headers, file.byteLength)
  const parts = fileParts(directory, file)
  const data = path.join(parts, 'data')
  const receipt = path.join(parts, 'offset')
  let nextOffset = committedOffset(receipt, data, file.byteLength)
  if (!nextOffset) discardFileParts(directory, file)
  if (start > nextOffset) throw partError('Upload preceding file parts first', 409)

  const part = Buffer.allocUnsafe(size)
  let received = 0
  for await (const chunk of await decodedUploadBody(request, size, FILE_PART_BYTES)) {
    if (received + chunk.length > size) throw partError('Part exceeds declared range')
    chunk.copy(part, received)
    received += chunk.length
  }
  if (received !== size) throw partError('Incomplete file part')

  if (start < nextOffset) {
    const committed = await buffer(createReadStream(data, { start, end }))
    if (!part.equals(committed)) {
      discardFileParts(directory, file)
      throw partError('Replayed part differs from stored bytes; restart at zero', 409)
    }
  } else {
    mkdirSync(parts, { recursive: true, mode: 0o700 })
    const flags = nextOffset === 0 ? 'wx' : constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK
    const handle = await open(data, flags, 0o600)
    try {
      if (nextOffset) {
        if (!canAppend(await handle.stat(), nextOffset, file.byteLength)) {
          throw partError('Staging file changed; replay from zero', 409)
        }
        // Discard any unacknowledged tail on this private, writable inode.
        await handle.truncate(nextOffset)
      }
      await handle.writeFile(part)
      await handle.sync()
    } finally { await handle.close() }
    nextOffset = end + 1
    const pending = path.join(parts, 'offset.pending')
    rmSync(pending, { force: true })
    await writeFile(pending, String(nextOffset), { flag: 'wx', mode: 0o600, flush: true })
    renameSync(pending, receipt)
  }
  if (nextOffset < file.byteLength) return { filePart: { nextOffset } }

  const hash = createHash('sha256')
  let byteLength = 0
  for await (const chunk of createReadStream(data)) {
    hash.update(chunk)
    byteLength += chunk.length
  }
  const sha256 = `sha256:${hash.digest('hex')}`
  if (sha256 !== file.sha256 || byteLength !== file.byteLength) {
    discardFileParts(directory, file)
    throw partError('Uploaded file does not match manifest', 400, 'IMPORT_REVIEW_FILE_DIGEST_MISMATCH')
  }
  await validateTemporaryFile(data, file)
  mkdirSync(path.dirname(destination), { recursive: true })
  renameSync(data, destination)
  return { sha256, byteLength }
}
