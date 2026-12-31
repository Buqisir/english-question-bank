#!/usr/bin/env node
// 给「只有多空句或半截句可出」的义项，从生产出现索引里另找一句读得通的，写进词条（BUB-710）。每次重建、或判完一批以后可以重跑。
// 1) node better-examples.mjs query > q.sh        打印只读查询脚本，在服务器上跑一次；输出是总字节数、空行、每段 9000 字节的 xz + base64，
//                                                  PART=2、3… 取后面几段，取完删 /tmp/otter-better.xz。
// 2) node better-examples.mjs apply <ndjson> [--table <表.md>] [--skip <跳过.tsv>] [--write]   按例句规则各取第一句；不加 --write 只列表，不改词条。
//    看表时觉得判错或不合适的，把「义项 <Tab> 句子开头」写进跳过表再跑，换下一句。
// 3) node better-examples.mjs count               现在各有几个；verify-otter-index 里的上限只许调低。
// 只动 examples：匹配不读例句，不用重建索引。
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { brotliCompressSync } from 'node:zlib'
import { hasManyBlanks, isBlankPrompt, isCutAtTitle, isErrorCorrectionGroup, isHalfSentence, isInsideName, isReadableSentence, leadingBlankLength }
  from '../../../server/paper-dictionary/exampleRules.mjs'
import { locateTarget } from '../../../server/paper-dictionary/exampleMark.mjs'
import { exampleSourceLabel, openOtterDictionary } from '../../../server/paper-dictionary/otter.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const entriesDir = path.join(rootDir, 'server/paper-dictionary/otter-data/entries')
const PER_SENSE = 12
const MIN_WORDS = 5
const kind = { textOf: ({ text }) => text, isOption: ({ source }) => source.locator?.option !== undefined }

/** 页面上第一句只能出多空句（blanks）或半截句（half）的义项：[{ entryId, senseId, kind, text }]。 */
export function poorExampleSenses(dictionary, entryIds) {
  const poor = []
  for (const entryId of entryIds) {
    for (const { senseId, examples } of dictionary.entryById(entryId)?.senses ?? []) {
      if (examples.some(example => isReadableSentence(example, kind))) continue
      const body = examples.filter(example => !kind.isOption(example))
      const worst = body.find(({ text }) => hasManyBlanks(text)) ?? body.find(({ text }) => isHalfSentence(text))
      if (worst) poor.push({ entryId, senseId, kind: hasManyBlanks(worst.text) ? 'blanks' : 'half', text: examples[0].text })
    }
  }
  return poor
}

const fileOf = new Map()
const readEntry = name => JSON.parse(readFileSync(path.join(entriesDir, name), 'utf8'))
function currentPoor() {
  for (const name of readdirSync(entriesDir).filter(name => name.endsWith('.json'))) fileOf.set(readEntry(name).entryId, name)
  return poorExampleSenses(openOtterDictionary(rootDir), fileOf.keys())
}

