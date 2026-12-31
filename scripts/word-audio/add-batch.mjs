// 把一批录好的音登记进 recordings.csv，并把 MP3 按哈希改名放进输出目录（再传服务器）。只追加，不改旧行；已登记过的文件跳过。
//   node scripts/word-audio/add-batch.mjs --batch <名字> --manifest <清单.csv> --audio <mp3 目录> --out <输出目录> [--items <items.csv>] [--review <reviews.csv>] [--release]
// --release：清单里 qa_status 是 pass、登记里却是 held 的（复听后确认没念错），改回可以挂。只在交回复听结果时加。
// 清单要有 accent、ipa（或 target_ipa）、文件名（file 或 audio_file）、sha256（或 new_sha256）、念的文字（spoken_text 或 word）。
// 有 old_sha256、旧的那条登记过的（重录补丁），挂旧的那条挂的读音。
// 有 pronunciation_id（几个用空格隔开）就按它挂；没有的，短语按 items.csv 的 entry_id，单词按词头和音标对到词典的读音，对不上的列出来不挂。
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { ACCEPTED_FILE, LEDGER_FILE, audioIdOf, formatLedger, parseCsv, readEntries, readJson, readLedger, sameReading, sideOf, targetsOf } from './ledger.mjs'

const { values: args } = parseArgs({ options: { ...Object.fromEntries(['batch', 'manifest', 'audio', 'out', 'items', 'review'].map(name => [name, { type: 'string' }])), release: { type: 'boolean' } } })
for (const name of ['batch', 'manifest', 'audio', 'out']) if (!args[name]) throw new Error(`缺 --${name}`)

const csv = file => parseCsv(readFileSync(file, 'utf8'))
const entries = readEntries()
const target = targetsOf(entries)
const accepted = readJson(ACCEPTED_FILE).items
const items = new Map((args.items ? csv(args.items) : []).map(item => [item.item_id, item]))
const reviews = new Map((args.review ? csv(args.review) : []).map(item => [item.position, item]))
const ledger = existsSync(LEDGER_FILE) ? readLedger() : []
const known = new Set(ledger.map(row => row.sha256))

// 录音念的字和词典词头写法不同、又没有给编号的。
const HEADWORD_OF = { 'ought to': 'ought to do sth' }
const plain = text => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[’‘]/gu, "'").replace(/[. ]/gu, '')
const byHeadword = new Map(), byVariant = new Map()
for (const entry of entries.values()) {
  const put = (map, text) => map.set(plain(text), [...(map.get(plain(text)) ?? []), entry])
  put(byHeadword, entry.headword)
  for (const variant of entry.variants ?? []) put(byVariant, variant)
}

function keysFor(row, text, side) {
  const item = items.get(row.item_id)
  // 几个编号念法相同、只录一次的（alternate 的形容词和名词）一起挂。
  if (row.pronunciation_id) return `${row.pronunciation_id} ${item?.also_pronunciation_ids ?? ''}`.split(' ').filter(Boolean)
  const replaced = row.old_sha256 && ledger.find(old => old.sha256 === row.old_sha256)?.keys
  if (replaced) return replaced.split(' ')
  const listed = item && entries.get(item.entry_id)
  if (item && !listed) return []
  const found = listed ? [listed] : byHeadword.get(plain(HEADWORD_OF[text] ?? text)) ?? byVariant.get(plain(text)) ?? []
  return found.flatMap(entry => {
    const heard = (entry.pronunciations ?? []).filter(({ pronunciationId, ipa }) =>
      sameReading({ key: pronunciationId, side, text, recorded: row.ipa, dictionary: ipa[side], accepted })).map(({ pronunciationId }) => pronunciationId)
    if (heard.length) return heard
    // 短语没有音标可比：念的字和词头相同，或清单里指明了词条。
    return entry.kind === 'phrase' && !entry.pronunciations?.length && (listed || entry.headword.toLowerCase() === text.toLowerCase()) ? [entry.entryId]
      : entry.kind === 'phrase' && listed ? [entry.entryId] : []
  })
}

mkdirSync(args.out, { recursive: true })
const added = [], unmatched = []
let released = 0
for (const row of csv(args.manifest)) {
  row.ipa ||= row.target_ipa
  // 重录补丁没有 type 一列：旧的那条是短语、本来就没有音标的，新的也不用有。
  const before = row.old_sha256 && ledger.find(old => old.sha256 === row.old_sha256)
  if (!row.ipa && row.type !== 'phrase' && !(before && !before.ipa)) throw new Error(`${row.spoken_text || row.word} ${row.accent}：清单里没有音标`)
  const held = args.release && row.qa_status === 'pass' && ledger.find(old => old.sha256 === row.sha256 && old.review === 'held')
  if (held) {
    Object.assign(held, { review: 'machine', note: '' })
    released += 1
  }
  if (known.has(row.sha256)) continue
  const file = path.join(args.audio, path.basename(row.file || row.audio_file))
  const bytes = readFileSync(file)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  if (sha256 !== (row.new_sha256 || row.sha256)) throw new Error(`${file} 和清单的 SHA-256 不一样`)
  if (known.has(sha256)) continue
  known.add(sha256)
  const text = row.spoken_text || row.word
  const side = sideOf(row.accent)
  const keys = [...new Set(keysFor(row, text, side))]
  if (!keys.length) unmatched.push(`${text} ${side} ${row.ipa}`)
  const old = reviews.get(row.position)
  // 审听结论跟着文件走：这次换过的文件，旧结论不算数。
  const review = row.qa_status === 'pass' ? 'machine' : row.old_sha256 && row.old_sha256 === sha256 && old?.review_status === 'approved' ? 'owner' : 'machine'
  added.push({ sha256, bytes: bytes.length, batch: args.batch, item: row.item_id || row.item || row.source_id || row.position, accent: row.accent, text, ipa: row.ipa, review,
    keys: keys.join(' '), headword: keys.length ? target(keys[0])?.headword ?? '' : '' })
  writeFileSync(path.join(args.out, `${audioIdOf(sha256)}.mp3`), bytes)
}
writeFileSync(LEDGER_FILE, formatLedger([...ledger, ...added]))
console.log(`${args.batch}：新登记 ${added.length} 条，对不上读音的 ${unmatched.length} 条${released ? `，解除不挂 ${released} 条` : ''}`)
for (const line of unmatched) console.log(`  ${line}`)
