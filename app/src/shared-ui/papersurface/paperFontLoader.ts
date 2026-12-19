import webFaces from './paperWebFonts.json'
import termesFaces from './paperTermesFonts.json'
import core from './paperFontCore.json'
import {
  fetchPaperFontBytes, isPaperFontRegistered, markPaperFontRegistered, releasePaperFontBytes,
  type PaperFontAsset,
} from './paperFontBytes'
import type { PaperFontRun } from './paperSurfaceFontRuns'

type Range = [number, number]

const termes = new Map(termesFaces.map(face => [
  `${face.weight}:${face.style}`,
  { asset: face, ranges: face.ranges as Range[] },
]))
const hanByWeight = new Map<string, Map<number, PaperFontAsset>>()
for (const face of webFaces) {
  const byCharacter = new Map<number, PaperFontAsset>()
  for (const shard of face.shards) {
    const asset: PaperFontAsset = {
      family: face.family, style: face.style, weight: face.weight,
      path: shard.path, sha256: shard.sha256,
      unicodeRange: shard.ranges.map(([from, to]) =>
        `U+${from.toString(16)}${to === from ? '' : `-${to.toString(16)}`}`).join(','),
    }
    for (const [from, to] of shard.ranges) {
      for (let code = from; code <= to; code++) byCharacter.set(code, asset)
    }
  }
  hanByWeight.set(face.weight, byCharacter)
}

const pending = new Map<string, Promise<void>>()

export class PaperFontError extends Error {
  constructor(cause: unknown) {
    super('试卷字体加载失败，请刷新重试。', { cause })
  }
}

export function requiredPaperFonts(content: unknown): PaperFontAsset[] {
  // Compatibility path for callers that provide model or React props without
  // a paper text projection.
  const required = new Map(core.map(asset => [asset.sha256, asset as PaperFontAsset]))
  for (const { asset } of termes.values()) required.set(asset.sha256, asset)
  const visited = new Set<object>()
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      for (const char of value) {
        const code = char.codePointAt(0)!
        for (const font of hanByWeight.values()) {
          const asset = font.get(code)
          if (asset) required.set(asset.sha256, asset)
        }
      }
    } else if (value && typeof value === 'object' && !visited.has(value)) {
      visited.add(value)
      if ('$$typeof' in value && 'props' in value) visit(value.props)
      else if (value instanceof Map || value instanceof Set) for (const item of value.values()) visit(item)
      else for (const item of Object.values(value)) visit(item)
    }
  }
  visit(content)
  return [...required.values()]
}

function covers(ranges: Range[], code: number) {
  let min = 0
  let max = ranges.length
  while (min < max) {
    const middle = Math.floor((min + max) / 2)
    const [from, to] = ranges[middle]
    if (code < from) max = middle
    else if (code > to) min = middle + 1
    else return true
  }
  return false
}

export function requiredPaperFontRuns(runs: Iterable<PaperFontRun>): PaperFontAsset[] {
  const selected = new Map<string, PaperFontAsset>()
  const seen = new Map<string, Set<number>>()
  for (const { text, bold, italic } of runs) {
    const weight = bold ? '700' : '400'
    const key = `${weight}:${italic ? 'italic' : 'normal'}`
    const termesFace = termes.get(key)!
    const han = hanByWeight.get(weight)!
    const covered = seen.get(key) ?? new Set<number>()
    seen.set(key, covered)
    for (const char of text) {
      const code = char.codePointAt(0)!
      if (covered.has(code)) continue
      covered.add(code)
      const asset = covers(termesFace.ranges, code) ? termesFace.asset : han.get(code)
      if (asset) {
        selected.set(asset.sha256, asset)
      } else if (!/[\s\p{Cf}\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u.test(char)) {
        throw new PaperFontError(new Error(`Paper glyph U+${code.toString(16).toUpperCase()} is unavailable for ${key}`))
      }
    }
  }
  return [...selected.values()]
}

export function paperFontsReady(fonts: PaperFontAsset[]): boolean {
  return fonts.every(isPaperFontRegistered)
}

function loadFont(asset: PaperFontAsset, onRequest?: (asset: PaperFontAsset) => void): Promise<void> {
  if (isPaperFontRegistered(asset)) return Promise.resolve()
  const existing = pending.get(asset.sha256)
  if (existing) return existing
  const bytesPending = fetchPaperFontBytes(asset, onRequest ? () => onRequest(asset) : undefined)
  const promise = (async () => {
    const bytes = await bytesPending
    const face = await new FontFace(asset.family, bytes, {
      style: asset.style, weight: asset.weight,
      ...(asset.unicodeRange ? { unicodeRange: asset.unicodeRange } : {}),
    }).load()
    document.fonts.add(face)
    markPaperFontRegistered(asset)
  })().catch(error => {
    throw new PaperFontError(error)
  }).finally(() => {
    releasePaperFontBytes(asset, bytesPending)
    pending.delete(asset.sha256)
  })
  pending.set(asset.sha256, promise)
  return promise
}

export async function ensurePaperFonts(content: unknown): Promise<void> {
  await Promise.all(requiredPaperFonts(content).map(asset => loadFont(asset)))
}

/**
 * 后台预取：一次只下 concurrency 个分片，不把接口请求挤在后面（讲义台选卷时用）。
 * 缺字不抛错，真要用时 ensurePaperFonts 会再报。
 */
export async function preloadPaperFontsQueued(content: unknown, concurrency = 3): Promise<void> {
  let queue: PaperFontAsset[]
  try { queue = requiredPaperFonts(content).filter(asset => !isPaperFontRegistered(asset)) } catch { return }
  const worker = async () => {
    for (let asset = queue.shift(); asset; asset = queue.shift()) await loadFont(asset).catch(() => {})
  }
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker))
}

export async function ensurePaperFontRuns(
  runs: Iterable<PaperFontRun>,
  onRequired?: (assets: PaperFontAsset[]) => void,
  onRequest?: (asset: PaperFontAsset) => void,
): Promise<void> {
  const assets = requiredPaperFontRuns(runs)
  onRequired?.(assets)
  await Promise.all(assets.map(asset => loadFont(asset, onRequest)))
}
