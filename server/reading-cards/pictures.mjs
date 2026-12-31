// 小卡配图（BUB-695）：一个共用条目一张图，几份卷共用，换图、加图不用推 main。
// 存在小卡侧库里：<dir>/pictures.json 记「条目编号 → 内容指纹」，图是 <dir>/pictures/<指纹>.svg，同一张图只存一份。
// 不写进 concepts.json：重传小卡会整条替换条目，图会一起没了。换下来的旧图文件留着，开着的页面还在用它的地址。
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

const PICTURES_SCHEMA = 'eqb-reading-card-pictures-v1'
const PICTURES_FILE = 'pictures.json'
const PICTURE_ID = /^[0-9a-f]{32}$/
const MAX_PICTURE_BYTES = 200_000
const MAX_PICTURES = 200

// 只放行画图用的元素和属性。脚本、外部引用、内嵌样式、文字都不在里面，所以不用逐种去防。
const SHAPES = new Set(['svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon'])
// 出图工具写的来源标记，照原样留着：只许是一段 base64。
const PROVENANCE = new Set(['metadata', 'c2pa:manifest'])
const ATTRIBUTES = new Set(['xmlns', 'xmlns:c2pa', 'viewBox', 'width', 'height', 'version', 'transform', 'opacity', 'd', 'points',
  'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'fill', 'fill-rule', 'fill-opacity', 'clip-rule', 'stroke', 'stroke-width',
  'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit', 'stroke-dasharray', 'stroke-opacity', 'preserveAspectRatio'])
