// 单词和短语读音的登记（BUB-785）。三样东西分开放：
//   音频：服务器 data/word-audio/<哈希>.mp3，只加不改不删，不进仓库；
//   登记：data/vocabulary/word-audio/recordings.csv，一条录音一行，念的什么、谁念的、挂给哪些读音；
//   挂接表：server/paper-dictionary/word-audio.json，由 build-word-audio.mjs 从登记和词典算出来，网站只读它。
// 录音按读音编号挂（w:accent#p-verb），不按单词挂；短语没有读音编号，用词条编号；背词里的词形卡用 <义项编号>@form。
import { readFileSync, readdirSync } from 'node:fs'
import { houseIpa } from '../../shared/paper-dictionary/ipaNotation.mjs'
import { WORD_AUDIO_ID_LENGTH } from '../../shared/paper-dictionary/audioUrl.mjs'

const ROOT = new URL('../../', import.meta.url)
export const LEDGER_FILE = new URL('data/vocabulary/word-audio/recordings.csv', ROOT)
export const ACCEPTED_FILE = new URL('data/vocabulary/word-audio/accepted-ipa.json', ROOT)
export const TABLE_FILE = new URL('server/paper-dictionary/word-audio.json', ROOT)
const ENTRIES_DIR = new URL('server/paper-dictionary/otter-data/entries/', ROOT)
const SENSE_ASSETS_FILE = new URL('server/paper-dictionary/otter-data/sense-assets-v2.json', ROOT)
const FORM_IPA_FILE = new URL('scripts/word-books/form-ipa.json', ROOT)

export const COLUMNS = ['sha256', 'bytes', 'batch', 'item', 'accent', 'text', 'ipa', 'review', 'keys', 'headword', 'note']
export const SIDES = ['uk', 'us']

export function parseCsv(text) {
  const rows = []
  let row = [], cell = '', quoted = false
  const body = text.replace(/^\uFEFF/u, '')
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i]
    if (quoted) {
      if (c !== '"') cell += c
      else if (body[i + 1] === '"') { cell += '"'; i += 1 } else quoted = false
    } else if (c === '"') quoted = true
    else if (c === ',') { row.push(cell); cell = '' }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = '' }
    else if (c !== '\r') cell += c
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  const [head, ...rest] = rows
  return rest.filter(cells => cells.length > 1).map(cells => Object.fromEntries(head.map((name, at) => [name, cells[at] ?? ''])))
}

