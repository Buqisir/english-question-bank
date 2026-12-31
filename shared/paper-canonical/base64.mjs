// Match the existing padded Base64 grammar without a repeated regexp group:
// V8 can exhaust its regexp stack on multi-megabyte source evidence.
// Empty strings and non-zero pad bits (for example AB==) remain accepted.
export function isBase64String(value) {
  if (typeof value !== 'string' || value.length % 4 !== 0) return false
  let end = value.length
  if (end > 0 && value.charCodeAt(end - 1) === 61) {
    end--
    if (value.charCodeAt(end - 1) === 61) end--
  }
  // One search for a foreign character never backtracks, whatever the length, and is
  // far faster than a per-character loop on tens of megabytes of evidence (BUB-755).
  return !/[^A-Za-z0-9+/]/.test(end === value.length ? value : value.slice(0, end))
}

const nodeBuffer = typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function'
  ? process.getBuiltinModule('node:buffer').Buffer : null

/**
 * Bytes of a string that passes isBase64String, else null. Papers carry
 * megabytes of image evidence, and a per-character callback over atob() blocked
 * the server for hundreds of milliseconds, so decode natively where possible.
 */
export function base64Bytes(value) {
  if (!isBase64String(value)) return null
  if (nodeBuffer) return new Uint8Array(nodeBuffer.from(value, 'base64'))
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(value)
  const decoded = atob(value)
  const bytes = new Uint8Array(decoded.length)
  for (let index = 0; index < decoded.length; index++) bytes[index] = decoded.charCodeAt(index)
  return bytes
}
