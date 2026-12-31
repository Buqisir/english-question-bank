#!/usr/bin/env node
// 游离词原文义侧表的每日增量（BUB-518，规划线程 12-16 定）：判义 daily 当天读过的卷顺带出游离词，代理按原句写意思，
// 独立代理盲审，过了才写进 otter-data/stray-glosses.json（git），每周合成一笔推。
//
//   node daily.mjs pack <daily.json | run 工作目录…> [--max 300] [--work 目录]  从判义 daily 的 queue.json（strays 字段）出包
//   node daily.mjs pack --export <导出.json> --papers id,id [--max 300]     没有 strays 字段时用只读导出顶（样本、演练）
//   node daily.mjs pack --export <导出.json> --only <词单> [--max 100]       优先批：只出词单里的词（真题卷多的在前）
//   node daily.mjs review <work>                                           抽 10%（至少 20 词）出盲审包
//   node daily.mjs review-settle <work>                                    算盲审结果：错 >5% 整批不进，增量停用
//   node daily.mjs apply <work> [--dry-run]                                写进侧表（只收盲审过了的批）
//   node daily.mjs drop-batch <batchId> --reason "…"                       撤销一批（status withdrawn）
//   node daily.mjs merge <侧表.json…>                                       周推：把攒下的侧表并进当前这份，已经查得到的词不收
//   node daily.mjs week [--since YYYY-MM-DD]                               周报：批次、新增词数、盲审、随机 10 条释义
//   node daily.mjs enable --reason "…"                                     规划线程看过后重新启用
//
// 账本在判义样本库目录（OTTER_SENSE_LIBRARY）：stray-gloss-ledger.ndjson 记每个词出过包、进了表、被拒、被撤；
// 同一个词被撤两次进 stray-gloss-manual.ndjson，不再自动出包；stray-gloss-state.json 记停用。
// 不读生产接口：取词只读 daily 已经写下的 queue.json。
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openOtterDictionary } from '../../../server/paper-dictionary/otter.mjs'
import { spellingKey } from '../word-breakdown/entry-lint.mjs'
import { STRAY_FILE, collectWords, createCandidateFilter, exportSentences, rootDir, tallySummary } from './candidates.mjs'

export const DAILY_MAX_WORDS = 300
export const REVIEW_SHARE = 0.1
export const REVIEW_MIN = 20
export const REVIEW_MAX_ERROR = 0.05
export const POS = new Set(['n.', 'v.', 'adj.', 'adv.', 'prep.', 'conj.', 'pron.', 'num.', 'abbr.', 'int.'])
const REPACK_DAYS = 7

