// 义项资产表（BUB-519）的读侧：词条接口给每个义项带上能给学生看的图和图注。
// 表由 scripts/sense-assets/build-sense-assets.mjs 生成（server/paper-dictionary/otter-data/sense-assets-v1.json，约 3 MB）。
// 启动后异步读一次，只留 display 为 true 的图（约一千条），读好之前词条照常出、只是不带图。
import { readFile } from 'node:fs/promises'

const DEFAULT_FILE = new URL('./otter-data/sense-assets-v1.json', import.meta.url)

/** 只留词条页要的字段：图地址、宽高、画法、替代文字和图注。 */
export function compactSenseAssets(table) {
  const base = table.imageBasePath
  const map = new Map()
  for (const row of table.rows ?? []) {
    const image = row.image
    if (!image?.display || !image.set) continue
    map.set(row.senseId, {
      image: {
        src: `${base}/${image.set}/${image.file}`,
        width: image.width ?? null,
        height: image.height ?? null,
        mode: image.mode,
        alt: image.alt ?? null,
      },
      caption: row.caption ? { english: row.caption.english, chinese: row.caption.chinese, highlight: row.caption.highlight ?? null } : null,
    })
  }
  return map
}

export function createSenseAssets({ file = DEFAULT_FILE, read = readFile, logger = console } = {}) {
  let assets = null
  let loading = null
  function load() {
    loading ??= read(file, 'utf8').then(text => {
      assets = compactSenseAssets(JSON.parse(text))
      return assets
    }).catch(error => {
      // 没有表（测试用的小词典目录）不算故障，只是不带图。
      if (error.code !== 'ENOENT') logger.warn?.(`[paper-dictionary] sense assets unavailable: ${error.message}`)
      assets = new Map()
      return assets
    })
    return loading
  }
  return {
    load,
    /** 读好之前返回 null（不阻塞词条接口）。 */
    of(senseId) {
      if (!assets) { void load(); return null }
      return assets.get(senseId) ?? null
    },
  }
}
