// 义项资产表（BUB-519）的读侧：词条接口给每个义项带上能给学生看的图和图注。
// 表由 scripts/sense-assets/build-sense-assets.mjs 生成（server/paper-dictionary/otter-data/sense-assets-v2.json，约 10 MB）。
// 启动后异步读一次，只留 display 为 true 的主图（约三千多条），读好之前词条照常出、只是不带图。
// 第二版的轮换图（rotation）只给背词用，词典只出主图（规划线程 12-19 方案 4.3）。
import { readFile } from 'node:fs/promises'
import { drainSteps } from '../search/libraryScan.mjs'

const DEFAULT_FILE = new URL('./otter-data/sense-assets-v2.json', import.meta.url)

/** 只留词条页要的字段：图地址、宽高、画法、替代文字和图注。 */
export const compactSenseAssets = table => drainSteps(compactSteps(table))

function* compactSteps(table) {
  let seen = 0
  const base = table.imageBasePath
  const map = new Map()
  const rowsById = new Map((table.rows ?? []).map(row => [row.senseId, row]))
  const captionOf = row => row?.caption
    ? { english: row.caption.english, chinese: row.caption.chinese, highlight: row.caption.highlight ?? null }
    : null
  for (const row of table.rows ?? []) {
    if ((seen += 1) % 1000 === 0) yield 'sense-assets-compact'
    const image = row.image
    if (!image?.display || !image.set) continue
    map.set(row.senseId, {
      image: {
        src: `${base}/${image.set}/${image.file}`,
        width: image.width ?? null,
        height: image.height ?? null,
        mode: image.mode,
        alt: image.alt ?? null,
        ...(image.conceptFrom ? { conceptFrom: image.conceptFrom } : {}),
        ...(image.derivedFrom ? { derivedFrom: image.derivedFrom } : {}),
        ...(image.sharedFrom ? { sharedFrom: image.sharedFrom } : {}),
      },
      // 借同概念组的图（conceptFrom）在词典里只给图、不给图注：组员自己的例句是给词书卡用的（规划线程 12-16 PT）。
      // 派生词借词根的图（derivedFrom，第二版 BUB-545）：标明是词根的图（borrowed）；sentence-scene 的图离开例句看不懂，
      // 连词根那句例句一起出，direct-sense 的只出图（规划线程 12-19 验收）。
      caption: image.conceptFrom ? null
        : image.derivedFrom ? (image.mode === 'sentence-scene' ? captionOf(rowsById.get(image.derivedFrom)) : null)
          : captionOf(row),
      ...(image.derivedFrom ? { borrowed: {
        root: rowsById.get(image.derivedFrom)?.headword ?? image.derivedFrom.slice(2).split('#')[0],
        affixes: image.derivedAffixes ?? [],
      } } : {}),
    })
  }
  return map
}

const ROWS = '\n "rows": [\n'

/**
 * 表文本 → 对象，分步解析（BUB-559：10 MB 一次 JSON.parse 要占主线程 70 ms，机器忙时 100–400 ms）。
 * 生成脚本一行写一条 rows，所以逐行解析、每 100 行 yield 一次；不是这种排版的（测试用的小表）整份解析。
 */
export function* senseTableSteps(text) {
  const at = text.indexOf(ROWS)
  const end = text.lastIndexOf('\n ]\n}')
  if (at === -1 || end < at + ROWS.length) return JSON.parse(text)
  try {
    return yield* rowByRow(text, at, end)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return JSON.parse(text) // rows over several lines
  }
}

function* rowByRow(text, at, end) {
  const table = JSON.parse(`${text.slice(0, at)}"rows":[]${text.slice(end + '\n ]'.length)}`)
  yield 'sense-table-head'
  for (let start = at + ROWS.length; start < end;) {
    const newline = text.indexOf('\n', start)
    const stop = newline === -1 || newline > end ? end : newline
    table.rows.push(JSON.parse(text.slice(start, text[stop - 1] === ',' ? stop - 1 : stop)))
    start = stop + 1
    if (table.rows.length % 100 === 0) yield 'sense-table-rows'
  }
  return table
}

/** build 收一个分步生成器、给出它的返回值；服务器传后台排队（runSliced），默认一口气做完。 */
export function createSenseAssets({ file = DEFAULT_FILE, read = readFile, logger = console, build = drainSteps } = {}) {
  let assets = null
  let loading = null
  function load() {
    loading ??= read(file, 'utf8').then(text => build((function* () {
      const table = yield* senseTableSteps(text)
      yield 'sense-table-rows'
      return yield* compactSteps(table)
    })())).then(map => {
      assets = map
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

/**
 * 同一词条里同一张图只出一次（概念组借图碰上同词条的两个义项时）：留给自己画的那个义项，借来的那份去掉。
 * 同义共用图（sharedFrom，圈三）各配各的例句，不算重复，两边都留。
 * senses 是已带 asset 的义项列表，返回新列表。
 */
export function dedupeEntryAssets(senses) {
  const own = new Set(senses.filter(sense => sense.asset && !sense.asset.image.conceptFrom).map(sense => sense.asset.image.src))
  const seen = new Set()
  return senses.map(sense => {
    const src = sense.asset?.image.src
    if (!src || sense.asset.image.sharedFrom) return sense
    if ((sense.asset.image.conceptFrom && own.has(src)) || seen.has(src)) {
      const { asset, ...rest } = sense
      return rest
    }
    seen.add(src)
    return sense
  })
}
