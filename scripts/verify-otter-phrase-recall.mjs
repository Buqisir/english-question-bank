#!/usr/bin/env node
// 短语召回的金标（BUB-509）：otter-data/occurrences 里人工或 Agent 判过义的每一处短语，用当前词条和匹配器在原句上重跑，
// 看词条拿没拿到这一处。漏挂数只许降：改匹配器、词条形态后变多就报错，并列出是哪些词条；变少了把 MAX 改小。
// 漏掉的分两种：nomatch 没匹配上；beaten 匹配上了，但和别的短语重叠时没被选中。被更长的短语整个包住的（fall in love 让给
// fall in love with，made a lot of sense 里的 a lot of）本来就该让，只报数，不算漏。
// 金标是老匹配器找到过的位置，所以管不到 pattern.inflects、pattern.modifiers 新找到的那些；那两类由 verify-otter-index 的例句守。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { hashPhraseBlock } from '../shared/paper-dictionary/phraseOccurrence.mjs'
import { createIndexMatcher, readMatchEntries } from '../server/paper-dictionary/otterIndexer.mjs'
import { phraseWinners } from '../server/paper-dictionary/otterMatch.mjs'

// BUB-600：nomatch 13 → 10，beaten 50 → 53，合计没变。多出来的是「动词 + 宾语 + out」接替 out of（pulled a photograph out of his bag、
// cut a section out of），和 push it down 接替 down to，共 7 处；同时找回 4 处（on time、by myself、in order）。
// 逐行看完再收紧后 beaten 53 → 42；落在更长短语里的 64 → 67，多的 3 处是 each other 让给 cancel each other out。
// BUB-596 立固定复合词后 67 → 69：real estate 两处让给 real estate agent（w:estate-agent 的写法）。
// BUB-611 69 → 70：as far as 让给 as far as I was concerned。
// BUB-715 70 → 72：夹在空位里的（cancel each other out 的 each other 等 4 处）自己成行，不再算；for example 让给 take … for example 三处、
// be left behind、be short of、be used to 认出缩写否定（aren’t left behind）三处。
// BUB-735 beaten 40 → 34：as much … as possible、the good old days 这些更长的写法有了自己的词条。
const MAX_INSIDE = 72
const MAX = { nomatch: 10, beaten: 34 }
// BUB-568 前是 15：前后文条件换掉下面 8 处，另有 2 处找回来了，所以按老口径是 21。
// 前后文条件（pattern.contexts，BUB-568）有意放掉的判过的位置：句子里没有能和误配分开的线索。只许减，不许为了过检查往里加；
// 要加先看清是哪一类误配换来的，写在这里。前四条 be to（计划、命令）和 the goal is to do 分不开；后三条在句子里本来就是字面意思。
const TRADED = [
  ['w:be-to', 'The arugula (芝麻菜)was to make'], ['w:be-to', 'It is to be moved as a whole'],
  ['w:be-to', 'The clinicians are to shape'],
  ['w:its-nothing', 'Therefore, it’s nothing to worry about'],
  ['w:step-in', 'You’ll step in the celebrated stadium'], ['w:kind-of', '“I am not interested in being some weak sauce'],
  // breathe in and out 是吸气、呼气，不是「进进出出」（BUB-760）
  ['w:in-and-out', 'They also checked whether the woodpeckers'],
  // clearing 单独立了词条（林中空地），a 后面的 clearing up 按名词看，和 the first step in 同一条护栏（BUB-789）
  ['w:clear-up', 'Ultimately, Faizan correctly spelled'],
]
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dir = path.join(rootDir, 'server/paper-dictionary/otter-data/occurrences')
const entries = readMatchEntries(rootDir)
const match = createIndexMatcher(entries)
// 撤下的义项（used to「习惯于」）归到别的词条的，这一处就该认成那条。
const { moves } = JSON.parse(readFileSync(path.join(rootDir, 'server/paper-dictionary/otter-data/sense-moves.json'), 'utf8'))
const keptId = id => { const entry = entries.get(id); return entry?.redirectTo ?? id }

