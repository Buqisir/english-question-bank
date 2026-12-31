#!/usr/bin/env node
// 词汇报告的真题区间表（BUB-634）：导入一份新真题以后更新一次。
//   在有词典索引的机器上（只读）：node scripts/paper-dictionary/vocab-report/update-reference.mjs --index <otter.sqlite> --out measured.json
//   在仓库里：                    node scripts/paper-dictionary/vocab-report/update-reference.mjs --measured measured.json --write
// 索引和仓库在同一台机器上时一条就够：--index <otter.sqlite> --write。
// 参照组按规则挑（vocabReference.mjs 的 selectReference：最近六年的新高考、浙江、几省联考），新一年进来最老一年退出。
// 不加 --write 只列出哪一项会变、从多少到多少，人看过再写。表里只有数，没有考题文字。
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { measuredReport, selectReference, vocabReference, VOCAB_REFERENCE_FILE } from '../../../server/paper-dictionary/vocabReference.mjs'

const rootDir = path.resolve(import.meta.dirname, '../../..')
const { values } = parseArgs({ options: { index: { type: 'string' }, measured: { type: 'string' }, out: { type: 'string' }, write: { type: 'boolean', default: false } } })
if (!values.index === !values.measured) throw new Error('--index 和 --measured 给一个')

async function measure(filePath) {
  const { openOtterIndex } = await import('../../../server/paper-dictionary/otterIndex.mjs')
  const { loadEntryMetaAsync } = await import('../../../server/paper-dictionary/otterInsightsEngine.mjs')
  const { runStepsSync } = await import('../../../server/paper-dictionary/steps.mjs')
  const { createVocabReports } = await import('../../../server/paper-dictionary/vocabReport.mjs')
  const index = openOtterIndex({ filePath, readOnly: true })
  try {
    const lexicon = (await loadEntryMetaAsync(rootDir)).vocabWords()
    const reports = createVocabReports({ rootDir, reference: {} })
    const ids = selectReference(index.db.prepare("SELECT paper_id FROM paper_index WHERE status = 'indexed'").all().map(row => row.paper_id))
    return Object.fromEntries(ids.map(paperId => [paperId, measuredReport(runStepsSync(reports.steps(index, { paperId, viewer: { staff: true }, lexicon })))]))
  } finally { index.close() }
}

const NAMES = { words: '原文词数', choices: '选项平均词数', sentence: '平均句长', derived: '派生合成占比', offWords: '超纲词个数', load: '四篇阅读总词数' }
/** 每项的最低到最高和几份卷。借 compare 算：拿一份不在表里的假卷去比。 */
function rangesOf(papers) {
  const probe = { slots: {}, paper: {} }
  for (const { shape, slots, paper } of Object.values(papers)) {
    if (shape) continue
    for (const [slot, item] of Object.entries(slots)) Object.assign(probe.slots[slot] ??= {}, item)
    Object.assign(probe.paper, paper)
  }
  const compared = vocabReference({ papers })('probe', probe)
  return Object.fromEntries([['整卷', compared?.paper ?? {}], ...Object.entries(compared?.slots ?? {})].flatMap(([slot, items]) =>
    Object.entries(items).map(([metric, { min, max, papers: count }]) => [`${slot} ${NAMES[metric]}`, { min, max, count }])))
}

const measured = values.index ? await measure(values.index) : JSON.parse(readFileSync(values.measured, 'utf8'))
if (values.out) writeFileSync(values.out, `${JSON.stringify(measured, null, 1)}\n`)
const file = path.join(rootDir, VOCAB_REFERENCE_FILE)
let before = {}
try { before = JSON.parse(readFileSync(file, 'utf8')).papers } catch (error) { if (error.code !== 'ENOENT') throw error }
const merged = { ...before, ...measured }
const kept = selectReference(Object.keys(merged))
const papers = Object.fromEntries(kept.map(id => [id, merged[id]]))
const ids = new Set(kept)
console.log(`参照组 ${kept.length} 份。新增：${kept.filter(id => !before[id]).join('、') || '无'}；退出：${Object.keys(before).filter(id => !ids.has(id)).join('、') || '无'}`)
for (const id of kept) {
  const { slots, paper, missing = [] } = papers[id]
  delete papers[id].missing
  const gaps = Object.entries(slots).flatMap(([slot, item]) => [
    item.words < 100 ? `${slot} 只有 ${item.words} 个词，正文或表格没录全` : null, item.derived === undefined ? `${slot} 待核太多，不参加占比` : null,
    (slot.startsWith('reading') || slot === 'seven-choices') && item.choices === undefined ? `${slot} 选项没录全` : null]).filter(Boolean)
  if (gaps.length || paper.load === undefined) console.log(`  ${id}：${[...gaps, ...(paper.load === undefined ? ['没有四篇阅读，不参加总词数'] : [])].join('；')}`)
  for (const [slot, item] of Object.entries(slots)) {
    if (item.words >= 100) continue
    for (const metric of ['words', 'sentence', 'derived', 'offWords']) delete item[metric]
    for (const metric of Object.keys(paper)) delete paper[metric]
  }
  if (missing.some(slot => kept.filter(other => papers[other].slots[slot]).length >= 5)) {
    console.log(`  ${id}：${missing.join('、')} 正文里没有英文词，整卷的数不参加`)
    for (const metric of Object.keys(paper)) delete paper[metric]
  }
}
const [old, now] = [rangesOf(before), rangesOf(papers)]
const changes = Object.entries(now).filter(([key, { min, max }]) => old[key]?.min !== min || old[key]?.max !== max)
for (const [key, { min, max, count }] of changes) console.log(`  ${key}：${old[key] ? `${old[key].min}–${old[key].max} → ` : ''}${min}–${max}（${count} 份）`)
const lost = Object.keys(old).filter(key => !now[key])
if (lost.length) console.log(`  没有区间了：${lost.join('、')}`)
if (!changes.length && !lost.length) console.log('  区间没有变')
if (values.write) {
  const line = ([id, item]) => `${JSON.stringify(id)}:${JSON.stringify(item)}`
  writeFileSync(file, `{"schema":"vocab-reference-v1","papers":{\n${Object.entries(papers).map(line).join(',\n')}\n}}\n`)
  console.log(`写好 ${VOCAB_REFERENCE_FILE}`)
} else if (!values.out) console.log('没有写。看过没问题再加 --write')
