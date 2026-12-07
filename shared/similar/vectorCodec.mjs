// float16 little-endian <-> Float32Array, base64 on the wire. Half the bytes of
// float32; for L2-normalised 1024-d vectors the cosine error is < 1e-3, far
// below the 0.02–0.1 gaps the ranking relies on.

const f32 = new Float32Array(1)
const u32 = new Uint32Array(f32.buffer)

export function float32ToFloat16Bits(value) {
  f32[0] = value
  const x = u32[0]
  const sign = (x >>> 16) & 0x8000
  const exponent = (x >>> 23) & 0xff
  let mantissa = x & 0x7fffff
  if (exponent === 0xff) return sign | 0x7c00 | (mantissa ? 0x200 : 0)
  let e = exponent - 127 + 15
  if (e >= 0x1f) return sign | 0x7c00
  if (e <= 0) {
    if (e < -10) return sign
    mantissa |= 0x800000
    const shift = 14 - e
    let half = mantissa >>> shift
    const remainder = mantissa & ((1 << shift) - 1)
    const halfway = 1 << (shift - 1)
    if (remainder > halfway || (remainder === halfway && (half & 1))) half += 1
    return sign | half
  }
  let half = (e << 10) | (mantissa >>> 13)
  const remainder = mantissa & 0x1fff
  if (remainder > 0x1000 || (remainder === 0x1000 && (half & 1))) half += 1
  return sign | half
}

export function float16BitsToFloat32(bits) {
  const sign = bits & 0x8000 ? -1 : 1
  const exponent = (bits >>> 10) & 0x1f
  const mantissa = bits & 0x3ff
  if (exponent === 0) return sign * mantissa * 2 ** -24
  if (exponent === 0x1f) return mantissa ? NaN : sign * Infinity
  return sign * (1 + mantissa / 1024) * 2 ** (exponent - 15)
}

export function encodeFloat16Base64(vector) {
  const bytes = new Uint8Array(vector.length * 2)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < vector.length; i += 1) view.setUint16(i * 2, float32ToFloat16Bits(vector[i]), true)
  return Buffer.from(bytes).toString('base64')
}

/** Decodes into `target` (a Float32Array view) when given; returns null on a length mismatch. */
export function decodeFloat16Base64(text, dimensions, target = new Float32Array(dimensions)) {
  if (typeof text !== 'string') return null
  const bytes = Buffer.from(text, 'base64')
  if (bytes.length !== dimensions * 2) return null
  for (let i = 0; i < dimensions; i += 1) target[i] = float16BitsToFloat32(bytes.readUInt16LE(i * 2))
  return target
}
