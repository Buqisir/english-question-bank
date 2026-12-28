#!/usr/bin/env node
// 给「已判到、词条文件里却一条例句都没有」的义项，从生产出现索引里取例句写进词条（BUB-479 的现补只取读者打得开的卷，学生几乎补不到）。
// 1) node missing-examples.mjs query [--min 10] [--max 99] [--entries w:take,w:catch] > q.sh   打印只读脚本，在服务器上跑一次（后台、nice）；
//      跑完有 /tmp/otter-missing.xz。再带 PART=1、2… 取：总字节数、每段 9000 字节的 xz + base64，取完删掉（连同 .log）。
//      每个义项第一行是次数，后面最多 KEEP 句候选，句子已按例句规则在服务器上筛过。
// 2) node missing-examples.mjs apply <ndjson> [--table <表.tsv>] [--skip <跳过.tsv>] [--write]   每个义项最多写 PER_SENSE 句，来自不同的卷。
//      看表时觉得判错或不合适的，把「义项 <Tab> 句子开头」写进跳过表再跑，换下一句。
// 只动 examples：匹配不读例句，不用重建索引。写完要重跑 scripts/word-books/build-word-books.mjs 、build-runtime-books.mjs 和 otter-index/build-form-bases.mjs。
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { brotliCompressSync } from 'node:zlib'
import { exampleSourceLabel } from '../../../server/paper-dictionary/otter.mjs'
import { exampleOf } from './better-examples.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const entriesDir = path.join(rootDir, 'server/paper-dictionary/otter-data/entries')
export const PER_SENSE = 2
const KEEP = 4

/** 候选的先后：真题优先，再是读着干净的（没有空、不以续写段首标记 Paragraph 1: 开头、目标词不是句中大写的书名店名），
 *  不是推断来的、长短合适的（7–28 词），最后新卷优先。专有名词每句都大写，先后不受影响。 */
