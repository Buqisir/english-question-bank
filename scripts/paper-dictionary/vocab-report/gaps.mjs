#!/usr/bin/env node
// 词汇报告缺判的篇（BUB-634）：新卷没判过，或返修后字变了，页面显示「待核」。规则在 server/paper-dictionary/vocabGaps.mjs。
//   node scripts/paper-dictionary/vocab-report/gaps.mjs                       列出待判清单
//   node scripts/paper-dictionary/vocab-report/gaps.mjs check <paperId>       查线上一份卷，写进清单；不缺了就从清单拿掉
//   node scripts/paper-dictionary/vocab-report/gaps.mjs draft --judgments DIR --out FILE   把清单出成补判草稿：旧判断照填，只列要新判的词
// 平时不用手动查：导题、返修软发布后的完工单（fast-import.mjs done-check）会查并记进清单，scan-library.mjs --server 查全库。
// check 按 main 上的判断表算；取不到 main 才用本机的，只报、不动清单。一次只看一份卷，不许拿它遍历全库。草稿带考题正文，--out 只许写在仓库外。补判步骤见 docs/cuts/otter-index/contract.md 第 9 节。
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { loadEntryMetaAsync } from '../../../server/paper-dictionary/otterInsightsEngine.mjs'
import { gapText, lowercasedByFamily } from '../../../server/paper-dictionary/vocabGaps.mjs'
import { readVocabReportTables } from '../../../server/paper-dictionary/vocabReport.mjs'
import { onlineSession, onlineVocab, readOnlinePassages } from '../../import-pipeline/lib-done-sheet-read.mjs'
import { LOCAL_TABLES } from './live-tables.mjs'
import { draftPassage, pendingDir, readPending, recordGaps } from './pending.mjs'

const rootDir = path.resolve(import.meta.dirname, '../../..')
const { values, positionals: [command = 'list', paperId, ...more] } = parseArgs({ allowPositionals: true, options: { judgments: { type: 'string' }, out: { type: 'string' } } })
const usage = () => { throw new Error('用法：gaps.mjs、gaps.mjs check <一个 paperId>、gaps.mjs draft --judgments DIR --out FILE') }
const line = ({ paperId: id, version, gaps }) => `${id}（${version}）：${gaps.map(gap => `${gapText(gap)}（${gap.found} 发现）`).join('；')}`
const meta = async () => ({ tables: readVocabReportTables(rootDir), lexicon: (await loadEntryMetaAsync(rootDir)).vocabWords() })

if (command === 'list') {
  const papers = readPending()
  console.log(papers.length ? `待判 ${papers.length} 份卷、${papers.reduce((sum, { gaps }) => sum + gaps.length, 0)} 篇（${pendingDir()}）\n${papers.map(line).join('\n')}` : '待判清单是空的')
} else if (command === 'check') {
  if (!paperId || more.length) usage()
  const get = await onlineSession()
  const { consumption, version, listeningAnalysis } = await readOnlinePassages(paperId, get, { listening: true })
  const { gaps, texts, local } = await onlineVocab({ paperId, consumption, listeningAnalysis })
  if (!Object.keys(texts).length) throw new Error(`${paperId} 没读到正文，没查`)
  const file = recordGaps({ paperId, version, gaps, texts, local })
  const by = local ? `（${LOCAL_TABLES}，清单没动）` : ''
  console.log(gaps.length ? `${paperId}：${gaps.map(gapText).join('；')}${by}${file ? `。已记进 ${file}` : local ? '' : '。这台机器没有项目文件夹，没记进清单'}` : `${paperId}：${Object.keys(texts).length} 篇都判过，字没变${by}`)
} else if (command === 'draft') {
  if (!values.judgments || !values.out || !path.relative(rootDir, path.resolve(values.out)).startsWith('..')) usage()
  const old = Object.assign({}, ...readdirSync(values.judgments).filter(name => /^[\w-]+\.json$/u.test(name)).map(name => JSON.parse(readFileSync(path.join(values.judgments, name), 'utf8')).passages ?? {}))
  const { tables, lexicon } = await meta()
  const passages = {}, todo = []
  for (const { paperId: id, gaps, texts = {} } of readPending()) {
    const lowercased = lowercasedByFamily(texts)
    for (const { family } of gaps) {
      if (!texts[family]) { console.log(`${id} ${family}：清单里没有正文，先跑 check ${id}`); continue }
      const key = `${id}:${family}`
      const draft = draftPassage({ family, text: texts[family], old: old[key] ?? old[key.replace('paper-gaokao-', '')], tables, lexicon, lowercased: lowercased(family) })
      passages[key] = draft.item
      todo.push(...draft.todo.map(item => ({ key, ...item })), ...draft.dropped.map(dropped => ({ key, dropped })))
    }
  }
  writeFileSync(values.out, `${JSON.stringify({ words: {}, passages, unfamiliar: {}, judged: [], todo }, null, 1)}\n`)
  console.log(`${Object.keys(passages).length} 篇，要判 ${todo.length} 处：${values.out}`)
} else usage()