const gold = new Map()
for (const name of readdirSync(dir)) {
  for (const line of readFileSync(path.join(dir, name), 'utf8').split('\n')) {
    if (!line.includes('"sentenceText"')) continue
    const row = JSON.parse(line)
    const want = keptId((moves[row.senseId] ?? row.entryId).split('#')[0])
    if (entries.get(want)?.kind !== 'phrase') continue
    gold.set(JSON.stringify([row.paperId, row.groupId, row.sentenceText, row.start, row.end, want]), { ...row, want })
  }
}
const bySentence = new Map()
const rowsOf = raw => {
  if (!bySentence.has(raw)) {
    const all = match('gold', { raw, groupId: 'group:gold:reading-a', kind: 'paragraph', id: 'p', hash: hashPhraseBlock(raw) })
      .filter(row => match.phraseIds.has(row.entryId))
    bySentence.set(raw, { all, won: phraseWinners(all) })
  }
  return bySentence.get(raw)
}
const missed = { nomatch: [], beaten: [] }
const traded = new Set()
let inside = 0
for (const row of gold.values()) {
  const { all, won } = rowsOf(row.sentenceText)
  const hit = rows => rows.some(found => found.entryId === row.want
    && found.sentenceStart + found.start < row.end && row.start < found.sentenceStart + found.end)
  if (hit(won)) continue
  if (hit(all) && won.some(found => found.sentenceStart + found.start <= row.start && row.end <= found.sentenceStart + found.end
    && found.end - found.start > row.end - row.start)) { inside++; continue }
  const trade = hit(all) ? -1 : TRADED.findIndex(([id, start]) => id === row.want && row.sentenceText.startsWith(start))
  if (trade >= 0) { traded.add(trade); continue }
  missed[hit(all) ? 'beaten' : 'nomatch'].push(`${row.want}「${row.surface}」${row.sentenceText.slice(0, 80)}`)
}
assert.equal(traded.size, TRADED.length, `不再漏的从 TRADED 删掉：${TRADED.filter((_, i) => !traded.has(i)).join(' / ')}`)
assert(gold.size > 18000, `gold rows ${gold.size}`)
assert(inside <= MAX_INSIDE, `落在更长短语里的 ${inside} > ${MAX_INSIDE}：看新的长短语是不是误配（does the woman get up 挂成 do up）`)
for (const [kind, rows] of Object.entries(missed)) {
  assert(rows.length <= MAX[kind], `${kind} ${rows.length} > ${MAX[kind]}：匹配改动让判过的短语位置丢了\n${rows.join('\n')}`)
  if (rows.length < MAX[kind]) console.log(`${kind} ${rows.length} < ${MAX[kind]}：漏挂变少了，把 MAX.${kind} 改成 ${rows.length}`)
}
console.log(`ok otter phrase recall: ${gold.size} judged phrase places, nomatch ${missed.nomatch.length}, beaten ${missed.beaten.length}, inside a longer phrase ${inside}, traded for contexts ${traded.size}`)

// 第二份金标：Agent 判出义项的短语行（生产 sense_annotation 里 source = agent 的，2026-12-22 导出）。Agent 是两遍作答才定的，比存量
// 可靠，所以不设上限，而是逐行对账：匹配器拿不到的每一行都要在 agent-phrases-dropped.json 里写明为什么（why），或者让给了哪个
// 短语（by）。多丢一行就报错并列出来；重新拿到了、换了接替的短语，也报错，要把清单改对。
// 仓库是公开的，只放原句本来就在仓库里的那部分；全部的在项目共享目录（OTTER_AGENT_GOLD 可改），改匹配器、改短语词条时必须有它，
// 没有时会打一行 WARN。清单里只记原句的哈希。
const goldDir = path.join(rootDir, 'scripts/paper-dictionary/otter-gold')
const fullGold = process.env.OTTER_AGENT_GOLD ?? '/mnt/project-files/otter-dictionary/gold/agent-phrases.ndjson'
const full = existsSync(fullGold)
const readGold = file => readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
const agentRows = readGold(path.join(goldDir, 'agent-phrases.ndjson'))
assert(agentRows.length > 1000, `agent rows ${agentRows.length}`)
if (full) agentRows.push(...readGold(fullGold))
else console.log(`WARN 没有 ${fullGold}，Agent 判过的短语行只查了仓库里的 ${agentRows.length} 行；改匹配器或短语词条时要用全部金标再跑一遍`)
const keyOf = (entryId, start, sentence) => `${entryId} ${start} ${createHash('sha256').update(sentence).digest('hex').slice(0, 16)}`
const dropped = new Map(JSON.parse(readFileSync(path.join(goldDir, 'agent-phrases-dropped.json'), 'utf8')).map(row => [row.at, row]))
const lost = new Set(), checked = new Set(), problems = []
for (const [entryId, sense, start, end, sentence] of agentRows) {
  const at = keyOf(entryId, start, sentence)
  if (checked.has(at)) continue
  checked.add(at)
  const over = rowsOf(sentence).won.filter(row => row.sentenceStart + row.start < end && start < row.sentenceStart + row.end)
  if (over.some(row => row.entryId === keptId((moves[`${entryId}#${sense}`] ?? entryId).split('#')[0]))) continue
  lost.add(at)
  const by = over.map(row => row.entryId).join(' ')
  const known = dropped.get(at)
  if (known && (known.by ?? '') === by && (by || known.why)) continue
  problems.push({ at, text: `${entryId}#${sense}「${[...sentence].slice(start, end).join('')}」${by ? `现在是 ${by}` : '现在没有短语'}${known ? `（清单写的是 ${known.by || '没有短语'}）` : ''}：${sentence.slice(0, 160)}` })
}
assert.equal(problems.length, 0, `Agent 判过的短语行丢了 ${problems.length} 行。真短语要放回来；误配写进 agent-phrases-dropped.json：\n${problems.map(({ at, text }) => `${at} | ${text}`).join('\n')}`)
const back = [...dropped.keys()].filter(at => checked.has(at) && !lost.has(at))
assert.equal(back.length, 0, `这些行又拿到了，从 agent-phrases-dropped.json 删掉：\n${back.join('\n')}`)
if (full) assert.deepEqual([...dropped.keys()].filter(at => !checked.has(at)), [], 'agent-phrases-dropped.json 里有金标没有的行')
const count = by => [...lost].filter(at => Boolean(dropped.get(at).by) === by).length
console.log(`ok agent phrase rows: ${checked.size}, dropped as misfits ${count(false)}, given to another phrase ${count(true)}`)
