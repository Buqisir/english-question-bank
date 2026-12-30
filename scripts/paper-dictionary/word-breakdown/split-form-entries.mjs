#!/usr/bin/env node
// 只属于某个变形的意思（heated 激烈的、farming 农业生产、including 包括）从原形分出来，变形单独立词条（BUB-789）。
// 读 form-splits.json，一次改齐：新词条、原形撤义项、sense-moves.json（旧判义上线后走 sense-moves 接口跟过去）、
// shared-forms.json（两边都作候选）、editorial-senses.json、sense-familiarity.json、phrase-word-senses.json。
// 已经分过的词跳过，可以重跑；以后要再分，在 form-splits.json 加一行再跑。
//   node scripts/paper-dictionary/word-breakdown/split-form-entries.mjs [--date 2026-12-30]
// 跑完照常重新生成：apply-entry-fixes → build-extra-entries → build-form-bases → build-word-books → build-sense-assets → …
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { readMatchEntries } from '../../../server/paper-dictionary/otterIndexer.mjs'
import { locateTarget } from '../../../server/paper-dictionary/exampleMark.mjs'
import { findContestedForms, findHomographs } from '../../../server/paper-dictionary/sharedForms.mjs'
import { withdrawCovered } from './withdraw-covered.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const dataDir = path.join(rootDir, 'server/paper-dictionary/otter-data')
const at = process.argv.indexOf('--date')
const today = at > 0 ? process.argv[at + 1] : new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
const splits = JSON.parse(readFileSync(path.join(import.meta.dirname, 'form-splits.json'), 'utf8'))
const data = name => path.join(dataDir, name)
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const entryOf = senseId => senseId.split('#')[0]
const entryFile = id => data(`entries/${id.replace(':', '-')}.json`)
const cached = new Map()
const touched = new Set()
const entry = id => { if (!cached.has(id)) cached.set(id, read(entryFile(id))); return cached.get(id) }
const add = (a, b, sign = 1) => ({ gaokao: a.gaokao + sign * b.gaokao, mock: a.mock + sign * b.mock })
const NONE = { gaokao: 0, mock: 0 }

const moved = new Map() // 旧义项 → 新义项，旧的撤下
const kept = new Map() // 旧义项留在原形、只把这个写法的判义换过去的（上线后走 sense-switches）
const created = []

/** 例句讲的是不是这个写法：有高亮看高亮，老例句没标高亮的看句子里有没有这个词。 */
const usesForm = ({ text, target }, forms) => target ? Boolean(locateTarget(text, target, { headword: forms[0], variants: forms }))
  : text.toLowerCase().split(/[^\p{L}]+/u).some(word => forms.includes(word))
const readdress = (example, from, to) => ({ ...example, exampleId: example.exampleId.replace(`${from}#`, `${to}#`) })

