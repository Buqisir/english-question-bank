import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'

// Announced when a revision is registered; a client compresses only what the server announced.
export const UPLOAD_ENCODINGS = ['gzip']

const decompress = promisify(gunzip)

function bodyError(message, status = 400) {
  return Object.assign(new Error(message), { code: 'IMPORT_REVIEW_FILE_ENCODING_INVALID', status })
}

/**
 * Gives a gzip-encoded upload the shape of a plain one: the same headers with the original length, and
 * the original bytes. Everything after it (range, length, manifest digest) checks the original bytes.
 * `size` is how many original bytes this request must hold; `limit` bounds both sides in memory.
 */
export async function decodedUploadBody(request, size, limit) {
  const encoding = request.headers['content-encoding']
  if (encoding === undefined) return request
  if (!UPLOAD_ENCODINGS.includes(encoding)) throw bodyError('Unsupported Content-Encoding', 415)
  const declared = Number(request.headers['content-length'])
  if (!Number.isSafeInteger(size) || size <= 0 || size > limit
    || !Number.isSafeInteger(declared) || declared <= 0 || declared > limit) {
    throw bodyError('An encoded upload must declare its length and fit in one file part')
  }
  const encoded = Buffer.allocUnsafe(declared)
  let received = 0
  // Node ends the body at Content-Length, so it can only be short, never long.
  for await (const chunk of request) received += chunk.copy(encoded, received)
  if (received !== declared) throw bodyError('Incomplete encoded upload')
  const bytes = await decompress(encoded, { maxOutputLength: size }).catch(() => null)
  if (bytes?.length !== size) throw bodyError('Encoded upload does not hold the declared original bytes')
  const { 'content-encoding': _, ...headers } = request.headers
  return {
    headers: { ...headers, 'content-length': String(size) },
    async* [Symbol.asyncIterator]() { yield bytes },
  }
}
