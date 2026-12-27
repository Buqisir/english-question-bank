// 每日判义顺带认专名（BUB-401 / BUB-564，契约 §7.9）：人名、地名、缩写……这一处不判词义，改记「这里是人名」。
// 只有纯函数，读写在 sense-judge.mjs。流程和十类的口径见同目录 README「专名标记」。
//
// 台账 open-names.ndjson（样本库目录，只追加，同一处以最后一行为准）：
//   { at, state, ...锚点, kind?, whole?, full?, fullFrom?, note? }
//   state：waiting 判好等写；written 写了；dropped 写的时候被拒收（reason）；skip 不标（会露答案、不是名字也不是词）；
//          unsure 三个人三个样，留空；word 两人都说是普通词，下次交给判词义的，不再当专名跳过。
//   external: true 的由别的批次写，这里只占账。
import { NAME_KINDS, hasWords } from '../../../server/paper-dictionary/nameMarks.mjs'
import { placeKey } from './openPlaces.mjs'

export const OPEN_NAMES_FILE = 'open-names.ndjson'
// 预演在网站主线程上跑：300 行一次会让全站停约 1 秒，10–40 行没有明显停顿（2026-12-27 线上实测）。预演挪出主线程后再调回 300。
export const NAME_BATCH_ROWS = 20
/** 不标的三种答案：普通词、不该标、拿不准。 */
export const NAME_PASSES = Object.freeze(['word', 'skip', 'unsure'])
const FULL_BLOCKS = new Set(['paragraph', 'transcript'])
const blockKindOf = item => JSON.parse(item.blockKey)[1]

export function latestNames(lines) {
  const byKey = new Map()
  for (const line of lines) byKey.set(placeKey(line), line)
  return byKey
}
/** 两人都说是普通词的几处：出词义题时不再当专名跳过。 */
export const nameWords = names => new Set([...names].filter(([, line]) => line.state === 'word').map(([key]) => key))

/** 哪些处出专名题：词义题跳过的专名，加上判词义时答 NONE 又带 name: true 的。短语、完形选项（卡上不显示）、台账里有的不出。 */
export function nameItems(skipped, packet, answers, names) {
  const flagged = new Set(answers.filter(line => line.name).map(line => line.idx))
  const wrong = answers.find(line => line.name && line.pick !== 'NONE')
  if (wrong) throw new Error(`答案 idx ${wrong.idx} 带 name: true，pick 就要是 NONE`)
  const seen = new Set()
  return [...skipped, ...packet.filter(item => flagged.has(item.idx))].filter(item => {
    const key = placeKey(item)
    if (seen.has(key) || names.has(key) || item.rowClass === 'cloze-option' || item.entries.some(entry => /\s/.test(entry.headword ?? ''))) return false
    seen.add(key)
    return true
  }).map((item, idx) => ({ ...item, idx }))
}

/** 按卷、题组排：同一写法在不同题组可能是人也可能是动物，要分开看。 */
export function nameSheet(items) {
  const groups = new Map()
  for (const item of items) {
    const key = `${item.paperId}　${JSON.parse(item.blockKey)[0]}`
    groups.set(key, [...groups.get(key) ?? [], item])
  }
  return [`类别：${NAME_KINDS.join(' ')}；不标：${NAME_PASSES.join(' ')}。每处一行：{ idx, kind, whole?, full?, fullFrom? }`, '',
    ...[...groups].flatMap(([key, rows]) => [`## ${key}`, ...rows.map(item => `${item.idx}｜${blockKindOf(item)}｜${item.marked}`), ''])].join('\n')
}

/** 一个答案整理成能比、能写的样子；写不进去的当场报错。题干、选项里的缩写不带全称。 */
export function nameAnswer(item, line) {
  if (!line) throw new Error(`专名题 idx ${item.idx} 没答`)
  const { kind } = line
  if (NAME_PASSES.includes(kind)) return { kind }
  const fail = why => { throw new Error(`专名题 idx ${item.idx}：${why}`) }
  if (!NAME_KINDS.includes(kind)) fail(`没有 ${kind} 这一类`)
  const whole = line.whole?.trim()
  if (whole && !hasWords(item.sentenceText, whole)) fail(`整名「${whole}」不在这一句里`)
  const full = line.full?.trim()
  if (full && kind !== 'abbr') fail('只有缩写才写全称')
  if (full && !['text', 'common'].includes(line.fullFrom)) fail('全称要写从哪来（fullFrom: text 或 common）')
  return { kind, ...(whole && whole !== item.surface ? { whole } : {}),
    ...(full && FULL_BLOCKS.has(blockKindOf(item)) ? { full, fullFrom: line.fullFrom } : {}) }
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
/**
 * 两人盲判 → 台账行。不一致的（disputed）交没看过前两份答案的第三个人；third 给了就结账：
 * 和其中一人一样算定了，跟谁都不一样记拿不准。
 */
export function settleNames(items, first, second, third = null, at = new Date().toISOString()) {
  const [a, b, c] = [first, second, third ?? []].map(lines => new Map(lines.map(line => [line.idx, line])))
  const disputed = []
  const lines = []
  for (const item of items) {
    const one = nameAnswer(item, a.get(item.idx))
    const two = nameAnswer(item, b.get(item.idx))
    let verdict = one
    if (!same(one, two)) {
      disputed.push(item)
      if (!third) continue
      const ruling = nameAnswer(item, c.get(item.idx))
      verdict = same(ruling, one) || same(ruling, two) ? ruling : { kind: 'unsure' }
    }
    const { kind, ...rest } = verdict
    const { paperId, blockKey, sentence, start, end, blockHash, surface, tier } = item
    lines.push({ at, state: NAME_PASSES.includes(kind) ? kind : 'waiting', paperId, blockKey, sentence, start, end, blockHash, surface, tier,
      ...(NAME_PASSES.includes(kind) ? {} : { kind, ...rest }) })
  }
  return { lines, disputed }
}

/** 台账行 → 接口的行（契约 §7.9）。 */
export const nameRow = line => Object.fromEntries(['paperId', 'blockKey', 'sentence', 'start', 'end', 'surface', 'blockHash', 'kind', 'whole', 'full', 'fullFrom']
  .filter(key => line[key] !== undefined).map(key => [key, line[key]]))

/** 等写的按卷排好，每批 ≤ NAME_BATCH_ROWS 行。 */
export function nameBatches(names, size = NAME_BATCH_ROWS) {
  const rows = [...names.values()].filter(line => line.state === 'waiting' && !line.external).sort((x, y) => x.paperId < y.paperId ? -1 : x.paperId > y.paperId ? 1 : 0)
  return Array.from({ length: Math.ceil(rows.length / size) }, (_, i) => rows.slice(i * size, (i + 1) * size))
}

/** 一批写完 → 台账行：收下的 written，拒收的 dropped 带原因。 */
export function writtenNames(batch, rejected, at = new Date().toISOString()) {
  const why = new Map(rejected.map(({ row, reason }) => [placeKey(row), reason]))
  return batch.map(line => ({ ...line, at, ...(why.has(placeKey(line)) ? { state: 'dropped', reason: why.get(placeKey(line)) } : { state: 'written' }) }))
}