for (const [word, row] of Object.entries(splits.words)) {
  const entryId = row.entryId ?? `w:${word}`
  if (existsSync(entryFile(entryId))) continue
  const base = entry(row.base)
  const forms = [word, ...row.variants ?? []]
  const pronunciations = [{ pronunciationId: `${entryId}#p-main`, ipa: row.ipa, ipaSource: '原形读音加词尾拼出（《牛津高阶》记音），不规则的人工写', audio: { uk: null, us: null } }]
  const senses = row.senses.map((item, index) => {
    const senseId = `${entryId}#s${index + 1}`
    const olds = item.from.map(id => entry(entryOf(id)).senses.find(sense => sense.senseId === id) ?? (() => { throw new Error(`${word}：没有义项 ${id}`) })())
    const examples = olds.flatMap((old, n) => old.examples.filter(example => usesForm(example, forms)).map(example => readdress(example, entryOf(item.from[n]), entryId)))
    // 旧义项留在原形的：keep 不写 id 就是 from 全留，写了只留那一条。
    const stays = id => Boolean(item.keep) && (!item.keep.id || item.keep.id === id)
    const counts = item.counts ?? add(olds.reduce((sum, old) => add(sum, old.counts), NONE), item.keep?.counts ?? NONE, -1)
    let pronunciationId = pronunciations[0].pronunciationId
    if (item.ipa) {
      pronunciationId = `${entryId}#p-s${index + 1}`
      pronunciations.push({ ...pronunciations[0], pronunciationId, ipa: item.ipa, label: item.glossZh })
      pronunciations[0].label ??= '其他意思'
    }
    for (const [n, id] of item.from.entries()) {
      if (stays(id)) kept.set(id, senseId); else moved.set(id, senseId)
      const from = entry(entryOf(id))
      from.counts = add(from.counts, olds.length === 1 ? counts : stays(id) ? add(olds[n].counts, item.keep.counts, -1) : olds[n].counts, -1)
      touched.add(from.entryId)
      if (!stays(id)) { from.senses = from.senses.filter(sense => sense.senseId !== id); continue }
      const old = olds[n]
      delete old.form
      if (item.keep.pos) old.pos = item.keep.pos
      if (item.keep.glossZh) old.glossZh = item.keep.glossZh
      old.counts = item.keep.counts ?? add(old.counts, counts, -1)
      const rest = old.examples.filter(example => !usesForm(example, forms))
      old.examples = rest
    }
    return { senseId, pos: item.pos, glossZh: item.glossZh, pronunciationId, ...item.note ? { note: item.note } : {},
      origin: examples.some(({ tier }) => tier === 'gaokao') || counts.gaokao ? 'gaokao' : counts.mock ? 'mock' : 'dictionary', counts, folded: olds.every(old => old.folded), examples: examples.slice(0, 3) }
  })
  const suffix = /ing$/u.test(word) ? 'ing' : /ed$/u.test(word) ? 'ed' : null
  // 不规则的（written、broken）没有字面拆法，只记词源。原形超纲的，变形也超纲。
  const regular = suffix && !['said'].includes(word)
  const created_ = {
    entryId, headword: word, kind: 'word', lists: [],
    indexTier: ['offSyllabus', 'opaque'].includes(base.indexTier) ? base.indexTier : 'derived',
    derivedFrom: row.base,
    ...regular ? { morphology: { kind: 'derivation', parts: [{ text: base.headword, kind: 'base', entryId: row.base }, { text: suffix, kind: 'suffix' }] } } : {},
    variants: row.variants ?? [], ipa: { ...row.ipa }, audio: { uk: null, us: null }, pronunciations,
    forms: row.plural ? [{ form: row.plural, tags: ['plural'] }] : [],
    counts: senses.reduce((sum, sense) => add(sum, sense.counts), NONE), unassignedCounts: { ...NONE },
    senses, droppedSenses: [], version: 1, updatedAt: today,
  }
  cached.set(entryId, created_)
  created.push(entryId)
}
for (const [id, { to, glossZh }] of Object.entries(splits.merged)) {
  const from = entry(entryOf(id))
  const old = from.senses.find(sense => sense.senseId === id)
  if (!old) continue
  const target = entry(entryOf(to))
  target.senses.find(sense => sense.senseId === to).glossZh = glossZh
  from.senses = from.senses.filter(sense => sense !== old)
  moved.set(id, to)
  touched.add(from.entryId).add(target.entryId)
}
for (const id of touched) { const item = entry(id); item.version = (item.version ?? 1) + 1; item.updatedAt = today }
for (const id of [...touched, ...created]) writeFileSync(entryFile(id), `${JSON.stringify(entry(id), null, 2)}\n`)