const csvCell = value => (/[",\n]/u.test(value) ? `"${String(value).replaceAll('"', '""')}"` : String(value))
export const formatLedger = rows => `${[COLUMNS, ...rows.map(row => COLUMNS.map(name => row[name] ?? ''))].map(cells => cells.map(csvCell).join(',')).join('\n')}\n`

export const readJson = url => JSON.parse(readFileSync(url, 'utf8'))
export const readLedger = () => parseCsv(readFileSync(LEDGER_FILE, 'utf8'))
export const readEntries = () => new Map(readdirSync(ENTRIES_DIR).filter(name => name.endsWith('.json')).map(name => {
  const entry = readJson(new URL(name, ENTRIES_DIR))
  return [entry.entryId, entry]
}))

/** 挂接表的键 → 词典里它现在是什么：headword、英美音标（短语没有音标是 null）。查不到的键返回 null。 */
export function targetsOf(entries, formIpa = readJson(FORM_IPA_FILE), formRows = readJson(SENSE_ASSETS_FILE).rows) {
  const formOf = new Map(formRows.filter(row => row.form).map(row => [row.senseId, row.form]))
  const targets = new Map()
  for (const entry of entries.values()) {
    if (entry.kind === 'phrase') targets.set(entry.entryId, { headword: entry.headword, ipa: null })
    for (const { pronunciationId, ipa } of entry.pronunciations ?? []) targets.set(pronunciationId, { headword: entry.headword, ipa })
  }
  return key => {
    if (!key.endsWith('@form')) return targets.get(key) ?? null
    const form = formOf.get(key.slice(0, -'@form'.length))
    return form && formIpa[form] ? { headword: form, ipa: formIpa[form] } : null
  }
}

/** 录音的音标和词典现在的音标是不是同一个念法：写法统一后相同，或在 accepted-ipa.json 里逐条认过。 */
export function sameReading({ key, side, text, recorded, dictionary, accepted }) {
  if (!dictionary) return false
  if (recorded === dictionary || houseIpa(recorded, side, text) === dictionary) return true
  return accepted.some(item => item.key === key && item.side === side && item.recorded === recorded && item.dictionary === dictionary)
}

// 缩写和全写念法相同的：[借的, 被借的]。两边音标不再一样就自动不借。
const SAME_SOUND = [['w:km#p-main', 'w:kilometre#p-main']]

export const sideOf = accent => ({ british: 'uk', american: 'us', uk: 'uk', us: 'us' })[accent]
export const audioIdOf = sha256 => sha256.slice(0, WORD_AUDIO_ID_LENGTH)

/**
 * 登记 + 词典 → 挂接表 { 键: [英, 美] }，没有的一侧是 null。同一个键同一种口音有几份录音时用后一批的（重录追加在后面）；
 * 同一批里 colour 和 color 都录了，用和词头写法一样的那份。
 * review 是 held（听出来念的不对、等重录，原因在 note）的不用。对不上的列进 dropped：不挂，也就不显示播放键，不会放错音。
 */
export function buildTable({ rows, entries, accepted, formIpa, formRows }) {
  const target = targetsOf(entries, formIpa, formRows)
  const table = new Map()
  const dropped = []
  const used = new Map()
  for (const row of rows) {
    const side = sideOf(row.accent)
    if (!side || !/^[0-9a-f]{64}$/u.test(row.sha256)) throw new Error(`登记写错了：${row.batch} ${row.item}`)
    if (row.review === 'held') continue
    if (!row.keys.trim()) dropped.push({ key: '（没有读音编号）', side, item: row.item, text: row.text, why: `登记时没对上读音，录音 ${row.ipa}` })
    for (const key of row.keys.split(' ').filter(Boolean)) {
      const now = target(key)
      const why = !now ? '词典里没有这个编号'
        : now.ipa ? (sameReading({ key, side, text: row.text, recorded: row.ipa, dictionary: now.ipa[side], accepted }) ? null : `音标不同：录音 ${row.ipa}，词典 ${now.ipa[side]}`)
          : now.headword === row.headword ? null : `短语改了写法：录音时是 ${row.headword}，现在是 ${now.headword}`
      if (why) dropped.push({ key, side, item: row.item, text: row.text, why })
      else {
        const slot = `${key} ${side}`
        const before = used.get(slot)
        const own = row.text === now.headword
        if (before && before.batch === row.batch && before.own && !own) continue
        used.set(slot, { batch: row.batch, own })
        table.set(key, { ...table.get(key), [side]: audioIdOf(row.sha256) })
      }
    }
  }
  // 同一个念法、分成两个词条的，借已有的录音：km 借 kilometre；present day 这种短语借连字符单词 present-day。自己有录音的不借。
  const words = new Map([...entries.values()].filter(entry => entry.kind !== 'phrase' && entry.headword.includes('-') && entry.pronunciations?.length === 1)
    .map(entry => [entry.headword.toLowerCase().replaceAll('-', ' '), entry.pronunciations[0].pronunciationId]))
  const lenders = [...SAME_SOUND.filter(([key, from]) => SIDES.every(side => target(key) && target(key).ipa[side] === target(from)?.ipa?.[side])),
    ...[...entries.values()].filter(entry => entry.kind === 'phrase').map(entry => [entry.entryId, words.get(entry.headword.toLowerCase())])]
  for (const [key, from] of lenders) if (table.has(from)) table.set(key, { ...table.get(from), ...table.get(key) })
  return {
    table: Object.fromEntries([...table].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, item]) => [key, SIDES.map(side => item[side] ?? null)])),
    dropped,
  }
}

export const tableText = table => `{\n${Object.entries(table).map(([key, ids]) => `${JSON.stringify(key)}:${JSON.stringify(ids)}`).join(',\n')}\n}\n`
