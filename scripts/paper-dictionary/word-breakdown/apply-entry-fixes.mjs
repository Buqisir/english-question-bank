#!/usr/bin/env node
// 把升词条的共性修补落到已提交的 indexTier 词条上（不重跑生成器，已上线的 1,446 批也覆盖到）：
//   1. promotion-ipa-overrides.json 里有的词：只有一个读音时换成人工核定的那个；
//   2. -ed/-less/-ful/-ing 形容词去掉 -er/-est 词形（cheerfuller、uselesser）；
//   3. promotion-sense-order.json 登记的义项显示顺序、改字、补折叠新义（senseId 不动）；课标主库词条也认这张表，
//      新义 id 照 dict-update 的写法（#s-new-<摘要>）并登记 editorial-senses.json；
//   4. promotion-entry-additions.json 给已有词条补的写法（variants）和变形（forms），课标主库词条也认；
//   5. 先核 promoted-sense-ids.json（已提交义项 id 只增不改），再把新义项 id 补进去。
// 改完由 entry-lint.test.mjs（verify-word-breakdown）全量把关。用法：node scripts/paper-dictionary/word-breakdown/apply-entry-fixes.mjs
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { editorialSense } from '../dict-update/annotations.mjs'
import { extendSenseLedger, senseLedgerProblems } from './entry-lint.mjs'
import { withdrawCovered } from './withdraw-covered.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const entriesDir = path.resolve(here, '../../../server/paper-dictionary/otter-data/entries')
const overrides = JSON.parse(readFileSync(path.join(here, 'promotion-ipa-overrides.json'), 'utf8')).words
const senseOrder = JSON.parse(readFileSync(path.join(here, 'promotion-sense-order.json'), 'utf8')).words
const additions = JSON.parse(readFileSync(path.join(here, 'promotion-entry-additions.json'), 'utf8')).entries
const ledgerFile = path.join(here, 'promoted-sense-ids.json')
let ledger = {}
try { ledger = JSON.parse(readFileSync(ledgerFile, 'utf8')).entries } catch (error) { if (error.code !== 'ENOENT') throw error }
const moves = JSON.parse(readFileSync(path.resolve(entriesDir, '../sense-moves.json'), 'utf8')).moves
const editorialFile = path.resolve(entriesDir, '../editorial-senses.json')
const editorialBefore = readFileSync(editorialFile, 'utf8')
const editorial = JSON.parse(editorialBefore)
const seen = new Set()
const addedSeen = new Set()
const changed = []
for (const file of readdirSync(entriesDir).filter(name => name.startsWith('w-'))) {
  const full = path.join(entriesDir, file)
  const before = readFileSync(full, 'utf8')
  const entry = JSON.parse(before)
  const order = entry.kind === 'phrase' ? undefined : senseOrder[entry.headword]
  const added = additions[entry.entryId]
  if (!entry.indexTier && !order && !added) continue
  if (order) seen.add(entry.headword)
  if (added) {
    addedSeen.add(entry.entryId)
    entry.variants = [...new Set([...entry.variants ?? [], ...added.variants ?? []])]
    for (const form of added.forms ?? []) if (!entry.forms.some(item => item.form === form.form)) entry.forms.push(form)
  }
  const fixed = entry.indexTier ? overrides[entry.headword] : undefined
  if (fixed && entry.pronunciations?.length === 1) {
    const p = entry.pronunciations[0]
    p.ipa = { uk: fixed.uk, us: fixed.us }
    p.ipaSource = '人工核定（《牛津高阶》记音）'
    delete p.needsCheck
    if (entry.ipa) entry.ipa = { uk: fixed.uk, us: fixed.us }
  }
  if (entry.indexTier && /(?:ed|less|ful|ing)$/u.test(entry.headword) && entry.forms) {
    entry.forms = entry.forms.filter(form => !form.tags?.some(tag => tag === 'comparative' || tag === 'superlative'))
  }
  if (order) {
    for (const [id, zh] of Object.entries(order.gloss ?? {})) {
      const sense = entry.senses.find(item => item.senseId === id)
      if (!sense) throw new Error(`${entry.headword}: 没有义项 ${id}`)
      sense.glossZh = zh
    }
    // pos、note：一个义项名词、动词都用（share 转发、call 召唤），词性写成 n. / v.，编号不动。
    // form 写 null：原来只管一个词形（passing），现在别的词形也用（passed）。
    for (const key of ['pos', 'note', 'form']) {
      for (const [id, value] of Object.entries(order[key] ?? {})) {
        const sense = entry.senses.find(item => item.senseId === id)
        if (!sense) throw new Error(`${entry.headword}: 没有义项 ${id}`)
        if (value === null) delete sense[key]
        else sense[key] = value
      }
    }
    for (const item of order.add ?? []) {
      if (entry.senses.some(sense => sense.glossZh === item.zh)) continue
      // 账本里撤下的 id 也算用过，不重复用。
      const used = [...entry.senses.map(sense => sense.senseId), ...Object.keys(ledger[entry.entryId] ?? {})]
      const next = Math.max(...used.map(id => Number(/#s(\d+)$/u.exec(id)?.[1] ?? 0))) + 1
      const like = entry.senses.find(sense => sense.pos === item.pos) ?? entry.senses[0]
      const senseId = entry.indexTier || entry.curriculumRoot ? `${entry.entryId}#s${next}`
        : editorialSense({ pos: item.pos, glossZh: item.zh, ...item.note ? { note: item.note } : {} }, entry, editorial,
          spec => `${entry.entryId}#s-new-${createHash('sha256').update(JSON.stringify(spec)).digest('hex').slice(0, 16)}`)
      // form：分词形容词义挂在动词下（undone、embodied），和 interest 的 interested 一样写明管哪个词形。
      entry.senses.push({ senseId, pos: item.pos, ...item.form ? { form: item.form } : {}, glossZh: item.zh, pronunciationId: like.pronunciationId,
        ...item.note ? { note: item.note } : {}, origin: 'dictionary', counts: { gaokao: 0, mock: 0 }, folded: true, examples: [] })
    }
    const front = (order.order ?? []).map(id => entry.senses.find(sense => sense.senseId === id) ?? (() => { throw new Error(`${entry.headword}: 没有义项 ${id}`) })())
    entry.senses = [...front, ...entry.senses.filter(sense => !front.includes(sense))]
  }
  const after = `${JSON.stringify(entry, null, 2)}\n`
  if (after !== before) {
    entry.version = (entry.version ?? 1) + 1
    entry.updatedAt = new Date().toISOString().slice(0, 10)
    writeFileSync(full, `${JSON.stringify(entry, null, 2)}\n`)
    changed.push(entry.headword)
  }
}
const lostAdditions = Object.keys(additions).filter(id => !addedSeen.has(id))
withdrawCovered(path.resolve(entriesDir, '..'), Object.values(additions).flatMap(({ variants = [], forms = [] }) => [...variants, ...forms.map(({ form }) => form)]))
if (lostAdditions.length) throw new Error(`promotion-entry-additions.json 登记了没有的词条：${lostAdditions.join('、')}`)
const missed = Object.keys(senseOrder).filter(word => !seen.has(word))
if (missed.length) throw new Error(`promotion-sense-order.json 登记了没有词条的词：${missed.join('、')}`)
const editorialAfter = `${JSON.stringify(editorial, null, 2)}\n`
if (JSON.stringify(editorial) !== JSON.stringify(JSON.parse(editorialBefore))) writeFileSync(editorialFile, editorialAfter)
const redirectsFile = path.resolve(entriesDir, '../entry-redirects.json')
const redirected = new Set(Object.keys(JSON.parse(readFileSync(redirectsFile, 'utf8')).redirects))
const all = readdirSync(entriesDir).filter(name => name.startsWith('w-')).map(name => JSON.parse(readFileSync(path.join(entriesDir, name), 'utf8')))
const broken = senseLedgerProblems(all, ledger, redirected, moves)
if (broken.length) throw new Error(`已提交的义项 id 被改了（重跑生成器换了编号？）：\n${broken.join('\n')}`)
const note = '已升词条每个已提交义项的 senseId → 词性。只增不改：已判行挂在 id 上（规划 12-21）。由 apply-entry-fixes.mjs 维护，entry-lint.test.mjs 核对。'
writeFileSync(ledgerFile, `${JSON.stringify({ note, entries: extendSenseLedger(all.filter(entry => !redirected.has(entry.entryId)), ledger) }, null, 0).replace(/,"w:/gu, ',\n"w:')}\n`)
console.log(JSON.stringify({ changed: changed.length, words: changed }))
