// 拼一个最小的 WebM：EBML 头 + Segment(Info(TimecodeScale, Duration), Tracks(TrackEntry)) + 一个 Cluster。
function vintSize(n) {
  for (let length = 1; length <= 8; length += 1) {
    if (n < 2 ** (7 * length) - 1) {
      const out = []
      let value = n
      for (let i = length - 1; i >= 0; i -= 1) { out[i] = value % 256; value = Math.floor(value / 256) }
      out[0] |= 0x80 >> (length - 1)
      return out
    }
  }
  throw new Error('too big')
}
function idBytes(id) {
  const out = []
  let value = id
  while (value > 0) { out.unshift(value % 256); value = Math.floor(value / 256) }
  return out
}
const el = (id, payload) => [...idBytes(id), ...vintSize(payload.length), ...payload]
export const str = text => [...Buffer.from(text, 'ascii')]
export const u = (n, bytes = 1) => { const out = []; for (let i = bytes - 1; i >= 0; i -= 1) out.push(Math.floor(n / 256 ** i) % 256); return out }
const f64 = (x) => { const b = Buffer.alloc(8); b.writeDoubleBE(x); return [...b] }

export function webm({ durationMs = 60_000, codec = 'A_OPUS', channels = 1, docType = 'webm', tracks = 1, padding = 1000 } = {}) {
  const track = el(0xae, [...el(0x83, [2]), ...el(0x86, str(codec)), ...el(0xe1, el(0x9f, [channels]))])
  const segment = [
    ...el(0x1549a966, [...el(0x2ad7b1, u(1_000_000, 3)), ...el(0x4489, f64(durationMs))]),
    ...el(0x1654ae6b, Array.from({ length: tracks }, () => track).flat()),
    ...el(0x1f43b675, new Array(padding).fill(0)),
  ]
  return new Uint8Array([...el(0x1a45dfa3, el(0x4282, str(docType))), ...el(0x18538067, segment)])
}
