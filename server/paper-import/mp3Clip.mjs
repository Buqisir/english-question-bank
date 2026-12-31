// 只发录音里的一句（BUB-669）。/paper-assets/…/listening/playback.mp3?clip=起,止（秒）
//
// 为什么：词典「原声」、单元页「听力里怎么读」只放三五秒，浏览器却要先要整卷开头、再跳过去要第二次，
// 每点一次拉 2.6–11 MB（12-23 生产日志）；3 秒其实只有约 40 KB。
// 怎么切：MP3 按帧切，不转码、不起 ffmpeg、不落缓存，只读那一小段字节。导题统一出 96 kbps 定码率、24 kHz 单声道
// （12-23 生产 692 份录音全是），每帧字节数固定，第几秒在第几个字节能直接算。参数对不上的录音不猜，回 422，前端退回跳着放整卷。

export const MAX_CLIP_SECONDS = 60
/** 前面多带两帧（48 ms）：一帧给比特池，一帧给相邻帧的叠加，句首那一帧才解得完整。 */
const LEAD_FRAMES = 2
const HEAD_BYTES = 4096
const KBPS_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
const KBPS_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
const SAMPLE_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] }
/** 解码器自身的延迟（采样），浏览器按 Info 头一起裁掉。 */
const DECODER_DELAY = 529

/** 地址里的 clip 参数：没有是 null，写得不对是 'invalid'。 */
export function clipWindowOf(requestUrl) {
  const query = String(requestUrl ?? '').split('?')[1]
  const value = query ? new URLSearchParams(query).get('clip') : null
  if (value === null) return null
  const match = /^(\d{1,5}(?:\.\d{1,3})?),(\d{1,5}(?:\.\d{1,3})?)$/.exec(value)
  if (!match) return 'invalid'
  const [start, end] = [Number(match[1]), Number(match[2])]
  return end > start && end - start <= MAX_CLIP_SECONDS ? { start, end } : 'invalid'
}

function frameHeader(bytes, at) {
  if (at + 4 > bytes.length || bytes[at] !== 0xff || (bytes[at + 1] & 0xe0) !== 0xe0) return null
  const version = (bytes[at + 1] >> 3) & 3
  const layer = (bytes[at + 1] >> 1) & 3
  const sampleRate = SAMPLE_RATES[version]?.[(bytes[at + 2] >> 2) & 3]
  const kbps = (version === 3 ? KBPS_V1 : KBPS_V2)[bytes[at + 2] >> 4]
  if (layer !== 1 || !sampleRate || !kbps) return null
  const samples = version === 3 ? 1152 : 576
  return { version, sampleRate, kbps, samples, mono: bytes[at + 3] >> 6 === 3, frameBytes: (samples / 8) * kbps * 1000 / sampleRate }
}

/** 录音开头 → 帧长、第一帧音频的位置、要裁的开头采样。不是带 Info 头的定码率、整数帧长就 null。 */
export function cbrLayout(head) {
  let at = 0
  if (head.length > 10 && head.toString('latin1', 0, 3) === 'ID3') {
    at = 10 + ((head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9])
  }
  const header = frameHeader(head, at)
  if (!header || !Number.isInteger(header.frameBytes)) return null
  const tag = at + 4 + (header.version === 3 ? (header.mono ? 17 : 32) : (header.mono ? 9 : 17))
  // Info = 定码率（变码率写 Xing）。四个可选字段都在，编码器延迟才在固定位置。
  if (tag + 144 > head.length || head.toString('latin1', tag, tag + 4) !== 'Info' || (head[tag + 7] & 0xf) !== 0xf) return null
  const encoderDelay = (head[tag + 141] << 4) | (head[tag + 142] >> 4)
  return { ...header, firstFrame: at + header.frameBytes, skip: encoderDelay + DECODER_DELAY }
}

async function readBytes(source, start, end) {
  const body = await source.open(start, end)
  if (Buffer.isBuffer(body)) return body
  const parts = []
  for await (const part of body) parts.push(part)
  return Buffer.concat(parts)
}

/** 这一句的 MP3 字节；录音参数对不上、或起点在录音外时为 null。 */
export async function mp3Clip(source, { start, end }) {
  const layout = cbrLayout(await readBytes(source, 0, Math.min(HEAD_BYTES, source.byteLength) - 1))
  if (!layout) return null
  const { frameBytes, samples, sampleRate, firstFrame, skip } = layout
  const frames = Math.floor((source.byteLength - firstFrame) / frameBytes)
  const from = Math.max(0, Math.floor((start * sampleRate + skip) / samples) - LEAD_FRAMES)
  const to = Math.min(frames, Math.ceil((end * sampleRate + skip) / samples))
  if (from >= to) return null
  const bytes = await readBytes(source, firstFrame + from * frameBytes, firstFrame + to * frameBytes - 1)
  // 每一帧都核一遍：中间换过码率、夹了别的数据的录音，算出来的位置不可信。
  for (let at = 0; at < bytes.length; at += frameBytes) {
    const header = frameHeader(bytes, at)
    if (header?.frameBytes !== frameBytes || header.sampleRate !== sampleRate) return null
  }
  return bytes
}