const NAMESPACES = { xmlns: 'http://www.w3.org/2000/svg', 'xmlns:c2pa': 'http://c2pa.org/manifest' }
const TAG = /<(\/?)([A-Za-z][\w:-]*)((?:[ \t\r\n]+[\w:-]+[ \t\r\n]*=[ \t\r\n]*(?:"[^"<&]*"|'[^'<&]*'))*)[ \t\r\n]*(\/?)>/uy
const ATTRIBUTE = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu

/** 这张图哪里不对；没问题返回 null。 */
export function pictureProblem(svg) {
  if (typeof svg !== 'string' || !svg) return '不是 SVG 文字'
  if (Buffer.byteLength(svg) > MAX_PICTURE_BYTES) return `超过 ${MAX_PICTURE_BYTES / 1000} KB`
  // 浏览器读不了的字符，不许混进来；反斜杠能把 url( 写成别的样子。
  if (/[^\t\r\n\x20-\x7e]|\\/u.test(svg)) return '有不该出现的字符'
  const start = /^\s*(?:<\?xml version="1\.0"(?: encoding="utf-8")?(?: standalone="(?:yes|no)")?\?>\s*)?/iu.exec(svg)[0].length
  const open = []
  let at = start
  let shapes = 0
  let declared = false
  while (at < svg.length) {
    if (svg[at] !== '<') {
      const next = svg.indexOf('<', at)
      const text = svg.slice(at, next < 0 ? svg.length : next)
      if (text.trim() && !(open.at(-1) === 'c2pa:manifest' && /^[\sA-Za-z0-9+/=]+$/u.test(text))) return '里面有文字'
      at += text.length
      continue
    }
    TAG.lastIndex = at
    const tag = TAG.exec(svg)
    if (!tag) return `第 ${at} 个字符起写法不认识`
    const [whole, closing, name, attributes, selfClosing] = tag
    if (!SHAPES.has(name) && !PROVENANCE.has(name)) return `不许有 <${name}>`
    if (closing) {
      if (attributes || selfClosing || open.pop() !== name) return `</${name}> 对不上`
    } else {
      if (at === start ? name !== 'svg' : name === 'svg' || !open.length) return '最外面应是一个 <svg>'
      const seen = new Map()
      for (const [, key, double, single] of attributes.matchAll(ATTRIBUTE)) {
        const value = double ?? single
        if (!ATTRIBUTES.has(key)) return `<${name}> 不许有 ${key}`
        if (seen.has(key)) return `<${name}> 的 ${key} 写了两次`
        if (key in NAMESPACES ? value !== NAMESPACES[key] : /url\s*\(|:/iu.test(value)) return `<${name}> 的 ${key} 不许引用别处`
        seen.set(key, value)
      }
      if (name === 'c2pa:manifest' && !declared) return '来源标记没声明 xmlns:c2pa'
      if (name === 'svg') declared = seen.has('xmlns:c2pa')
      if (name === 'svg' && (seen.get('viewBox') !== '0 0 1024 512' || !seen.has('xmlns'))) return '画布应是 viewBox="0 0 1024 512"，并写明 xmlns'
      if (!PROVENANCE.has(name) && name !== 'svg' && name !== 'g') shapes += 1
      if (!selfClosing) open.push(name)
    }
    at += whole.length
  }
  if (open.length) return `<${open.at(-1)}> 没收尾`
  return shapes ? null : '里面没有画'
}

/** @param {{ dir: string, writeAtomic: (file: string, text: string) => void, fail: (message: string, status?: number) => never }} options */
export function createPictures({ dir, writeAtomic, fail }) {
  const listFile = path.join(dir, PICTURES_FILE)
  const fileOf = id => path.join(dir, 'pictures', `${id}.svg`)

  /** { 条目编号: 图的内容指纹 } */
  function readAll() {
    if (!existsSync(listFile)) return {}
    const stored = JSON.parse(readFileSync(listFile, 'utf8'))
    if (stored?.schemaVersion !== PICTURES_SCHEMA || !stored.pictures) throw new Error(`${PICTURES_FILE} 格式不对`)
    return stored.pictures
  }

  /**
   * { pictures: { 条目编号: svg }, remove: [条目编号], from: { 条目编号: 指纹 } }。整批校验完才写，一张不对就都不写。
   * from 写明要换掉、撤掉的是哪一张；没写就是以为还没有图。和存着的不一样就拒收，别人刚换的不会被盖掉。
   */
  function write(body, concepts) {
    const { pictures = {}, remove = [], from = {} } = body ?? {}
    const isMap = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    if (!isMap(pictures) || !isMap(from) || !Array.isArray(remove) || remove.some(id => typeof id !== 'string')) fail('配图的写法不对')
    const entries = Object.entries(pictures)
    if (!entries.length && !remove.length) fail('没有要写的配图')
    if (entries.length > MAX_PICTURES) fail(`一次最多 ${MAX_PICTURES} 张`)
    const stored = readAll()
    const unknown = entries.map(([id]) => id).filter(id => !Object.hasOwn(concepts, id))
    if (unknown.length) fail(`共用条目不存在：${unknown.join('、')}`)
    const both = remove.filter(id => Object.hasOwn(pictures, id))
    if (both.length) fail(`又写又撤：${both.join('、')}`)
    const next = entries.map(([id, svg]) => {
      const problem = pictureProblem(svg)
      if (problem) fail(`${id} 的图不行：${problem}`)
      return { id, svg, picture: createHash('sha256').update(svg).digest('hex').slice(0, 32) }
    })
    const changed = next.filter(({ id, picture }) => Object.hasOwn(stored, id) && stored[id] !== picture).map(({ id }) => id)
    const refused = [...changed, ...remove.filter(id => Object.hasOwn(stored, id))].filter(id => !Object.hasOwn(from, id) || from[id] !== stored[id])
    if (refused.length) fail(`现在是别的图：${refused.join('、')}。确认要换或撤，在 from 里写明现在这张的编号`, 409)
    mkdirSync(path.join(dir, 'pictures'), { recursive: true })
    // 先写图再写表：中途断了，最多多几个没人用的文件。
    for (const { svg, picture } of next) if (!existsSync(fileOf(picture))) writeAtomic(fileOf(picture), svg)
    const kept = Object.entries(stored).filter(([id]) => !remove.includes(id))
    writeAtomic(listFile, `${JSON.stringify({ schemaVersion: PICTURES_SCHEMA, pictures: { ...Object.fromEntries(kept), ...Object.fromEntries(next.map(({ id, picture }) => [id, picture])) } })}\n`)
    return { written: next.length, changed: changed.length, removed: Object.keys(stored).length - kept.length }
  }

  /** 一张图的字节；没有返回 null。 */
  function read(id) {
    return PICTURE_ID.test(id) && existsSync(fileOf(id)) ? readFileSync(fileOf(id)) : null
  }

  return { readAll, write, read }
}