// 在服务器上跑：每个义项按真题优先、逐条判过的先于推断的、新卷优先读已判到它的正文句，句子按线上同一个切句函数取，明显不能用的先去掉，各留 PER_SENSE 句。
const SERVER = `import { DatabaseSync } from 'node:sqlite'
const { splitSentences } = await import('/opt/eqb/current/shared/paper-selection/segmentation.mjs')
const db = new DatabaseSync('/opt/eqb/shared/data/paper-dictionary/otter.sqlite', { readOnly: true })
const rows = db.prepare(\`SELECT o.paper_id, o.group_id, o.sentence, o.sentence_start, o.start_cp, o.end_cp, o.surface, o.sense_source, p.tier, p.year, p.title,
    b.text, b.paragraph_id, b.block_hash FROM occurrence o
  JOIN paper_index p ON p.paper_id = o.paper_id AND p.status = 'indexed'
  JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
  WHERE o.entry_id = ? AND o.sense_id = ? AND o.role = 'passage' AND o.ambiguous = 0 AND o.rep_all = 1 AND b.paragraph_id IS NOT NULL
  ORDER BY p.tier <> 'gaokao', o.sense_source = 'neighbor', p.year DESC, o.paper_id, o.ordinal, o.sentence, o.start_cp\`)
for (const [entry, sense] of WANT) {
  let n = 0
  for (const row of rows.iterate(entry, sense)) {
    const sentences = splitSentences(row.text)
    const text = sentences[row.sentence - 1]?.text ?? ''
    if ((text.match(/[_＿]{2,}(?:\\s*\\d+\\s*[_＿]{2,})?/gu)?.length ?? 0) > 1 || text.trim().split(/\\s+/u).length < MIN_WORDS || /[\\u4e00-\\u9fff]/u.test(text.replace(/[（(][^（()）]*[)）]/gu, ''))) continue
    console.log(JSON.stringify({ entry, sense, paper: row.paper_id, source: row.sense_source, title: row.title, tier: row.tier, year: row.year, group: row.group_id,
      paragraph: row.paragraph_id, hash: row.block_hash, sentence: row.sentence, start: row.start_cp, end: row.end_cp, surface: row.surface,
      text, before: (sentences[row.sentence - 2]?.text ?? '').slice(-30), after: (sentences[row.sentence]?.text ?? '').slice(0, 10) }))
    if (++n >= PER_SENSE) break
  }
}
`

function queryScript() {
  const want = currentPoor().map(({ entryId, senseId }) => [entryId, senseId])
  const code = `const WANT = ${JSON.stringify(want)}, PER_SENSE = ${PER_SENSE}, MIN_WORDS = ${MIN_WORDS}\n${SERVER}`
  // 整段脚本压成一段文字传过去，在内存里跑，服务器上只留结果文件。
  return `T=/tmp/otter-better.xz
if [ "\${PART:-1}" = 1 ]; then
nice -n 19 node --no-warnings --input-type=module -e "$(echo ${brotliCompressSync(Buffer.from(code)).toString('base64')} | base64 -d | node -e 'process.stdin.toArray().then(b=>process.stdout.write(require("zlib").brotliDecompressSync(Buffer.concat(b))))')" | xz -9 > $T
fi
echo; stat -c %s $T
tail -c +$(( (\${PART:-1} - 1) * 9000 + 1 )) $T | head -c 9000 | base64 -w0`
}

// 断在缩写上、后面还有字的（…so successful that the U.S. | Fish and Wildlife Service）是半句。
const CUT_AT_ABBREVIATION = /(?<!\p{L})(?:U\.S|U\.K|D\.C|Sept|Oct|Nov|Dec|Jan|Feb|Aug|Fig|No|vs|Inc|Ltd|Gov|Sen|Gen|Capt)\.\s*$/u