export function candidateOrder({ tier, text, source, year, start = 0 }) {
  const words = text.trim().split(/\s+/u).length
  const before = [...text].slice(0, start).join('').trimEnd()
  const named = /^\p{Lu}/u.test([...text][start] ?? '') && before !== '' && !/[.?!…:“”"—–•●*-]$/u.test(before)
  const messy = named || /[_＿]{2,}|^\s*para(?:graph)?\.?\s*\d/iu.test(text)
  return [tier === 'gaokao' ? 0 : 1, messy ? 1 : 0, source === 'neighbor' ? 1 : 0, words >= 7 && words <= 28 ? 0 : 1, -(year ?? 0)]
}
export const byOrder = (a, b) => {
  const left = candidateOrder(a), right = candidateOrder(b)
  return left.map((value, at) => value - right[at]).find(Boolean) ?? 0
}

/** 名词义却标在 -ed 形式上（when prompted、masked figure）：那是动词或形容词，多半判错了，不拿来当例句。 */
export const isVerbFormOfNoun = (surface, headword, pos) => /^n\b/u.test(pos ?? '') && /ed$/iu.test(surface) && surface.toLowerCase() !== headword.toLowerCase()

/** 按先后挑最多 limit 句：每份卷一句，文字不重复；几乎一样的两句（同一篇文章两份卷各印一遍、改了几个词）只留一句。挑好以后没有空的排前面，再是不超过 45 个词的，真题也让。 */
export function pickExamples(rows, limit, usable = row => row) {
  const papers = new Set(), texts = [], picked = []
  const alike = (a, b) => [...a].filter(word => b.has(word)).length >= 0.8 * Math.min(a.size, b.size)
  for (const row of rows.toSorted(byOrder)) {
    if (picked.length >= limit) break
    const words = new Set(row.text.toLowerCase().match(/[a-z]+/gu) ?? [])
    if (papers.has(row.paper) || texts.some(other => alike(words, other))) continue
    const item = usable(row)
    if (!item) continue
    papers.add(row.paper); texts.push(words); picked.push([(/[_＿]{2,}/u.test(item.text) ? 2 : 0) + (item.text.trim().split(/\s+/u).length > 45 ? 1 : 0), item])
  }
  return picked.toSorted((a, b) => a[0] - b[0]).map(([, item]) => item)
}

const SERVER = `import { DatabaseSync } from 'node:sqlite'
import { readdirSync, readFileSync, realpathSync } from 'node:fs'
const ROOT = realpathSync('/opt/eqb/current')
const { splitSentences } = await import(ROOT + '/shared/paper-selection/segmentation.mjs')
const { openOtterDictionary } = await import(ROOT + '/server/paper-dictionary/otter.mjs')
const { readSenseSkipList } = await import(ROOT + '/server/paper-dictionary/senseSkipList.mjs')
const { exampleOf } = await import(ROOT + '/scripts/paper-dictionary/otter-index/better-examples.mjs')
const skipped = new Set(readSenseSkipList(ROOT).ids)
if (!skipped.size) throw new Error('虚词名单没读到')
const db = new DatabaseSync('/opt/eqb/shared/data/paper-dictionary/otter.sqlite', { readOnly: true })
const uses = db.prepare(\`SELECT o.sense_id s, COUNT(*) n, COUNT(DISTINCT o.paper_id) papers, SUM(p.visibility = 'public') pub, SUM(p.tier = 'gaokao') real FROM occurrence o
  JOIN paper_index p ON p.paper_id = o.paper_id AND p.status = 'indexed' WHERE o.entry_id = ? AND o.sense_id IS NOT NULL AND o.ambiguous = 0 AND o.rep_all = 1 GROUP BY 1\`)
const rowsOf = db.prepare(\`SELECT o.paper_id, o.group_id, o.sentence, o.start_cp, o.end_cp, o.surface, o.sense_source, p.tier, p.year, p.title, b.text, b.paragraph_id, b.block_hash
  FROM occurrence o JOIN paper_index p ON p.paper_id = o.paper_id AND p.status = 'indexed' JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
  WHERE o.entry_id = ? AND o.sense_id = ? AND o.role = 'passage' AND o.ambiguous = 0 AND o.rep_all = 1 AND b.paragraph_id IS NOT NULL
  ORDER BY p.tier <> 'gaokao', o.sense_source = 'neighbor', p.year DESC, o.paper_id, o.ordinal, o.sentence, o.start_cp\`)
const dictionary = openOtterDictionary(ROOT), dir = ROOT + '/server/paper-dictionary/otter-data/entries/'
for (const name of readdirSync(dir).filter(name => name.endsWith('.json'))) {
  const entry = JSON.parse(readFileSync(dir + name, 'utf8'))
  if (skipped.has(entry.entryId)) continue
  const missing = (dictionary.entryById(entry.entryId)?.senses ?? []).filter(sense => !sense.examples.length)
  if (!missing.length) continue
  const used = new Map(uses.all(entry.entryId).map(row => [row.s, row]))
  for (const { senseId } of missing) {
    const use = used.get(senseId)
    if (!use) continue
    const want = (use.n >= MIN && use.n <= MAX) || ENTRIES.includes(entry.entryId)
    console.log(JSON.stringify({ entry: entry.entryId, sense: senseId, n: use.n, papers: use.papers, real: use.real, pub: use.pub, ...(want && { want }) }))
    if (!want) continue
    const found = []
    for (const row of rowsOf.iterate(entry.entryId, senseId)) {
      const sentences = splitSentences(row.text), text = sentences[row.sentence - 1]?.text ?? ''
      if (text.trim().split(/\\s+/u).length < 5 || /[\\u4e00-\\u9fff]/u.test(text.replace(/[（(][^（()）]*[)）]/gu, ''))) continue
      const item = { entry: entry.entryId, sense: senseId, paper: row.paper_id, source: row.sense_source, title: row.title, tier: row.tier, year: row.year, group: row.group_id,
        paragraph: row.paragraph_id, hash: row.block_hash, sentence: row.sentence, start: row.start_cp, end: row.end_cp, surface: row.surface,
        text, before: (sentences[row.sentence - 2]?.text ?? '').slice(-30), after: (sentences[row.sentence]?.text ?? '').slice(0, 10) }
      let good = null
      try { good = exampleOf(item, entry) } catch {}
      if (good) found.push(item)
      if (found.length >= 60) break
    }
    for (const item of pickExamples(found, KEEP)) console.log(JSON.stringify(item))
  }
}
`

function queryScript(min, max, entries) {
  const code = `const MIN = ${min}, MAX = ${max}, KEEP = ${KEEP}, ENTRIES = ${JSON.stringify(entries)}\n${candidateOrder.toString()}\nconst byOrder = ${byOrder.toString()}\n${pickExamples.toString()}\n${SERVER}`
  return `T=/tmp/otter-missing.xz
if [ "\${PART:-0}" = 0 ]; then
( nice -n 19 node --no-warnings --input-type=module -e "$(echo ${brotliCompressSync(Buffer.from(code)).toString('base64')} | base64 -d | node -e 'process.stdin.toArray().then(b=>process.stdout.write(require("zlib").brotliDecompressSync(Buffer.concat(b))))')" | xz -9 > $T.part && mv $T.part $T ) > /tmp/otter-missing.log 2>&1 < /dev/null &
exit
fi
echo; stat -c %s $T
tail -c +$(( (\${PART:-1} - 1) * 9000 + 1 )) $T | head -c 9000 | base64 -w0`
}

function apply(file, { table, skip, write }) {
  const skips = Map.groupBy(skip ? readFileSync(skip, 'utf8').trim().split('\n').map(line => line.split('\t')) : [], ([senseId]) => senseId)
  const lines = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
  const wanted = lines.filter(line => line.want), rows = Map.groupBy(lines.filter(line => line.text), row => row.sense)
  const fileOf = new Map(readdirSync(entriesDir).filter(name => name.endsWith('.json')).map(name => [JSON.parse(readFileSync(path.join(entriesDir, name), 'utf8')).entryId, name]))
  const out = [], none = [], total = { senses: 0, examples: 0, gaokao: 0 }
  for (const [entryId, senses] of Map.groupBy(wanted, line => line.entry)) {
    const at = path.join(entriesDir, fileOf.get(entryId))
    const entry = JSON.parse(readFileSync(at, 'utf8'))
    let touched = false
    for (const want of senses) {
      const target = entry.senses.find(({ senseId }) => senseId === want.sense)
      if (!target) { none.push({ ...want, why: '义项已不在' }); continue }
      const banned = skips.get(want.sense) ?? []
      const picked = pickExamples(rows.get(want.sense) ?? [], PER_SENSE, row => {
        if (isVerbFormOfNoun(row.surface, entry.headword, target.pos)) return null
        const example = exampleOf(row, entry)
        return example && !banned.some(([, start]) => example.text.startsWith(start)) && !target.examples.some(({ text }) => text === example.text) ? example : null
      })
      if (!picked.length) { none.push({ ...want, headword: entry.headword, gloss: target.glossZh, why: '没有合适的句子' }); continue }
      target.examples.unshift(...picked)
      touched = true
      total.senses += 1; total.examples += picked.length; total.gaokao += picked.filter(({ tier }) => tier === 'gaokao').length
      for (const example of picked) out.push([want.sense, entry.headword, target.pos, target.glossZh, want.n, example.text, exampleSourceLabel(example.source.paperId, example.source.paperTitle, example.source.groupId)])
    }
    if (!write || !touched) continue
    entry.version += 1
    entry.updatedAt = new Date().toISOString().slice(0, 10)
    writeFileSync(at, `${JSON.stringify(entry, null, 2)}\n`)
  }
  if (table) writeFileSync(table, `${out.map(cells => cells.map(cell => String(cell ?? '').replace(/\s+/gu, ' ')).join('\t')).join('\n')}\n`)
  console.log(`要补 ${wanted.length} 个义项：补上 ${total.senses} 个、${total.examples} 句（真题 ${total.gaokao} 句），没补上 ${none.length} 个`)
  for (const item of none) console.log(`  ${item.sense}\t${item.headword ?? ''}\t${item.gloss ?? ''}\t${item.n} 次\t${item.why}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...rest] = process.argv.slice(2)
  const valueOf = flag => (rest.includes(flag) ? rest[rest.indexOf(flag) + 1] : null)
  if (command === 'query') console.log(queryScript(Number(valueOf('--min') ?? 10), Number(valueOf('--max') ?? 1e9), (valueOf('--entries') ?? '').split(',').filter(Boolean)))
  else if (command === 'apply' && existsSync(rest[0] ?? '')) apply(rest[0], { write: rest.includes('--write'), table: valueOf('--table'), skip: valueOf('--skip') })
  else throw new Error('用法：missing-examples.mjs query [--min <次数>] [--max <次数>] [--entries <词条,…>] | apply <ndjson> [--table <表.tsv>] [--skip <跳过.tsv>] [--write]')
}
