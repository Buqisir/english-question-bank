// 过生词里一张卡两个词的（actor / actress）：把两个词的新录音接成一条，两条自己头尾有停顿，中间再添一点，合起来约半秒，点一下先后放（BUB-785）。
// 不重新编码：两条都是 44.1 kHz、单声道、128 kbps 的 MP3，按帧接。文件名是「头一个-第二个」两条录音的编号，
// 有一条重录了编号就变，旧文件对不上表，--check 会报。录音从 WORD_AUDIO_DIR 或线上（不用登录）取，取来先核编号。
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PAIR_AUDIO_ROOT } from '../../server/vocabulary/programAudio.mjs'

const DIR = fileURLToPath(new URL(`../../app/public${PAIR_AUDIO_ROOT}/`, import.meta.url))
const FRAME_MS = 1152 / 44.1
const GAP_MS = 150

/** 一条录音的声音帧：去掉开头的 ID3 和记总长的那一帧（留着的话，播放器只认头一个词的长度）。格式不对就报错。 */
export function framesOf(bytes) {
  let at = bytes.toString('latin1', 0, 3) === 'ID3' ? 10 + bytes.subarray(6, 10).reduce((size, byte) => size * 128 + byte, 0) : 0
  const frames = []
  while (at + 4 <= bytes.length && bytes.toString('latin1', at, at + 3) !== 'TAG') {
    // MPEG-1 第三层、128 kbps、44.1 kHz、单声道，别的一概不接。
    if (bytes[at] !== 0xff || (bytes[at + 1] & 0xfe) !== 0xfa || (bytes[at + 2] & 0xfc) !== 0x90 || bytes[at + 3] >> 6 !== 3) throw new Error(`第 ${at} 字节不是 44.1 kHz 单声道 128 kbps 的 MP3 帧`)
    const size = 417 + ((bytes[at + 2] >> 1) & 1)
    frames.push(bytes.subarray(at, at + size))
    at += size
  }
  if (/Xing|Info/.test(frames[0]?.toString('latin1', 4, 64) ?? '')) frames.shift()
  if (!frames.length) throw new Error('没有声音帧')
  return frames
}

const SILENT = Buffer.alloc(417)
SILENT.set([0xff, 0xfb, 0x90, 0xc0])

export const joinWords = (first, second) => Buffer.concat([...framesOf(first), ...Array(Math.round(GAP_MS / FRAME_MS)).fill(SILENT), ...framesOf(second)])

const pairsIn = table => new Set(Object.values(table).flat().filter(id => id?.includes('-')))
const filesNow = () => (existsSync(DIR) ? readdirSync(DIR).map(name => name.replace(/\.mp3$/u, '')) : [])

/** 缺的和多出来的。 */
export function stalePairs(table) {
  const wanted = pairsIn(table), now = filesNow()
  return [...[...wanted].filter(id => !now.includes(id)), ...now.filter(id => !wanted.has(id))]
}

async function recording(id) {
  const local = process.env.WORD_AUDIO_DIR && path.join(process.env.WORD_AUDIO_DIR, `${id}.mp3`)
  let bytes
  if (local && existsSync(local)) bytes = readFileSync(local)
  else {
    const response = await fetch(`https://eqbank.cc/api/word-audio/${id}.mp3`)
    if (!response.ok) throw new Error(`取不到录音 ${id}：HTTP ${response.status}`)
    bytes = Buffer.from(await response.arrayBuffer())
  }
  if (!createHash('sha256').update(bytes).digest('hex').startsWith(id)) throw new Error(`录音 ${id} 和编号对不上`)
  return bytes
}

export async function writePairs(table) {
  const wanted = pairsIn(table)
  mkdirSync(DIR, { recursive: true })
  for (const id of stalePairs(table)) {
    const file = path.join(DIR, `${id}.mp3`)
    if (!wanted.has(id)) rmSync(file)
    else writeFileSync(file, joinWords(...await Promise.all(id.split('-').map(recording))))
  }
}