/** 原样改一张表：格式照旧文件（有的一行一条，有的缩进两格）。 */
function rewrite(file, change) {
  const before = readFileSync(file, 'utf8')
  const after = change(before)
  if (after !== before) writeFileSync(file, after)
}
const newId = id => moved.get(id) ?? null
if (moved.size) {
  rewrite(data('sense-moves.json'), text => {
    let out = text
    // 早先改挂到这里的跟着往前走，表里不留两段。
    for (const [id, to] of moved) out = out.replaceAll(`: ${JSON.stringify(id)}`, () => `: ${JSON.stringify(to)}`)
    const byBase = Map.groupBy(moved, ([id]) => entryOf(id))
    const rows = [...byBase.values()].map(list => `    ${list.map(([id, to]) => `${JSON.stringify(id)}: ${JSON.stringify(to)}`).join(', ')}`)
    out = out.replace(/\n {2}\},\n {2}"rehome"/u, end => `,\n${rows.join(',\n')}${end}`)
    if (Object.keys(JSON.parse(out).moves).length !== Object.keys(JSON.parse(text).moves).length + moved.size) throw new Error('sense-moves.json 没接上')
    return out
  })
  rewrite(data('editorial-senses.json'), text => {
    const file = JSON.parse(text)
    for (const id of moved.keys()) delete file[id]
    for (const id of kept.keys()) if (file[id]) throw new Error(`${id} 在 editorial-senses.json 里，要手改`)
    return `${JSON.stringify(file, null, 2)}\n`
  })
  // 课本里学过的意思还是学过的：标记跟着义项走；几条并成一条的，有一条是课本义就算。
  rewrite(data('sense-familiarity.json'), text => {
    const { senses, ...head } = JSON.parse(text)
    const next = new Map()
    for (const [id, value] of Object.entries(senses)) {
      const to = newId(id)
      if (!to || kept.has(id)) next.set(id, value)
      const target = to ?? kept.get(id)
      if (target && (!next.has(target) || value.label === 'familiar') && !(target in senses)) next.set(target, value)
    }
    return `${JSON.stringify(head).slice(0, -1)},"senses":{${[...next].map(([id, value]) => `${JSON.stringify(id)}:${JSON.stringify(value)}`).join(',\n')}}}`
  })
  rewrite(data('phrase-word-senses.json'), text => {
    const file = JSON.parse(text)
    let out = text
    for (const [phraseId, map] of Object.entries(file.senses)) {
      // 短语里写的就是这个变形（driving force）才跟过去；写的是原形的别的变形（as follows）由表里的 phrases 指定。
      const phrase = entry(entryOf(phraseId))
      const words = new Set([phrase.headword, ...phrase.variants ?? [], ...(phrase.forms ?? []).map(item => item.form)].join(' ').toLowerCase().split(/[^a-z']+/u))
      const next = Object.fromEntries(Object.entries(map).flatMap(([id, senseId]) => {
        const to = moved.get(senseId)
        if (!to) return [[id, senseId]]
        return words.has(entry(entryOf(to)).headword) ? [[id, to], [entryOf(to), to]] : [[id, splits.phrases[phraseId]?.[id] ?? (() => { throw new Error(`${phraseId}：${senseId} 改挂到 ${to} 了，在 phrases 里指定这里的单词义`) })()]]
      }))
      const [was, now] = [map, next].map(value => `${JSON.stringify(phraseId)}: ${JSON.stringify(value)}`)
      if (was !== now) { if (!out.includes(was)) throw new Error(`phrase-word-senses.json 里找不到 ${was}`); out = out.replace(was, () => now) }
    }
    return out
  })
}
withdrawCovered(dataDir, created.flatMap(id => [entry(id).headword, ...entry(id).variants, ...entry(id).forms.map(({ form }) => form)]))
const matchEntries = readMatchEntries(rootDir)
rewrite(data('shared-forms.json'), text => {
  const shared = JSON.parse(text)
  const listed = form => ['forms', 'exclusive', 'sole', 'contested'].some(table => Object.hasOwn(shared[table] ?? {}, form))
  const mine = new Set(Object.entries(splits.words).map(([word, row]) => row.entryId ?? `w:${word}`))
  for (const [table, found] of [['forms', findHomographs(matchEntries)], ['contested', findContestedForms(matchEntries)]]) {
    for (const [form, ids] of found) if (!listed(form) && ids.some(id => mine.has(id))) shared[table][form] = ids
    shared[table] = Object.fromEntries(Object.entries(shared[table]).sort(([a], [b]) => a.localeCompare(b)))
  }
  return `${JSON.stringify(shared, null, 2)}\n`
})
console.log(JSON.stringify({ created: created.length, moved: moved.size, kept: Object.fromEntries(kept), entries: readdirSync(data('entries')).length }))