const LIBRARY = process.env.OTTER_SENSE_LIBRARY || '/mnt/project-files/otter-dictionary/sense-library'
const ledgerFile = () => path.join(LIBRARY, 'stray-gloss-ledger.ndjson')
const manualFile = () => path.join(LIBRARY, 'stray-gloss-manual.ndjson')
const stateFile = () => path.join(LIBRARY, 'stray-gloss-state.json')
const strayPath = () => path.join(rootDir, STRAY_FILE)

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const readLines = file => existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
const writeLines = (file, rows) => writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + (rows.length ? '\n' : ''))
const appendLines = (file, rows) => { if (rows.length) appendFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n') }
const today = () => new Date().toISOString().slice(0, 10)
const say = message => console.error(message)

// ---- 账本 ----

// 不再出包的词：进了表的、人工清单里的、7 天内出过包还没结果的。被拒（盲审没过）、被撤一次的 7 天后可以再出。
export function excludedWords(ledger, manual, now = Date.now()) {
  const latest = new Map()
  const withdrawn = new Map()
  for (const row of ledger) {
    latest.set(row.word, row)
    if (row.status === 'withdrawn') withdrawn.set(row.word, (withdrawn.get(row.word) ?? 0) + 1)
  }
  const out = new Set(manual.map(row => row.word))
  for (const [word, row] of latest) {
    const fresh = now - Date.parse(row.at) < REPACK_DAYS * 864e5
    if (row.status === 'accepted' || (withdrawn.get(word) ?? 0) >= 2 || fresh) out.add(word)
  }
  return out
}

export function withdrawnTwice(ledger, words) {
  const count = new Map()
  for (const row of ledger) if (row.status === 'withdrawn') count.set(row.word, (count.get(row.word) ?? 0) + 1)
  return words.filter(word => (count.get(word) ?? 0) >= 2)
}

function state() { return existsSync(stateFile()) ? readJson(stateFile()) : { disabled: false } }

// ---- 取词 ----

// 判义 daily 的工作目录：每份卷一个 queue.json（sense-queue/:paperId 的响应）。strays / sentences 的格式见
// docs/cuts/otter-index/contract.md §7.1：strays 只有 passage / option 处，sentences 按 (blockKey, sentence) 去重给原句。
// 题组号从同一 blockKey 的待判项（items）里取。
export function* queueSentences(queue) {
  const paperId = queue.paper?.paperId
  const real = queue.paper?.tier === 'gaokao'
  const text = new Map((queue.sentences ?? []).map(row => [`${row.blockKey}#${row.sentence}`, row.sentenceText]))
  const groupOf = new Map((queue.items ?? []).map(item => [item.blockKey, item.groupId]))
  // 选项、没有待判项的块：blockKey 是 JSON 数组，第一段就是题组号。
  const groupFromKey = blockKey => { try { const parts = JSON.parse(blockKey); return typeof parts?.[0] === 'string' ? parts[0] : null } catch { return null } }
  const seen = new Set()
  for (const stray of queue.strays ?? []) {
    const key = `${stray.blockKey}#${stray.sentence}`
    const sentence = text.get(key)
    if (!sentence || seen.has(key)) continue
    seen.add(key)
    yield { paperId, groupId: groupOf.get(stray.blockKey) ?? groupFromKey(stray.blockKey), real, sentence }
  }
}

async function pack(dirs, { exportFile = null, papers = null, max = DAILY_MAX_WORDS, work = null, only = null } = {}) {
  if (state().disabled) throw new Error(`侧表增量已停用：${state().reason ?? ''}（规划线程看过后 enable）`)
  if (!Number.isInteger(max) || max < 1 || max > DAILY_MAX_WORDS) throw new Error(`--max 要是 1 到 ${DAILY_MAX_WORDS} 的整数`)
  let sentences
  if (exportFile) {
    if (!papers?.size && !only) throw new Error('--export 要配 --papers（或 --only 指定词）')
    sentences = [...exportSentences(readJson(exportFile), { papers })]
  } else {
    // 也可以直接给 sense-judge daily 的输出（daily.json）：取其中每份卷 run 的工作目录。
    const workDirs = dirs.flatMap(arg => arg.endsWith('.json') ? (readJson(arg).results ?? []).map(row => row.work).filter(Boolean) : [arg])
    sentences = workDirs.flatMap(dir => {
      const file = path.join(dir, 'queue.json')
      if (!existsSync(file)) { say(`${dir} 没有 queue.json，跳过`); return [] }
      const queue = readJson(file)
      if (!queue.strays) say(`${dir} 的 queue.json 没有 strays 字段（服务端还没上线），跳过`)
      return [...queueSentences(queue)]
    })
  }
  const ledger = readLines(ledgerFile())
  const exclude = excludedWords(ledger, readLines(manualFile()))
  const { ranked, tally } = await createCandidateFilter().rank(collectWords(sentences), { exclude })
  // 同一天第二批起加 -2、-3（批次号在侧表 batches 和账本里都要唯一，不然写表会顶掉前一批的记录）。
  const baseId = `sg-${today().replaceAll('-', '')}${exportFile ? '-x' : ''}`
  const usedIds = new Set([...ledger.map(row => row.batchId), ...readJson(strayPath()).batches.map(batch => batch.batchId)])
  let batchId = baseId
  for (let n = 2; usedIds.has(batchId); n++) batchId = `${baseId}-${n}`
  const dir = work ?? mkdtempSync(path.join(tmpdir(), `${batchId}-`))
  mkdirSync(dir, { recursive: true })
  // --only：优先批（规划线程定的词单），只出单子里的词，真题卷数多的在前。
  const chosen = only ? ranked.filter(row => only.has(row.lemma) || row.forms.some(form => only.has(form)))
    .sort((a, b) => b.realPapers - a.realPapers || b.papers - a.papers || b.count - a.count) : ranked
  if (only) say(`--only ${only.size} 词，候选里找到 ${chosen.length} 个`)
  const words = chosen.slice(0, max).map((row, idx) => ({ idx, lemma: row.lemma, forms: row.forms, realPapers: row.realPapers,
    papers: row.papers, parts: row.parts, examples: row.examples }))
  writeFileSync(path.join(dir, 'packet.json'), `${JSON.stringify({ batchId, createdAt: today(),
    source: exportFile ? path.basename(exportFile) : 'sense-judge daily', papers: [...new Set(sentences.map(row => row.paperId))], words }, null, 1)}\n`)
  writeFileSync(path.join(dir, 'packet.md'), packetText(batchId, words))
  appendLines(ledgerFile(), words.map(row => ({ at: new Date().toISOString(), word: row.lemma, batchId, status: 'packed' })))
  const summary = { batchId, work: dir, sentences: sentences.length, candidates: ranked.length, packed: words.length, ...tallySummary(tally) }
  console.log(JSON.stringify(summary, null, 2))
  say(`代理按 ${path.join(dir, 'packet.md')} 作答，写 ${path.join(dir, 'answers.ndjson')}，再跑 daily.mjs review ${dir}`)
  return summary
}

export function packetText(batchId, words) {
  return [`# 游离词原文义 ${batchId}`, '',
    '每个词按下面的原句写它在句中的意思，一词一行写进 answers.ndjson：',
    '`{"idx":0,"transparent":true,"senses":[{"pos":"n.","zh":"…","examples":[0,1]}]}`',
    '- transparent：看部件就能猜出整词意思为 true（superteam），猜不出为 false（uphold、backwater）。',
    '- senses：按原句的意思写，不抄词典；几句意思不同就分几个义项，examples 填用到这个义的原句序号（从 0 起）。',
    `- pos 只用 ${[...POS].join(' ')}。中文释义简短，用「；」分隔近义说法。`,
    '- 释义按词典的写法，每一个说法都要能单独读通：读的人不看原句也懂（写「有助于职业晋升的」，不写「往上爬的一步的」），不硬译。',
    '- 专名、拼写错误、外文词、不成词的，写 `{"idx":0,"skip":"proper|typo|foreign|other"}`，不编意思。', '',
    ...words.flatMap(word => [`## ${word.idx}. ${word.lemma}（${word.forms.join(' / ')}）`,
      ...word.parts ? [`部件：${word.parts.join(' + ')}`] : [],
      ...word.examples.map((example, i) => `${i}. ${example.sentence}`), '']),
  ].join('\n')
}

// ---- 校验 ----

export function checkAnswers(packet, answers) {
  const byIdx = new Map(packet.words.map(word => [word.idx, word]))
  const problems = []
  const seen = new Set()
  for (const answer of answers) {
    const word = byIdx.get(answer.idx)
    if (!word) { problems.push(`idx ${answer.idx} 不在包里`); continue }
    if (seen.has(answer.idx)) problems.push(`${word.lemma} 答了两次`)
    seen.add(answer.idx)
    if (answer.skip) continue
    if (typeof answer.transparent !== 'boolean') problems.push(`${word.lemma} 没写 transparent`)
    if (!answer.senses?.length) { problems.push(`${word.lemma} 没有义项`); continue }
    for (const sense of answer.senses) {
      if (!POS.has(sense.pos)) problems.push(`${word.lemma} 词性 ${sense.pos} 不在表里`)
      if (!String(sense.zh ?? '').trim()) problems.push(`${word.lemma} 释义是空的`)
      if (!sense.examples?.length) problems.push(`${word.lemma} 「${sense.zh}」没有原句`)
      for (const i of sense.examples ?? []) {
        const example = word.examples[i]
        if (!example) { problems.push(`${word.lemma} 原句序号 ${i} 不存在`); continue }
        const hit = word.forms.some(form => new RegExp(`(?<![A-Za-z])${form.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/[-‐‑]/gu, '[-‐‑]')}(?![A-Za-z])`, 'iu').test(example.sentence))
        if (!hit) problems.push(`${word.lemma} 原句 ${i} 里找不到这个词`)
      }
    }
  }
  return { problems, missing: packet.words.filter(word => !seen.has(word.idx)).map(word => word.lemma) }
}

// ---- 盲审 ----

export function reviewSample(answered, { seed = today() } = {}) {
  const count = Math.min(answered.length, Math.max(REVIEW_MIN, Math.ceil(answered.length * REVIEW_SHARE)))
  const hash = value => createHash('sha256').update(`${seed}\n${value}`).digest('hex')
  return [...answered].sort((a, b) => hash(a.idx).localeCompare(hash(b.idx))).slice(0, count)
}

function review(dir) {
  const packet = readJson(path.join(dir, 'packet.json'))
  const answers = readLines(path.join(dir, 'answers.ndjson'))
  const { problems, missing } = checkAnswers(packet, answers)
  if (problems.length) throw new Error(`答案有问题，先改：\n${problems.join('\n')}`)
  if (missing.length) say(`${missing.length} 个词没答，留在账本里 7 天后再出：${missing.slice(0, 20).join(', ')}`)
  const words = new Map(packet.words.map(word => [word.idx, word]))
  const sample = reviewSample(answers.filter(answer => !answer.skip), { seed: packet.batchId })
  writeLines(path.join(dir, 'review-packet.ndjson'), sample.map(answer => ({ idx: answer.idx, lemma: words.get(answer.idx).lemma,
    sentences: words.get(answer.idx).examples.map(example => example.sentence),
    senses: answer.senses.map(sense => ({ pos: sense.pos, zh: sense.zh, examples: sense.examples })) })))
  say(`抽 ${sample.length} 词，交新起的独立代理（不给作者的理由）逐词判：释义在原句里对不对、词性对不对。`
    + `\n写 ${path.join(dir, 'review.ndjson')}：{"idx":0,"ok":true} 或 {"idx":0,"ok":false,"note":"…"}，再跑 review-settle ${dir}`)
}

export function settle(sample, verdicts) {
  const byIdx = new Map(verdicts.map(row => [row.idx, row]))
  const unanswered = sample.filter(row => !byIdx.has(row.idx)).map(row => row.lemma)
  const wrong = sample.filter(row => byIdx.get(row.idx)?.ok === false)
  const errorRate = sample.length ? wrong.length / sample.length : 0
  return { reviewed: sample.length, wrong: wrong.map(row => ({ lemma: row.lemma, note: byIdx.get(row.idx).note ?? '' })),
    unanswered, errorRate: Math.round(errorRate * 1000) / 1000, passed: !unanswered.length && errorRate <= REVIEW_MAX_ERROR }
}

function reviewSettle(dir) {
  const packet = readJson(path.join(dir, 'packet.json'))
  const result = { batchId: packet.batchId, at: new Date().toISOString(),
    ...settle(readLines(path.join(dir, 'review-packet.ndjson')), readLines(path.join(dir, 'review.ndjson'))) }
  if (result.unanswered.length) throw new Error(`盲审还有 ${result.unanswered.length} 词没答`)
  writeFileSync(path.join(dir, 'review-result.json'), `${JSON.stringify(result, null, 2)}\n`)
  appendLines(path.join(LIBRARY, 'stray-gloss-reviews.ndjson'), [result])
  if (!result.passed) {
    const answered = readLines(path.join(dir, 'answers.ndjson')).filter(answer => !answer.skip)
    const words = new Map(packet.words.map(word => [word.idx, word.lemma]))
    appendLines(ledgerFile(), answered.map(answer => ({ at: result.at, word: words.get(answer.idx), batchId: packet.batchId, status: 'rejected' })))
    writeFileSync(stateFile(), `${JSON.stringify({ disabled: true, at: result.at, batchId: packet.batchId,
      reason: `盲审错 ${result.wrong.length}/${result.reviewed}（${(result.errorRate * 100).toFixed(1)}%），超过 5%` }, null, 2)}\n`)
    say(`盲审没过：错 ${result.wrong.length}/${result.reviewed}，整批不进，侧表增量停用，报规划线程`)
  } else say(`盲审过了：错 ${result.wrong.length}/${result.reviewed}，可以 apply ${dir}`)
  console.log(JSON.stringify(result, null, 2))
}

// ---- 写表 ----

export function stamp(doc) {
  const hash = createHash('sha256').update(JSON.stringify(doc.words)).digest('hex').slice(0, 12)
  return { ...doc, version: `stray-1-${hash}` }
}

// -ise/-ize 两种拼写都进 forms（规划 12-16）：internalise ↔ internalize、normalisation ↔ normalization。
const SPELLING = [[/is(e|es|ed|ing|ation|ations|er|ers)$/u, 'iz$1'], [/iz(e|es|ed|ing|ation|ations|er|ers)$/u, 'is$1']]
export function withSpellingVariants(forms) {
  const out = new Set(forms)
  for (const form of forms) for (const [pattern, swap] of SPELLING) if (form.length > 6 && pattern.test(form)) out.add(form.replace(pattern, swap))
  return [...out]
}

export function mergeBatch(doc, packet, answers, { model, review }) {
  const words = { ...doc.words }
  const added = []
  const byIdx = new Map(packet.words.map(word => [word.idx, word]))
  for (const answer of answers) {
    if (answer.skip) continue
    const word = byIdx.get(answer.idx)
    if (Object.hasOwn(words, word.lemma) && words[word.lemma].status !== 'withdrawn') continue
    words[word.lemma] = { forms: withSpellingVariants(word.forms), transparent: answer.transparent,
      senses: answer.senses.map(sense => ({ pos: sense.pos, zh: sense.zh.trim(),
        anchors: sense.examples.map(i => ({ paperId: word.examples[i].paperId, groupId: word.examples[i].groupId, sentence: word.examples[i].sentence })) })),
      batchId: packet.batchId, status: 'active' }
    added.push(word.lemma)
  }
  const batches = [...doc.batches.filter(batch => batch.batchId !== packet.batchId),
    { batchId: packet.batchId, model, createdAt: packet.createdAt, source: packet.source,
      review: `盲审 ${review.reviewed} 词错 ${review.wrong.length}` }]
  return { doc: stamp({ ...doc, batches, words: Object.fromEntries(Object.entries(words).sort(([a], [b]) => a.localeCompare(b))) }), added }
}

function apply(dir, { dryRun = false, model = 'claude-opus-5-5' } = {}) {
  const packet = readJson(path.join(dir, 'packet.json'))
  const resultFile = path.join(dir, 'review-result.json')
  if (!existsSync(resultFile)) throw new Error('还没盲审：先 review、review-settle')
  const review = readJson(resultFile)
  if (!review.passed) throw new Error('这批盲审没过，不能进表')
  const answers = readLines(path.join(dir, 'answers.ndjson'))
  const { problems } = checkAnswers(packet, answers)
  if (problems.length) throw new Error(problems.join('\n'))
  const { doc, added } = mergeBatch(readJson(strayPath()), packet, answers, { model, review })
  if (!dryRun) {
    writeFileSync(strayPath(), `${JSON.stringify(doc, null, 1)}\n`)
    appendLines(ledgerFile(), added.map(word => ({ at: new Date().toISOString(), word, batchId: packet.batchId, status: 'accepted' })))
  }
  console.log(JSON.stringify({ batchId: packet.batchId, added: added.length, version: doc.version, dryRun }, null, 2))
}

// 攒下的侧表并进当前这份（周推）。攒的这段时间里升了词条、有了超纲释义的词不再收：covered(词) 由调用方按查词的真实规则答。
export function mergeTables(doc, tables, covered) {
  const words = { ...doc.words }
  const batches = [...doc.batches]
  const added = []
  const dropped = []
  for (const table of tables) {
    for (const [lemma, row] of Object.entries(table.words)) {
      if (row.status !== 'active' || (Object.hasOwn(words, lemma) && words[lemma].status !== 'withdrawn')) continue
      if (covered(lemma)) { dropped.push(lemma); continue }
      // 词没有词条、但某个变形自己有词条（oversimplify 和 oversimplified）：那个变形走词条，不留在这里。
      words[lemma] = { ...row, forms: (row.forms ?? []).filter(form => form === lemma || !covered(form)) }
      added.push(lemma)
    }
    const used = new Set(Object.values(words).map(row => row.batchId))
    for (const batch of table.batches) if (used.has(batch.batchId) && !batches.some(item => item.batchId === batch.batchId)) batches.push(batch)
  }
  return { doc: stamp({ ...doc, batches, words: Object.fromEntries(Object.entries(words).sort(([a], [b]) => a.localeCompare(b))) }), added, dropped }
}

// 已有词条的另一种写法也算查得到（规划 12-24）：英美拼写（popularise → popularize）、单复数（toiletry → toiletries）。
export function coveredByEntries(headwords, found) {
  const keys = new Set(headwords.map(spellingKey))
  const numbers = word => [`${word}s`, `${word}es`, word.replace(/y$/u, 'ies'), word.replace(/ies$/u, 'y'), word.replace(/es$/u, ''), word.replace(/s$/u, '')]
  return word => found(word) || [word, ...numbers(word)].some(form => keys.has(spellingKey(form)))
}

function merge(files) {
  if (!files.length) throw new Error('要写攒下的侧表文件')
  const otter = openOtterDictionary(rootDir)
  const extra = readJson(path.join(rootDir, 'server/paper-dictionary/otter-data/extra-entries.json')).entries
  const entriesDir = path.join(rootDir, 'server/paper-dictionary/otter-data/entries')
  const headwords = readdirSync(entriesDir).filter(name => /^w-.*\.json$/u.test(name))
    .map(name => readJson(path.join(entriesDir, name))).filter(entry => entry.kind === 'word').map(entry => entry.headword)
  const { doc, added, dropped } = mergeTables(readJson(strayPath()), files.map(readJson),
    coveredByEntries(headwords, word => Boolean(otter.search(word, null)) || Object.hasOwn(extra, `x:${word}`)))
  writeFileSync(strayPath(), `${JSON.stringify(doc, null, 1)}\n`)
  console.log(JSON.stringify({ added: added.length, dropped: new Set(dropped).size, total: Object.keys(doc.words).length, version: doc.version }, null, 2))
}

export function withdrawBatch(doc, batchId, reason) {
  const words = {}
  const dropped = []
  for (const [lemma, row] of Object.entries(doc.words)) {
    if (row.batchId === batchId && row.status !== 'withdrawn') {
      words[lemma] = { ...row, status: 'withdrawn', withdrawnReason: reason }
      dropped.push(lemma)
    } else words[lemma] = row
  }
  return { doc: stamp({ ...doc, words }), dropped }
}

function dropBatch(batchId, reason) {
  if (!reason) throw new Error('--reason 要写撤销原因')
  const { doc, dropped } = withdrawBatch(readJson(strayPath()), batchId, reason)
  if (!dropped.length) throw new Error(`${batchId} 没有可撤的词`)
  writeFileSync(strayPath(), `${JSON.stringify(doc, null, 1)}\n`)
  const at = new Date().toISOString()
  appendLines(ledgerFile(), dropped.map(word => ({ at, word, batchId, status: 'withdrawn', reason })))
  const twice = withdrawnTwice(readLines(ledgerFile()), dropped)
  appendLines(manualFile(), twice.map(word => ({ at, word, reason: '被撤两次，人工看过再说' })))
  console.log(JSON.stringify({ batchId, withdrawn: dropped.length, manual: twice }, null, 2))
}

function week(since) {
  const from = since ?? new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10)
  const doc = readJson(strayPath())
  const batches = doc.batches.filter(batch => batch.createdAt >= from)
  const ids = new Set(batches.map(batch => batch.batchId))
  const rows = Object.entries(doc.words).filter(([, row]) => ids.has(row.batchId) && row.status === 'active')
  const reviews = readLines(path.join(LIBRARY, 'stray-gloss-reviews.ndjson')).filter(row => row.at.slice(0, 10) >= from)
  const sample = reviewSample(rows.map(([lemma, row], idx) => ({ idx, lemma, row })), { seed: `week-${from}` }).slice(0, 10)
  console.log(JSON.stringify({ since: from, batches: batches.map(batch => batch.batchId), added: rows.length,
    reviews: reviews.map(row => ({ batchId: row.batchId, reviewed: row.reviewed, wrong: row.wrong.length, passed: row.passed })),
    disabled: state().disabled ? state() : false,
    sample: sample.map(({ lemma, row }) => ({ lemma, senses: row.senses.map(sense => `${sense.pos} ${sense.zh}`), sentence: row.senses[0].anchors[0].sentence })) }, null, 2))
}