/** 一条候选 → 词条里的例句；不合规则的返回 null。target 照旧是卷面那一句里的位置，读词条时由 exampleMark.mjs 换算。 */
export function exampleOf(row, wordEntry) {
  const { paper, title, tier, group, paragraph, hash, sentence, start, end, surface } = row
  const uncut = [...row.text].slice(leadingBlankLength(row.text, group)).join('')
  const text = uncut.trim()
  const lead = [...row.text].length - [...uncut.trimStart()].length
  if ([...row.text].slice(start, end).join('') !== surface) throw new Error(`${row.sense} ${paper} 位置对不上：${text}`)
  if (row.after?.trim() && CUT_AT_ABBREVIATION.test(row.text)) return null
  if (isErrorCorrectionGroup(group) || isCutAtTitle(row.text, row.before, row.after) || isInsideName(row.text, start, end)
    || isBlankPrompt(row.text, start, end)) return null
  const id = createHash('sha256').update(JSON.stringify([paper, group, paragraph, hash, sentence, start, end])).digest('hex').slice(0, 16)
  const example = { exampleId: `${row.entry}#e-${id}`, text, source: { paperId: paper, paperTitle: title, groupId: group,
    locator: { paragraphId: paragraph, sentence } }, tier, target: { start, end } }
  if (locateTarget(text, example.target, wordEntry)?.[2] !== lead) return null
  // 短的半截（He meant out west, where）不够字数，不算半截句；新找来的一律要有句末标点。
  return isReadableSentence(example, kind) && /[.?!…][”’"')）\]]*$/u.test(text) ? example : null
}
// 同是真题或模拟，没有空的先用。
const order = ({ tier, text }) => (tier === 'gaokao' ? 0 : 2) + (/[_＿]{2,}/u.test(text) ? 1 : 0)

function apply(file, { table, skip, write }) {
  const skips = skip ? readFileSync(skip, 'utf8').trim().split('\n').map(line => line.split('\t')) : []
  const rows = Map.groupBy(readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)), row => row.sense)
  const changed = []
  const left = []
  for (const sense of currentPoor()) {
    const entry = readEntry(fileOf.get(sense.entryId))
    const target = entry.senses.find(({ senseId }) => senseId === sense.senseId)
    const example = (rows.get(sense.senseId) ?? [])
      .toSorted((a, b) => order(a) - order(b)).map(row => exampleOf(row, entry)).find(item => item
        && !skips.some(([senseId, start]) => senseId === sense.senseId && item.text.startsWith(start)) && !target.examples.some(({ text }) => text === item.text))
    if (!example) { left.push(sense); continue }
    changed.push({ ...sense, gloss: target.glossZh, after: example })
    if (!write) continue
    target.examples.unshift(example)
    entry.version += 1
    entry.updatedAt = new Date().toISOString().slice(0, 10)
    writeFileSync(path.join(entriesDir, fileOf.get(sense.entryId)), `${JSON.stringify(entry, null, 2)}\n`)
  }
  const cell = text => text.replace(/\s+/gu, ' ').replaceAll('|', '\\|')
  const name = { blanks: '多空句', half: '半截句' }
  const label = ({ source }) => exampleSourceLabel(source.paperId, source.paperTitle, source.groupId)
  if (table) writeFileSync(table, `# 换了例句的义项（${changed.length} 个）\n\n「原来」是正文里只有哪种句子；「换前」是页面现在的第一句，可能是选项短语。\n\n| 义项 | 释义 | 原来 | 换前 | 换后 | 出处 |\n|-|-|-|-|-|-|\n${changed
    .map(item => `| ${item.senseId} | ${cell(item.gloss)} | ${name[item.kind]} | ${cell(item.text)} | ${cell(item.after.text)} | ${label(item.after)} |`).join('\n')}
\n# 没找到更好的，照旧（${left.length} 个）\n\n| 义项 | 原来 | 现在这句 |\n|-|-|-|\n${left.map(item => `| ${item.senseId} | ${name[item.kind]} | ${cell(item.text)} |`).join('\n')}\n`)
  report('换了', changed)
  report('照旧', left)
}

function report(label, list) {
  console.log(`${label} ${list.length} 个：多空句 ${list.filter(item => item.kind === 'blanks').length}，半截句 ${list.filter(item => item.kind === 'half').length}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, file, ...rest] = process.argv.slice(2)
  const valueOf = flag => (rest.includes(flag) ? rest[rest.indexOf(flag) + 1] : null)
  if (command === 'query') console.log(queryScript())
  else if (command === 'count') report('只能出多空句或半截句的义项', currentPoor())
  else if (command === 'apply' && file && existsSync(file)) {
    apply(file, { write: rest.includes('--write'), table: valueOf('--table'), skip: valueOf('--skip') })
  } else throw new Error('用法：better-examples.mjs query | apply <ndjson> [--table <表.md>] [--skip <跳过.tsv>] [--write] | count')
}