// ---- CLI ----

if (import.meta.url === `file://${process.argv[1]}`) {
  const [command, ...rest] = process.argv.slice(2)
  const option = name => { const at = rest.indexOf(name); return at >= 0 ? rest[at + 1] : null }
  const positional = rest.filter((arg, i) => !arg.startsWith('--') && !rest[i - 1]?.startsWith('--'))
  if (command === 'pack') {
    await pack(positional, { exportFile: option('--export'), papers: option('--papers') ? new Set(option('--papers').split(',')) : null,
      max: Number(option('--max') ?? DAILY_MAX_WORDS), work: option('--work'),
      only: option('--only') ? new Set(readFileSync(option('--only'), 'utf8').split(/[\s,]+/u).filter(Boolean)) : null })
  } else if (command === 'review') review(positional[0])
  else if (command === 'review-settle') reviewSettle(positional[0])
  else if (command === 'apply') apply(positional[0], { dryRun: rest.includes('--dry-run') })
  else if (command === 'drop-batch') dropBatch(positional[0], option('--reason'))
  else if (command === 'merge') merge(positional)
  else if (command === 'week') week(option('--since'))
  else if (command === 'enable') {
    if (!option('--reason')) throw new Error('--reason 要写谁看过、为什么重新启用')
    writeFileSync(stateFile(), `${JSON.stringify({ disabled: false, at: new Date().toISOString(), reason: option('--reason') }, null, 2)}\n`)
  } else {
    console.error('用法见文件头注释')
    process.exit(2)
  }
}
