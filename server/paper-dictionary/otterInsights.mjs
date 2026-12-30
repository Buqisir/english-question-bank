// 獭獭词典第二档：篇章词汇难度、真题高频搭配、完形常同组选项、听录音里怎么读。
// 方案 https://claude.ai/artifact/DTp31GLMv9yP9pRnr3cy79 。全部是确定性统计，只读第 1 期出现索引
// （index.db 只读句柄，表见 docs/cuts/otter-index/contract.md），不写库、不调模型。
// 可见范围沿用索引口径：软发布卷只给 viewer.staff；答案派生数据（选项对错、答案行）一律不用。

import { createHash } from 'node:crypto'
import { STRAY_CLASSIFIER_VERSION, createStrayClassifier, knownWordForms, offSyllabusTier } from '../../shared/paper-dictionary/strayWord.mjs'
import { indexSentences, sentencesByRule } from '../../shared/paper-selection/indexSentences.mjs'
import { exampleSourceLabel } from './otter.mjs'
import { runStepsSync } from './steps.mjs'

export const INSIGHTS_VERSION = 'otter-insights-2'

const cpSlice = (text, from, to) => [...text].slice(from, to).join('')
// 复制出一份不引用原串的字符串（长期留在内存里的结果用）。
const flat = value => (typeof value === 'string' ? Buffer.from(value, 'utf8').toString('utf8') : value)

const WORD = /[A-Za-z]+(?:['’][A-Za-z]+)*/gu
const PASSAGE_TYPES = ['reading', 'cloze', 'grammarFill', 'sevenChoices']
const visibleSql = viewer => viewer?.staff ? '1 = 1' : "p.visibility = 'public'"

// ---------- 篇章词汇难度 ----------

// 分界线 = 真题同题型篇章「词族算认识」覆盖率的四分位（上四分位以上为易，下四分位以下为难）。
// vocab-band-2（2026-12-10）：已知词口径换成判义线程 stray-2（义务教育词表算认识、教材词表不算、构词法共用
// strayWord.mjs），用仓库里 34 份真题（阅读 129 篇、完形 33 篇、七选五 34 篇）重算。生产全库补录后再重算换版本。
// 语法填空篇数不够（2 篇），暂不分档，只给数字。
// vocab-band-3（规划线程定）：上下四分位差小于 MIN_BAND_SPREAD 的题型不分档（七选五 1.2、完形 2.2 个百分点，
// 一篇里只差两三个词，是噪声）；这些题型 chip 不显示，筛「词汇难度」时和没数据的题组一样被筛掉。现在只有阅读分档。
export const MIN_BAND_SPREAD = 0.03
// vocab-band-4（2026-12-10 12:5x PT，Owner 同意的一次生产只读统计）：已知词口径 stray-3（加 rootOfListed），
// 生产索引全部 34 份真题（阅读 130、七选五 34、完形 34 篇）。生产真题和仓库样卷是同一批，补进新真题后再重算。
export const DIFFICULTY_BANDS = Object.freeze({
  version: 'vocab-band-4',
  basis: '真题四分位，2026-12-10 生产索引 34 份真题，已知词口径 stray-3',
  byGroupType: Object.freeze({
    reading: Object.freeze({ easy: 0.984, hard: 0.953, median: 0.973 }),
    cloze: Object.freeze({ easy: 0.99, hard: 0.967, median: 0.987 }),
    sevenChoices: Object.freeze({ easy: 0.992, hard: 0.979, median: 0.986 }),
  }),
})

/**
 * 冻结的难度（otter-data/frozen-bands.json，BUB-596，临时做法）：补词条会让少数篇跳档，换不换口径由 Owner 定之前，
 * 冻结时已有的阅读篇照旧显示当时的覆盖率和档位。按正文指纹认，指纹只看英文字母：返修常改空格、引号、括号，不该因此换档。
 * 重发改了英文字词、把图里的表格补成文字的，指纹对不上，再按题组编号认：旧正文基本还在就沿用（frozenGroupMatch）；换了文章的、新导入的按现在的词条算。
 * 英文字母和旧篇完全相同的新篇也沿用旧结果。词表、严格覆盖率不冻结，只有 coverage 和 band 冻结。
 * 要切换时删掉那个文件。分界线换了版本，冻结的结果自动作废。
 */
export const bandFingerprint = texts => createHash('sha256').update(texts.join('').replace(/[^A-Za-z]/gu, '')).digest('hex').slice(0, 16)

// 重发改过字、指纹对不上时，按题组编号沿用（BUB-732）。存的是冻结那时的正文：词数，和每句的短指纹（只认英文字母，不分大小写）。
const SENTENCE_KEY = 5
const wordCount = texts => texts.join('\n').match(/[A-Za-z]+/gu)?.length ?? 0
const sentenceKeys = texts => [...new Set(texts.flatMap(text => text.split(/[.!?。！？\n]+/u))
  .map(sentence => sentence.replace(/[^A-Za-z]/gu, '').toLowerCase()).filter(letters => letters.length >= 8)
  .map(letters => createHash('sha256').update(letters).digest('hex').slice(0, SENTENCE_KEY)))]
export const frozenGroupRow = (texts, { coverage, band }) => [coverage, band, wordCount(texts), sentenceKeys(texts).join('')]
/**
 * 旧正文还剩多少：kept = 旧句子还在新正文里的比例，share = 旧词数 / 新词数。
 * 沿用要两条都过：旧句子至少还在一半（不然是换了文章）；旧词数至少是新正文的六成（不然旧档只按小半篇算，表格原来是图）。
 */
export function frozenGroupMatch(group, texts) {
  const now = new Set(sentenceKeys(texts))
  const kept = group.sentences.length ? group.sentences.filter(key => now.has(key)).length / group.sentences.length : 0
  const share = group.words / Math.max(1, wordCount(texts))
  return { kept, share, carries: kept >= 0.5 && share >= 0.6 }
}
/** 一篇的冻结结果：先按正文指纹，再按题组编号，都没有返回 null（按现在的词条算）。 */
export function frozenBandOf(frozen, groupId, texts) {
  if (!frozen || texts.length === 0) return null
  const same = frozen.passages.get(bandFingerprint(texts))
  if (same) return same
  const group = frozen.groups.get(groupId)
  return group && frozenGroupMatch(group, texts).carries ? { coverage: group.coverage, band: group.band } : null
}
/** 冻结文件 → { passages: 指纹 → 结果, groups: 题组编号 → 结果和旧正文 }；分界线换了版本返回 null。 */
export function frozenBandsOf(body) {
  const passages = Object.entries(body?.passages ?? {})
  // 空文件、缺字段都报错：悄悄当成没冻结，标签会直接跳档。
  if (typeof body?.bandVersion !== 'string' || passages.length === 0) throw new Error('frozen-bands.json is broken')
  if (body.bandVersion !== DIFFICULTY_BANDS.version) return null
  return {
    passages: new Map(passages.map(([fingerprint, [coverage, band]]) => [fingerprint, { coverage, band }])),
    groups: new Map(Object.entries(body.groups ?? {}).map(([groupId, [coverage, band, words, keys]]) =>
      [groupId, { coverage, band, words, sentences: keys.match(new RegExp(`.{${SENTENCE_KEY}}`, 'gu')) ?? [] }])),
  }
}

/**
 * 篇章难度用的已知词口径，和判义线程同一套（shared/paper-dictionary/strayWord.mjs）：
 * 已知词条 = lists 含 3000/3100 或 yiwuLists 非空（KNOWN_LISTS）；只有教材词表标记的 w: 词条和 x: 超纲词条不算。
 * 不在任何词条里的游离词交给 createStrayClassifier：缩写、屈折、派生、合成算认识（词族），offList 算超纲。
 * entries = readMatchEntries 的结果；lemmas = ecdict-lemmas.json 的 lemmas；frozen = frozenBandsOf 的结果，不给就全部现算。
 */
export function difficultyLexicon(entries, { lemmas = {}, frozen = null } = {}) {
  const forms = knownWordForms(entries)
  const classifyOnce = createStrayClassifier({ known: forms, lemmas })
  // 同一个游离词在各卷反复出现，分类结果记下来（全量时分类占单卷耗时的一半）。
  const memo = new Map()
  const classify = fold => memo.get(fold) ?? memo.set(fold, classifyOnce(fold)).get(fold)
  const offSyllabusEntries = new Set([...entries.values()].filter(offSyllabusTier).map(entry => entry.entryId))
  return { knownEntries: new Set(forms.values()), offSyllabusEntries, classify, frozen, version: STRAY_CLASSIFIER_VERSION }
}

// 句首（前面只有引号、括号、空白）的大写词不算专名。
function sentenceInitial(text, stray) {
  return cpSlice(text, stray.sentence_start, stray.sentence_start + stray.start_cp).replace(/[\s"“‘'(（[—–-]/gu, '') === ''
}

// 会分档的题型（现在只有阅读）：界面上的难度标签和筛选只出这些。
export const BANDED_TYPES = new Set(Object.entries(DIFFICULTY_BANDS.byGroupType)
  .filter(([, band]) => band.easy - band.hard >= MIN_BAND_SPREAD).map(([type]) => type))

export function bandFor(groupType, coverage, bands = DIFFICULTY_BANDS) {
  const band = bands.byGroupType[groupType]
  if (!band || coverage === null || band.easy - band.hard < MIN_BAND_SPREAD) return null
  return coverage >= band.easy ? 'easy' : coverage < band.hard ? 'hard' : 'medium'
}

/**
 * 一份卷每篇正文的词汇画像。lexicon = difficultyLexicon(...)（已知词口径同判义线程 stray-2）。
 * 分母：正文里的英文词，去掉句中大写的专名和带数字的词。认识 = 命中课标词条；词族 = 能还原到课标词；其余为超纲。
 */
export function passageDifficulty(index, paperId, options = {}) {
  const steps = passageDifficultySteps(index, paperId, options)
  let step = steps.next()
  while (!step.done) step = steps.next()
  return step.value
}

// 同一算法拆成几步（取词、取游离词、每 STRAY_CHUNK 个游离词），全量时每步之间可以让出事件循环。
const STRAY_CHUNK = 200
function* passageDifficultySteps(index, paperId, { viewer, lexicon, minTokens = 60 } = {}) {
  const db = index?.db
  if (!db || !index.ready) return null
  const paper = db.prepare(`SELECT p.paper_id, p.tier FROM paper_index p WHERE p.paper_id = ? AND p.status = 'indexed' AND ${visibleSql(viewer)}`)
    .get(paperId)
  if (!paper) return null
  const blocks = db.prepare(`SELECT block_key, group_id, group_type, text FROM block
    WHERE paper_id = ? AND block_kind = 'paragraph' AND group_type IN (${PASSAGE_TYPES.map(() => '?').join(', ')})
    ORDER BY ordinal`).all(paperId, ...PASSAGE_TYPES)
  yield
  const groups = new Map()
  for (const block of blocks) {
    if (!groups.has(block.group_id)) {
      groups.set(block.group_id, { groupId: block.group_id, groupType: block.group_type, keys: new Set(), texts: [], sentences: 0,
        words: 0, known: 0, family: 0, proper: 0, off: new Map(), familyWords: new Map() })
    }
    const group = groups.get(block.group_id)
    group.keys.add(block.block_key)
    if (lexicon.frozen && BANDED_TYPES.has(block.group_type)) group.texts.push(block.text)
    group.sentences += Math.max(1, indexSentences(block.text).length)
  }
  // 每篇正文里命中的单词词条：已知词条（lexicon.knownEntries）算认识；其余（只有教材词表标记的 w:、超纲 x:、
  // 判成超纲的词条）算超纲，进分母不算覆盖，不能因为有了词条就从分母里消失。
  // 歧义候选组只数一次（组里有已知词条就算已知，其余取 id 最小的那条）。原来用相关子查询，生产大库上单卷要上百毫秒，改成取出后在这里去重。
  // 一行一行读、每行可让出：冷盘上整卷一口气读完曾占住 worker 很久。
  const rows = []
  for (const row of db.prepare(`SELECT o.id, o.block_key, o.entry_id, o.ambiguous, o.candidate_group, o.surface, o.sentence_start, o.start_cp, e.headword, e.out_of_syllabus
    FROM occurrence o JOIN entry e ON e.entry_id = o.entry_id
    WHERE o.paper_id = ? AND o.role = 'passage' AND e.kind = 'word'`).iterate(paperId)) {
    rows.push(row)
    yield
  }
  const blockText = new Map(blocks.map(block => [block.block_key, block.text]))
  const groupOf = new Map()
  for (const group of groups.values()) for (const key of group.keys) groupOf.set(key, group)
  const rankIn = row => lexicon.offSyllabusEntries?.has(row.entry_id) ? 1 : 0
  const firstOfGroup = new Map()
  for (const row of rows) {
    if (!row.ambiguous || row.candidate_group === null) continue
    const first = firstOfGroup.get(row.candidate_group)
    if (!first || rankIn(row) < rankIn(first) || (rankIn(row) === rankIn(first) && row.id < first.id)) firstOfGroup.set(row.candidate_group, row)
  }
  const hits = new Map()
  for (const row of rows) {
    if (row.ambiguous && row.candidate_group !== null && firstOfGroup.get(row.candidate_group) !== row) continue
    // 超纲词升了词条后，句中大写（Grant、Lily）仍按专名算，和它还是游离词时同一规则。
    if (lexicon.offSyllabusEntries?.has(row.entry_id) && /^\p{Lu}/u.test(row.surface)
      && !sentenceInitial(blockText.get(row.block_key) ?? '', row)) {
      const group = groupOf.get(row.block_key)
      if (group) group.proper++
      continue
    }
    const key = `${row.block_key}\u0000${row.entry_id}`
    const hit = hits.get(key) ?? hits.set(key, { ...row, n: 0 }).get(key)
    hit.n++
  }
  yield
  const strays = db.prepare('SELECT block_key, surface, fold, sentence_start, start_cp FROM stray_word WHERE paper_id = ?').all(paperId)
  yield
  for (const row of hits.values()) {
    const group = groupOf.get(row.block_key)
    if (!group) continue
    if (lexicon.knownEntries.has(row.entry_id) && !row.out_of_syllabus) { group.known += row.n; continue }
    const word = String(row.headword).toLowerCase()
    group.off.set(word, (group.off.get(word) ?? 0) + row.n)
  }
  for (const [position, stray] of strays.entries()) {
    if (position > 0 && position % STRAY_CHUNK === 0) yield
    const group = groupOf.get(stray.block_key)
    if (!group || !/^[A-Za-z][A-Za-z'’-]*$/u.test(stray.fold)) continue
    if (/^\p{Lu}/u.test(stray.surface) && !sentenceInitial(blockText.get(stray.block_key) ?? '', stray)) { group.proper++; continue }
    const result = lexicon.classify(stray.fold.toLowerCase().replace(/’/gu, "'"))
    // stray-5 起分类结果带覆盖归类 coverage / coverageBase（去掉「有短语词条」那层后的原类别）；覆盖率只看它们。
    // warm-up 是 phraseForm、覆盖归类 compound，算认识；laughingstock 覆盖归类 offList，算超纲。旧版没有这两个字段。
    if ((result.coverage ?? result.kind) === 'offList') {
      const word = result.lemma || stray.fold
      group.off.set(word, (group.off.get(word) ?? 0) + 1)
      continue
    }
    const base = String(result.coverageBase ?? result.base ?? '').replace(/^[a-z]:/u, '')
    const key = `${stray.fold}→${base}`
    group.familyWords.set(key, (group.familyWords.get(key) ?? 0) + 1)
    group.family++
  }
  const passages = []
  for (const group of groups.values()) {
    const offCount = [...group.off.values()].reduce((a, b) => a + b, 0)
    group.words = group.known + group.family + offCount
    // 先认冻结的：词条变了，词数跌到门槛下也不能丢标签。
    const frozen = frozenBandOf(lexicon.frozen, group.groupId, group.texts)
    if (group.words < minTokens && !frozen) continue
    const coverage = frozen?.coverage ?? (group.known + group.family) / group.words
    passages.push({
      groupId: group.groupId, groupType: group.groupType, words: group.words,
      coverage: round(coverage), strictCoverage: round(group.known / group.words),
      offSyllabus: [...group.off].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([word, count]) => ({ word, count })),
      familyKnown: [...group.familyWords].map(([pair, count]) => ({ word: pair.split('→')[0], base: pair.split('→')[1], count })),
      properNouns: group.proper,
      avgSentenceWords: round(group.words / Math.max(1, group.sentences), 1),
      band: frozen?.band ?? bandFor(group.groupType, coverage),
      ...(frozen && { frozen: true }),
    })
  }
  return { paperId, tier: paper.tier, bandVersion: DIFFICULTY_BANDS.version, passages }
}

/**
 * 全部可见卷的每篇难度，按 groupId 取（找题「词汇难度」筛选、题组详情标签用）。
 * 只给有档位的题型；篇幅不够 minTokens 的篇不出。
 * cache（Map，调用方长期持有）按卷存结果，键 = 卷的发布版本、摘要、建索引时间、出现行数 + 已知词口径和分档版本。
 * 难度只看每处命中哪个词条，不看义项，所以普通判义不动键（BUB-563）。命中的词条变了只有两条路：重新匹配（建索引时间变），
 * 或删掉几行（歧义组定下、标误配：出现行数变小，同一次建索引之后只减不增）。换词条（senseSwitch.mjs）行数不变，键有意不动：
 * 冻结的篇本来就不变，没冻结的个别篇等下一次建索引才按新词条算，难度标签不会因为改一处判义跳档。
 * 平时只重算新发布、换版本或命中变了的卷；服务里只在词典 insights worker 里跑（otterInsightsWorker.mjs），按卷结果落盘，
 * 重启不全量。单卷分步算，超过 SLICE_MS 让出一次（worker 借此先答排队的小请求）。
 * 卷按 staff 口径算，组装时按 viewer 过滤可见性。中途让出时卷可能被重建或改可见性，所以最后同步再核一遍：
 * 可见性按当前的算，撤下的卷清掉；键对不上的卷先用手上的旧结果，下一轮再算，难度标签不会中途消失。
 */
// 环境变量只给测试用：设 0 就每行让一次。
const SLICE_MS = Number(process.env.QUESTION_BANK_OTTER_BANDS_SLICE_MS ?? 15)
// 旧结果能不能先用：分档版本和篇幅门槛没变就行（卷换了版本、命中变了，难度只差一点；已知词口径换了也先用着）。
const reusableSuffix = minTokens => `|${DIFFICULTY_BANDS.version}|${minTokens}`
const difficultyKey = (paper, lexicon, minTokens) => [paper.version_name, paper.publication_digest, paper.indexed_at, paper.occurrence_count,
  lexicon?.version].join('|') + reusableSuffix(minTokens)
const indexedPapers = db => db.prepare(`SELECT paper_id, version_name, publication_digest, indexed_at, occurrence_count, visibility
  FROM paper_index WHERE status = 'indexed'`).all()

// 按此刻的卷表把缓存拼成 { groups, publicGroups }，撤下的、分档版本对不上的清出缓存。
function assembleBands(db, cache, { viewer, minTokens }) {
  const current = new Map(indexedPapers(db).map(paper => [paper.paper_id, paper]))
  const groups = {}
  // 公开那份一并给出（worker 一次算完两种读者）。
  const publicGroups = {}
  for (const [paperId, entry] of cache) {
    const paper = current.get(paperId)
    if (!paper || !entry.key.endsWith(reusableSuffix(minTokens))) { cache.delete(paperId); continue }
    const open = paper.visibility === 'public'
    for (const { groupId, coverage, band } of entry.groups) {
      if (viewer?.staff || open) groups[groupId] = { coverage, band }
      if (open) publicGroups[groupId] = { coverage, band }
    }
  }
  return { groups, publicGroups }
}

/** 手上已有的结果（重启后读回的缓存文件），不算任何一卷；一份都没有时 null。全量补算期间先给它。 */
export function cachedGroupDifficulties(index, { viewer, minTokens = 60, cache } = {}) {
  if (!index?.db || !index.ready || !cache?.size) return null
  const assembled = assembleBands(index.db, cache, { viewer, minTokens })
  if (!cache.size) return null
  return { version: INSIGHTS_VERSION, bandVersion: DIFFICULTY_BANDS.version, lexiconVersion: null, computed: 0, ...assembled }
}

export async function groupDifficulties(index, { viewer, lexicon, minTokens = 60, cache = new Map(),
  pause = () => new Promise(resolve => setImmediate(resolve)) } = {}) {
  const db = index?.db
  if (!db || !index.ready) return null
  let computed = 0
  // 量单次阻塞（两次让出之间的同步时间），写进结果供服务日志看。
  const startedAt = performance.now()
  let lastYield = startedAt
  let worstSliceMs = 0
  const yieldNow = async () => {
    worstSliceMs = Math.max(worstSliceMs, performance.now() - lastYield)
    await pause()
    lastYield = performance.now()
  }
  for (const paper of indexedPapers(db)) {
    const key = difficultyKey(paper, lexicon, minTokens)
    if (cache.get(paper.paper_id)?.key === key) continue
    const steps = passageDifficultySteps(index, paper.paper_id, { viewer: { staff: true }, lexicon, minTokens })
    let sliceStart = performance.now()
    let step = steps.next()
    while (!step.done) {
      if (performance.now() - sliceStart >= SLICE_MS) { await yieldNow(); sliceStart = performance.now() }
      step = steps.next()
    }
    const passages = step.value?.passages ?? []
    cache.set(paper.paper_id, { key, groups: passages.filter(passage => passage.band).map(({ groupId, coverage, band }) => ({ groupId, coverage, band })) })
    computed++
    await yieldNow()
  }
  // 同步收尾：按此刻的卷表核对可见性，再拼结果。
  const assembled = assembleBands(db, cache, { viewer, minTokens })
  worstSliceMs = Math.max(worstSliceMs, performance.now() - lastYield)
  return { version: INSIGHTS_VERSION, bandVersion: DIFFICULTY_BANDS.version, lexiconVersion: lexicon?.version ?? null, computed,
    timing: { ms: Math.round(performance.now() - startedAt), worstSliceMs: Math.round(worstSliceMs) }, ...assembled }
}

/** 用真题重新算四分位分界线（补录后跑一次，结果写回 DIFFICULTY_BANDS 并换版本号）。 */
export function calibrateBands(index, { lexicon } = {}) {
  const papers = index.db.prepare("SELECT paper_id FROM paper_index WHERE tier = 'gaokao' AND status = 'indexed' AND visibility = 'public'").all()
  const byType = {}
  for (const { paper_id: paperId } of papers) {
    for (const passage of passageDifficulty(index, paperId, { viewer: null, lexicon, minTokens: 80 })?.passages ?? []) {
      (byType[passage.groupType] ??= []).push(passage.coverage)
    }
  }
  return Object.fromEntries(Object.entries(byType).map(([type, values]) => {
    values.sort((a, b) => a - b)
    const at = q => values[Math.min(values.length - 1, Math.floor(q * (values.length - 1)))]
    const band = { n: values.length, hard: at(0.25), median: at(0.5), easy: at(0.75) }
    return [type, { ...band, banded: band.easy - band.hard >= MIN_BAND_SPREAD }]
  }).filter(([, band]) => band.n >= 20))
}

// ---------- 真题高频搭配（logDice） ----------

// 功能词只在紧挨着时算（effect on、interested in），实词在前后 4 个词以内且不跨逗号、分号。
const FUNCTION_WORDS = new Set(['a', 'an', 'the', 'be', 'is', 'are', 'was', 'were', 'been', 'and', 'or', 'but', 'to', 'of',
  'in', 'on', 'at', 'by', 'for', 'with', 'from', 'about', 'into', 'as', 'it', 'its', 'this', 'that', 'these', 'those',
  'he', 'she', 'they', 'we', 'you', 'i', 'his', 'her', 'their', 'our', 'my', 'your', 'not', 'do', 'does', 'did', 'have',
  'has', 'had', 'will', 'would', 'can', 'could', 'so', 'if', 'than', 'then', 'there', 'what', 'which', 'who', 'all',
  // 宾格代词、限定词、疑问词、程度副词和泛指名词：「look me」「some look」「how look」「people look」这类不是搭配。
  'me', 'him', 'us', 'them', 'some', 'any', 'every', 'each', 'no', 'how', 'when', 'where', 'why', 'whom', 'whose',
  'very', 'too', 'really', 'also', 'just', 'more', 'most', 'much', 'many', 'thing', 'things', 'people', 'person',
  'someone', 'something', 'everyone', 'everything', 'anyone', 'anything', 'nothing', 'shall', 'should', 'may', 'might', 'must',
  // 转述动词（said study）几乎和任何名词都挨着。
  'say', 'said', 'says'])
const PREPOSITIONS = new Set(['to', 'of', 'in', 'on', 'at', 'by', 'for', 'with', 'from', 'about', 'into', 'over', 'against'])
const GAP_WORDS = new Set(['a', 'an', 'the', 'to', 'of', 'that', 'this', 'my', 'your', 'his', 'her', 'its', 'our', 'their'])
// 搭配门槛（2026-12-10 在 34 份真题上抽 10 个高频词人工定，见方案 Doc）：logDice 下限 + 至少 3 篇不同文章。
export const MIN_LOGDICE = 7
// 上限：最常见的实词在千份卷规模下也只取前这么多对，避免同步查询卡住服务（结果仍按版本缓存）。
const MAX_PAIR_ROWS = 60000

export function logDice(fxy, fx, fy) {
  return 14 + Math.log2((2 * fxy) / (fx + fy))
}


// sentence 可以是字符串，也可以是已经拆好的码点数组（全库扫描里一句只拆一次）。
function gapBetween(sentence, leftEnd, rightStart) {
  const between = typeof sentence === 'string' ? cpSlice(sentence, leftEnd, rightStart) : sentence.slice(leftEnd, rightStart).join('')
  const words = between.match(WORD) ?? []
  return { words: words.length, gap: words.map(word => word.toLowerCase()).join(' '), broken: /[,;:—–()"“”]/u.test(between) }
}

// 短语词条去掉占位（sb、sth、do、one's、括号里的可选部分）后的全部连续片段：搭配落在这里面就是已有短语，
// 词条页「相关短语」已经列了，这一节不再重复。
const PHRASE_SLOTS = new Set(['sb', 'sth', 'sb/sth', 'do', 'doing', "one's", 'oneself', 'sb.', 'sth.'])
export function phraseSpans(headwords) {
  const spans = new Set()
  for (const headword of headwords) {
    const tokens = String(headword).toLowerCase().replace(/\([^)]*\)/gu, ' ').split(/\s+/u)
      .filter(token => token && !PHRASE_SLOTS.has(token))
    for (let i = 0; i < tokens.length; i++) for (let j = i + 2; j <= tokens.length; j++) spans.add(tokens.slice(i, j).join(' '))
  }
  return spans
}

// 短文改错的原句是故意写错的：不算搭配次数，也不当搭配的例句。
const NOT_ERROR_TASK = table => `${table}.group_type <> 'errorCorrection'`

/**
 * 一个词条在正文里前后常见的词。f 按「段落内容哈希 + 句序」去重，同一篇文章被多份卷复用只算一次；
 * 只保留至少 minPairs 次、来自至少 minArticles 篇不同文章的搭配。
 */
export function collocations(index, entryId, {
  viewer, headwordOf, phrases = new Set(), minPairs = 3, minArticles = 3, minScore = MIN_LOGDICE, minFormShare = 0.6, limit = 8,
} = {}) {
  const db = index?.db
  if (!db || !index.ready) return null
  const vis = visibleSql(viewer)
  // 功能词本身不出搭配（the、be 的「搭配」没有教学意义，且命中最多、最费时）。
  if (FUNCTION_WORDS.has(String(headwordOf?.(entryId) ?? '').toLowerCase())) {
    return { entryId, version: INSIGHTS_VERSION, frequency: null, before: [], after: [], skipped: 'function-word' }
  }
  // 一条 SQL 取出目标词所在句子里的全部单词命中（按 paper_id + ordinal + sentence 走 occurrence_paper 索引），
  // 不再逐句查询。
  const rows = db.prepare(`SELECT t.paper_id, t.block_key, t.sentence, t.sentence_start, t.start_cp AS t_start,
      t.end_cp AS t_end, o.entry_id, o.start_cp, o.end_cp, b.block_hash, b.text, b.sentence_rule, b.group_id, p.title
    FROM occurrence t
    JOIN paper_index p ON p.paper_id = t.paper_id
    JOIN block b ON b.paper_id = t.paper_id AND b.block_key = t.block_key
    JOIN occurrence o ON o.paper_id = t.paper_id AND o.ordinal = t.ordinal AND o.sentence = t.sentence
      AND o.block_key = t.block_key
    JOIN entry e ON e.entry_id = o.entry_id
    WHERE t.entry_id = ? AND t.role = 'passage' AND t.ambiguous = 0 AND ${NOT_ERROR_TASK('t')} AND ${vis}
      AND o.entry_id <> t.entry_id AND o.ambiguous = 0 AND e.kind = 'word'
    LIMIT ${MAX_PAIR_ROWS}`).all(entryId)
  const articleOf = articleKeys(db)
  const counted = new Set()
  const pairs = new Map()
  const sentenceTexts = new Map()
  for (const row of rows) {
    // 同一篇文章被多份卷复用：段落哈希 + 句序 + 位置相同的一对只算一次。
    const once = `${row.block_hash}#${row.sentence}#${row.t_start}#${row.entry_id}#${row.start_cp}`
    if (counted.has(once)) continue
    counted.add(once)
    const side = row.end_cp <= row.t_start ? 'before' : row.start_cp >= row.t_end ? 'after' : null
    if (!side) continue
    const sentenceKey = `${row.paper_id}\u0000${row.block_key}\u0000${row.sentence}`
    if (!sentenceTexts.has(sentenceKey)) sentenceTexts.set(sentenceKey, cpSlice(row.text, row.sentence_start))
    const sentenceText = sentenceTexts.get(sentenceKey)
    const gap = side === 'before' ? gapBetween(sentenceText, row.end_cp, row.t_start)
      : gapBetween(sentenceText, row.t_end, row.start_cp)
    const word = headwordOf?.(row.entry_id)?.toLowerCase() ?? row.entry_id
    const functional = FUNCTION_WORDS.has(word)
    // 中间最多夹一个虚词（take a look、way to get）；夹实词或多个词的没有可教的固定形式。
    if (gap.broken || gap.words > (functional ? 0 : 1) || (gap.words && !GAP_WORDS.has(gap.gap))) continue
    // 前面隔 to 的多是动词连用（tried to make），不是搭配；后面隔 to 的（way to get、important to）保留。
    if (side === 'before' && gap.gap === 'to') continue
    if (functional && !(side === 'after' && PREPOSITIONS.has(word))) continue
    const pairKey = `${side}:${row.entry_id}`
    if (!pairs.has(pairKey)) pairs.set(pairKey, { side, entryId: row.entry_id, count: 0, articles: new Set(), gaps: new Map() })
    const pair = pairs.get(pairKey)
    pair.count++
    pair.articles.add(articleOf(row.paper_id, row.group_id))
    // 按中间夹的词分开记，最后只显示真题里最常见的原样形式（take a look，不是 take look）；每种形式留一句例句。
    if (!pair.gaps.has(gap.gap)) pair.gaps.set(gap.gap, { count: 0, example: null, literals: new Map() })
    const form = pair.gaps.get(gap.gap)
    form.count++
    // 显示用真题里的原词（three times、air conditioning），不用词头拼。
    const literal = cpSlice(sentenceText, Math.min(row.t_start, row.start_cp), Math.max(row.t_end, row.end_cp)).toLowerCase().replace(/\s+/gu, ' ')
    form.literals.set(literal, (form.literals.get(literal) ?? 0) + 1)
    if (!form.example) {
      // 例句给整句文本和两处高亮（句内 code point），词条页直接画，不再回查。
      const sentence = sentencesByRule(row.text, row.sentence_rule)[row.sentence - 1]?.text ?? null
      form.example = { paperId: row.paper_id, groupId: row.group_id, label: exampleSourceLabel(row.paper_id, row.title, row.group_id),
        text: sentence?.trimEnd() ?? null,
        highlights: [[row.t_start, row.t_end], [row.start_cp, row.end_cp]].sort((a, b) => a[0] - b[0]) }
    }
  }
  const freq = entryFrequencies(db, [entryId, ...[...pairs.values()].map(pair => pair.entryId)], vis)
  const fx = freq.get(entryId) ?? 0
  const head = String(headwordOf?.(entryId) ?? entryId.slice(2)).toLowerCase()
  const ranked = side => [...pairs.values()]
    .filter(pair => pair.side === side && pair.count >= minPairs && pair.articles.size >= minArticles)
    .map(pair => {
      const [gapText, top] = [...pair.gaps].sort((a, b) => b[1].count - a[1].count)[0]
      const other = String(headwordOf?.(pair.entryId) ?? pair.entryId.slice(2)).toLowerCase()
      const lemma = [side === 'before' ? other : head, gapText, side === 'before' ? head : other].filter(Boolean).join(' ')
      // 原词里正好是词头形式的优先（look at 而不是 looked at），没有就取最常见的。
      const form = top.literals.has(lemma) ? lemma : [...top.literals].sort((a, b) => b[1] - a[1])[0][0]
      return { entryId: pair.entryId, form, lemma, count: pair.count, articles: pair.articles.size, formShare: top.count / pair.count,
        score: round(logDice(pair.count, fx, freq.get(pair.entryId) ?? pair.count), 2), examples: top.example ? [top.example] : [] }
    })
    // 夹的词不固定（make it/them look）就没有可教的原样形式；已是短语词条的不重复；关联度太低的是碰巧挨着。
    .filter(item => item.formShare >= minFormShare && !phrases.has(item.lemma) && !phrases.has(item.form) && item.score >= minScore)
    // 按篇数降序，篇数相同按关联度。
    .sort((a, b) => b.articles - a.articles || b.score - a.score)
    .slice(0, limit)
    .map(({ formShare, lemma, ...item }) => item)
  return { entryId, version: INSIGHTS_VERSION, frequency: fx, truncated: rows.length >= MAX_PAIR_ROWS,
    before: ranked('before'), after: ranked('after') }
}

// 一篇文章 = 题组第一段的内容哈希；被多份卷复用的同一篇文章只算一篇。
function articleKeys(db) {
  const statement = db.prepare(`SELECT block_hash FROM block WHERE paper_id = ? AND group_id = ? AND block_kind = 'paragraph'
    ORDER BY ordinal LIMIT 1`)
  const cache = new Map()
  return (paperId, groupId) => {
    const key = `${paperId}\u0000${groupId}`
    if (!cache.has(key)) cache.set(key, statement.get(paperId, groupId)?.block_hash ?? key)
    return cache.get(key)
  }
}

// 词条在正文里的次数，按「段落哈希 + 句序 + 位置」去重；按 400 个一批一条 SQL。
function entryFrequencies(db, entryIds, vis) {
  const ids = [...new Set(entryIds)]
  const out = new Map(ids.map(id => [id, 0]))
  for (let i = 0; i < ids.length; i += 400) {
    const batch = ids.slice(i, i + 400)
    const rows = db.prepare(`SELECT o.entry_id, COUNT(DISTINCT b.block_hash || '#' || o.sentence || '#' || o.start_cp) AS n
      FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
      JOIN paper_index p ON p.paper_id = o.paper_id
      WHERE o.entry_id IN (${batch.map(() => '?').join(', ')}) AND o.role = 'passage' AND o.ambiguous = 0 AND ${NOT_ERROR_TASK('o')} AND ${vis}
      GROUP BY o.entry_id`).all(...batch)
    for (const row of rows) out.set(row.entry_id, row.n)
  }
  return out
}

// ---------- 完形常同组选项 ----------

/**
 * 同一道完形题里和这个词一起做选项的词。按题组正文哈希去重（同一篇完形被多份卷复用只算一次）；
 * 至少 minTimes 次、来自至少 minArticles 篇不同文章、首个义项词性相同。不读选项对错。
 */
export function clozeCoOptions(index, entryId, { viewer, posOf, minTimes = 3, minArticles = 2, limit = 8 } = {}) {
  const db = index?.db
  if (!db || !index.ready) return null
  const vis = visibleSql(viewer)
  const questions = db.prepare(`SELECT DISTINCT o.paper_id, b.question_id, b.group_id, p.title
    FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
    JOIN paper_index p ON p.paper_id = o.paper_id
    WHERE o.entry_id = ? AND o.role = 'option' AND o.ambiguous = 0 AND b.group_type = 'cloze' AND ${vis}`).all(entryId)
  const articleOf = articleKeys(db)
  const optionsOf = db.prepare(`SELECT DISTINCT o.entry_id FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
    JOIN entry e ON e.entry_id = o.entry_id
    WHERE o.paper_id = ? AND b.question_id = ? AND b.block_kind = 'option' AND o.ambiguous = 0 AND e.kind = 'word'`)
  const seen = new Set()
  const tally = new Map()
  const pos = posOf?.(entryId) ?? null
  for (const question of questions) {
    const article = articleOf(question.paper_id, question.group_id)
    // question_id 按卷区分、题号也可能被改；复用的同一篇完形按「文章哈希 + 这道题的选项词集合」去重。
    const options = optionsOf.all(question.paper_id, question.question_id).map(row => row.entry_id).sort()
    const key = `${article}#${options.join(',')}`
    if (seen.has(key)) continue
    seen.add(key)
    for (const other of options) {
      if (other === entryId) continue
      if (pos && posOf(other) && posOf(other) !== pos) continue
      if (!tally.has(other)) tally.set(other, { entryId: other, times: 0, articles: new Set(), example: null })
      const item = tally.get(other)
      item.times++
      item.articles.add(article)
      item.example ??= { paperId: question.paper_id, groupId: question.group_id, questionId: question.question_id,
        label: exampleSourceLabel(question.paper_id, question.title, question.group_id) }
    }
  }
  const items = [...tally.values()].filter(item => item.times >= minTimes && item.articles.size >= minArticles)
    .sort((a, b) => b.times - a.times || a.entryId.localeCompare(b.entryId)).slice(0, limit)
    .map(({ articles, ...item }) => ({ ...item, articles: articles.size }))
  return { entryId, version: INSIGHTS_VERSION, questions: seen.size, items }
}

// ---------- 听录音里怎么读 ----------

export const sameHeard = (a, b) => {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a]
  return short === long || short.split(' ').length >= 5 && ` ${long} `.includes(` ${short} `)
}

/**
 * 听力原文里含这个词的句子。时间和连读标记由调用方按卷取（listeningFor(paperId) →
 * { sentences: Map<sourceSentenceId, {start,end,textSha}>, marks: Map<sourceSentenceId, mark[]>, audioUrl }），
 * 原文摘要对不上的句子不出，和连读接口同口径。
 */
export const heardSentences = (index, entryId, options) => runStepsSync(heardSteps(index, entryId, options))

/** 分步的 heardSentences：常用词冷盘上要读上万行（12-29 生产 a 一次 23 秒），一口气算完会把点词都堵在后面（BUB-765）。 */
export function* heardSteps(index, entryId, { viewer, listeningFor, limit = 5, perPaper = 1, maxPapers = 30 } = {}) {
  const db = index?.db
  if (!db || !index.ready) return null
  // 列表索引里就有 role、group_type：先在索引里挑出听力的行，不为每一处阅读、完形去翻正文。索引还没建好时照旧。
  // 录音稿也可能挂在改错题组下：2021–2024 全国甲、乙 7 份旧真题的前几段（380 行，BUB-779 搬回），只认 listening 会漏掉它们。
  const listed = index.tablesReady?.()
  const rows = []
  for (const row of db.prepare(`SELECT o.paper_id, o.sentence_start, o.start_cp, o.end_cp, b.text, b.source_sentence_id,
      b.source_text_sha, b.group_id, p.tier, p.year, p.title, p.version_name
    FROM occurrence o ${listed ? 'INDEXED BY occurrence_list_all' : ''} CROSS JOIN paper_index p ON p.paper_id = o.paper_id
    CROSS JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
    WHERE o.entry_id = ? ${listed ? "AND o.rep_all IN (0, 1) AND o.group_type IN ('listening', 'errorCorrection') AND o.role = 'passage'" : ''}
      AND b.block_kind = 'transcript' AND o.ambiguous = 0 AND ${visibleSql(viewer)}`).iterate(entryId)) {
    rows.push(row)
    yield 'heard:rows'
  }
  // 先按真题、年份、句长排好，再逐卷读讲评文件，凑够 limit 就停，不读全部候选卷。
  const ranked = rows.map(row => {
    const words = (row.text.match(WORD) ?? []).length
    // 已发布原文里也有转写没整理好的句子（全小写、无标点），排在后面。
    const tidy = /^[\s"“‘'(]*\p{Lu}/u.test(row.text) && /[.?!]["”’)]*\s*$/u.test(row.text) ? 0 : 1
    return { row, rank: [row.tier === 'gaokao' ? 0 : 1, tidy, -(row.year ?? 0), words >= 6 && words <= 20 ? 0 : 1] }
  }).sort((a, b) => compareRank(a.rank, b.rank))
  const cache = new Map()
  const perPaperCount = new Map()
  // 两份卷共用一段录音（新课标Ⅰ、Ⅱ卷）时，同一句只出一次；只比字母和数字，标点、大小写不同也算同一句。
  // 两份卷断句不同时（and yeah, I picked… 一份连着前句、一份单独成句），五个词以上、整句在另一句里的也算。
  const heardTexts = new Set()
  const items = []
  let truncated = false
  let edgesPending = false
  for (const { row } of ranked) {
    if ((perPaperCount.get(row.paper_id) ?? 0) >= perPaper) continue
    const said = row.text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    if ([...heardTexts].some(other => sameHeard(other, said))) continue
    if (!cache.has(row.paper_id)) {
      if (cache.size >= maxPapers) { truncated = true; break }
      cache.set(row.paper_id, listeningFor?.(row.paper_id, row.version_name) ?? null)
      yield 'heard:paper'
    }
    const listening = cache.get(row.paper_id)
    const timing = listening?.sentences.get(row.source_sentence_id)
    if (!timing || timing.textSha !== row.source_text_sha) continue
    if (listening.pending) edgesPending = true
    // 索引偏移是句内 code point；换成 block 内 UTF-16，和连读标记同口径。只留和目标词相交或紧挨着的标记。
    const [from, to] = utf16Range(row.text, row.sentence_start + row.start_cp, row.sentence_start + row.end_cp)
    const marks = marksNear(listening.marks?.get(row.source_sentence_id), [from, to])
    perPaperCount.set(row.paper_id, (perPaperCount.get(row.paper_id) ?? 0) + 1)
    heardTexts.add(said)
    items.push({
      paperId: row.paper_id, groupId: row.group_id, label: exampleSourceLabel(row.paper_id, row.title, row.group_id), tier: row.tier, year: row.year,
      sentenceId: row.source_sentence_id, text: row.text, target: [from, to], start: timing.start, end: timing.end,
      audioUrl: listening.audioUrl ?? null, accent: listening.accent?.get?.(row.source_sentence_id) ?? null, marks,
    })
    if (items.length >= limit) break
  }
  // shown = 本次给出的句数（凑够 limit 就停，不是全库总数）；truncated = 读满卷数上限后停下。
  // edgesPending：有的卷还没算好「从哪放到哪」，先用讲评里的时间，这份结果别留久。
  return { entryId, version: INSIGHTS_VERSION, shown: items.length, truncated, items, ...(edgesPending && { edgesPending }) }
}

// 只留和目标词相交或紧挨着的连读标记（标记和 target 都是 block 内 UTF-16 偏移）。
export function marksNear(list, [from, to]) {
  return (list ?? []).filter(mark => mark.to >= from - 1 && mark.from <= to + 1)
}

function utf16Range(text, startCp, endCp) {
  const points = [...text]
  return [points.slice(0, startCp).join('').length, points.slice(0, endCp).join('').length]
}

function compareRank(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i]
  return 0
}

const round = (value, digits = 3) => Math.round(value * 10 ** digits) / 10 ** digits

// ---------- 搭配和完形同组：全库一遍预算 ----------
// 逐词现算（上面的 collocations / clozeCoOptions）冷盘上对高频词要读几百 MB（time 247 MB、约 15 s），学生等不到，
// 还会挤掉页缓存。这里按「卷 → 段 → 句」顺序把正文命中读一遍，一次算出所有词条的结果；请求只读现成结果。
// 口径和逐词算法相同（对照测试见 scripts/verify-otter-insights.mjs），差别只在：同一句（段落哈希 + 句序）只算第一次见到的那份卷，
// 文章数按扫描顺序累计。每扫完一句检查一次切片，到时调 pause（worker 在这里先答排队的请求）。
// 全部词条的搭配和完形同组一遍算完（规划线程 12-12 定：请求时只读预算结果，不再逐词现算）。
// 口径和上面逐词的 collocations / clozeCoOptions 相同（scripts 对照：37 卷逐词一致，只有同分换序和文章数差 1 的个别项，
// 原因见 BUB-403）。按 paper_id + block_key + sentence 顺序扫 passage 命中，每句内两两成对；次数（logDice 分母）在扫描里
// 按句去重顺带数。参数随结果落盘，参数变了旧结果作废。
export const ENTRY_SCAN_PARAMS = Object.freeze({ minPairs: 3, minArticles: 3, minScore: MIN_LOGDICE, minFormShare: 0.6, limit: 8,
  minTimes: 3, minCoArticles: 2 })

// encode：每个词条的结果算好就交给它（worker 里编码成 UTF-8 Buffer 放在 V8 堆外；默认原样）。
// viewers：{ 名字: viewer }，几份可见范围一次扫完（员工份看全部卷，公开份只看公开卷；同一遍读盘里分别计数），
// 返回 { 名字: { collocations, coOptions, scanned } }。只给 viewer 时只算那一份，直接返回它的结果。
export async function scanEntryInsights(index, { viewer, viewers = null, headwordOf, posOf, phrases = new Set(),
  pause = () => new Promise(resolve => setImmediate(resolve)), sliceMs = 10, params = ENTRY_SCAN_PARAMS, encode = value => value } = {}) {
  const db = index?.db
  if (!db || !index.ready) return null
  const single = !viewers
  const variants = Object.entries(viewers ?? { only: viewer }).map(([name, value]) => ({ name, publicOnly: !value?.staff,
    seen: new Set(), freq: new Map(), counts: new Map(), keep: new Set(), pairs: new Map(), scanned: 0,
    seenQuestions: new Set(), questionsOf: new Map(), tally: new Map() }))
  // 只有公开份时直接在 SQL 里滤；有员工份就读全部卷，每行带上是否公开。
  const vis = variants.every(variant => variant.publicOnly) ? visibleSql({ staff: false }) : '1 = 1'
  const eligible = (variant, isPublic) => !variant.publicOnly || isPublic
  let sliceStart = performance.now()
  const maybePause = async () => {
    if (performance.now() - sliceStart < sliceMs) return
    await pause()
    sliceStart = performance.now()
  }
  const lowerOf = new Map()
  const lower = id => {
    let word = lowerOf.get(id)
    if (word === undefined) { word = String(headwordOf?.(id) ?? id.slice(2)).toLowerCase(); lowerOf.set(id, word) }
    return word
  }
  // 文章（题组第一段的哈希）编成小整数；同一篇文章的句子在扫描里挨着，文章数用「上次见到的文章」累计。
  const articleKey = articleKeys(db)
  const articleIds = new Map()
  const articleOf = (paperId, groupId) => {
    const key = articleKey(paperId, groupId)
    let id = articleIds.get(key)
    if (id === undefined) { id = articleIds.size; articleIds.set(key, id) }
    return id
  }

  // ---- 搭配 ----
  // 分两遍扫（同一条 SQL，顺序读）：第一遍只数每对的次数（数字键，长尾的一次性搭配只占几十字节）和每个词的次数；
  // 第二遍只给够 minPairs 次的那些对记形式、文章和例句。一遍记全的话，生产规模长尾十几万对，worker 堆要多几十 MB。
  const entryInts = new Map()
  const entryIdsByInt = []
  const intOf = id => {
    let value = entryInts.get(id)
    if (value === undefined) { value = entryIdsByInt.length; entryInts.set(id, value); entryIdsByInt.push(id) }
    return value
  }
  // 键：目标词 × 2^21 + 另一个词，再 × 2 + 方向（after = 1）。词条数远小于 2^21。
  const pairKeyOf = (target, other, side) => ((intOf(target) * 2097152) + intOf(other)) * 2 + (side === 'after' ? 1 : 0)
  // 非单词词条（短语）先取出来，每行就不用再查词条表。
  const nonWords = new Set(db.prepare("SELECT entry_id FROM entry WHERE kind <> 'word'").all().map(row => row.entry_id))
  // 一对能不能算搭配，和逐词算法同一套过滤。目标可以是任何词条（含 a few 这类多词词条），另一个词只要单词词条。
  const accept = (target, other, side, gap) => {
    if (nonWords.has(other) || FUNCTION_WORDS.has(lower(target))) return false
    const word = lower(other)
    const functional = FUNCTION_WORDS.has(word)
    if (gap.broken || gap.words > (functional ? 0 : 1) || (gap.words && !GAP_WORDS.has(gap.gap))) return false
    if (side === 'before' && gap.gap === 'to') return false
    if (functional && !(side === 'after' && PREPOSITIONS.has(word))) return false
    return true
  }
  const sentenceText = db.prepare('SELECT text FROM block WHERE paper_id = ? AND block_key = ?')
  const rows = db.prepare(`SELECT o.paper_id, o.block_key, o.sentence, o.sentence_start, o.start_cp, o.end_cp, o.entry_id,
      b.block_hash, b.group_id, p.visibility = 'public' AS pub
    FROM occurrence o JOIN paper_index p ON p.paper_id = o.paper_id
    JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
    WHERE o.role = 'passage' AND o.ambiguous = 0 AND ${NOT_ERROR_TASK('o')} AND ${vis}
    ORDER BY o.paper_id, o.block_key, o.sentence`)
  // 按句走一遍；每个句子交给它对哪几份可见范围是第一次见（fresh），在这几份里两两成对，交给 onSentence / onPair。
  const walk = async ({ onSentence = null, onPair, countRows = false }) => {
    for (const variant of variants) variant.seen = new Set()
    // 段落哈希编成小整数，省内存。
    const blockHashIds = new Map()
    let lastBlock = { key: null, points: [] }
    let group = []
    const flush = () => {
      if (!group.length) return
      const first = group[0]
      group.sort((a, b) => a.start_cp - b.start_cp)
      // 同一句只算一次，口径和逐词算法一样：段落哈希 + 句序 + 位置（复用文章空白不同、位置挪了的，逐词算法算两次，这里也算两次）。
      let hashId = blockHashIds.get(first.block_hash)
      if (hashId === undefined) { hashId = blockHashIds.size; blockHashIds.set(first.block_hash, hashId) }
      const sentenceId = `${hashId}#${first.sentence}#${group[0].start_cp}`
      const fresh = []
      for (const variant of variants) {
        if (!eligible(variant, first.pub)) continue
        if (countRows) variant.scanned += group.length
        if (variant.seen.has(sentenceId)) continue
        variant.seen.add(sentenceId)
        fresh.push(variant)
      }
      if (fresh.length) {
        if (onSentence) for (const variant of fresh) onSentence(variant, group)
        // 段落文字按码点拆一次（同一段的句子挨着），每句再切出码点数组。
        const blockKey = `${first.paper_id}\u0000${first.block_key}`
        if (blockKey !== lastBlock.key) lastBlock = { key: blockKey, points: [...(sentenceText.get(first.paper_id, first.block_key)?.text ?? '')] }
        const text = lastBlock.points.slice(first.sentence_start)
        for (let i = 0; i < group.length; i++) {
          for (let j = i + 1; j < group.length; j++) {
            const left = group[i]
            const right = group[j]
            if (right.start_cp < left.end_cp) continue
            const gap = gapBetween(text, left.end_cp, right.start_cp)
            if (gap.words > 1) break
            if (left.entry_id === right.entry_id) continue
            onPair(fresh, left, right, gap, text, first)
          }
        }
      }
      group = []
    }
    let groupKey = null
    for (const row of rows.iterate()) {
      const key = `${row.paper_id}\u0000${row.block_key}\u0000${row.sentence}`
      if (key !== groupKey) {
        flush()
        groupKey = key
        await maybePause()
      }
      group.push(row)
    }
    flush()
    for (const variant of variants) variant.seen = null
  }

  // 第一遍：次数。freq 是 logDice 的分母：同一句只数一次，和逐词算法「段落哈希 + 句序 + 位置」去重同口径（不另按词条查库：
  // 按词条走索引要跳着读整张命中表和段落表，冷盘上很慢）。
  const count = (variant, target, other, side, gap) => {
    if (!accept(target, other, side, gap)) return
    const key = pairKeyOf(target, other, side)
    variant.counts.set(key, (variant.counts.get(key) ?? 0) + 1)
  }
  await walk({
    onSentence: (variant, group) => { for (const row of group) variant.freq.set(row.entry_id, (variant.freq.get(row.entry_id) ?? 0) + 1) },
    onPair: (fresh, left, right, gap) => {
      for (const variant of fresh) {
        count(variant, left.entry_id, right.entry_id, 'after', gap)
        count(variant, right.entry_id, left.entry_id, 'before', gap)
      }
    },
  })
  for (const variant of variants) {
    for (const [key, n] of variant.counts) if (n >= params.minPairs) variant.keep.add(key)
    variant.counts = null
  }
  await maybePause()

  // 第二遍：只给够次数的对记文章、形式和例句。
  // pair：{ t 目标, o 另一个词, side, c 次数, a 文章数, la 上一篇文章, s 文章集合（第二篇起才建）,
  //   f 第一种形式（夹词 \u0001 原词）, fc, ex 例句位置, m 多种形式时的 Map }
  const addForm = (pair, gap, literal, example) => {
    const key = `${gap}\u0001${literal}`
    if (pair.f === null) { pair.f = key; pair.fc = 1; pair.ex = example; return }
    if (pair.f === key && !pair.m) { pair.fc++; return }
    if (!pair.m) pair.m = new Map([[pair.f, { n: pair.fc, ex: pair.ex }]])
    const form = pair.m.get(key)
    if (form) form.n++
    else pair.m.set(key, { n: 1, ex: example })
  }
  const addPair = (variant, target, other, side, gap, literal, example, article) => {
    if (!accept(target, other, side, gap)) return
    const key = pairKeyOf(target, other, side)
    if (!variant.keep.has(key)) return
    let pair = variant.pairs.get(key)
    if (!pair) { pair = { t: target, o: other, side, c: 0, a: 0, la: -1, s: null, f: null, fc: 0, ex: null, m: null }; variant.pairs.set(key, pair) }
    pair.c++
    // 文章数：同一篇文章的句子在扫描里挨着；第二篇起才建集合。
    if (pair.la === -1) { pair.a = 1; pair.la = article } else if (pair.la !== article) {
      pair.s ??= new Set([pair.la])
      pair.s.add(article)
      pair.a = pair.s.size
      pair.la = article
    }
    addForm(pair, gap.gap, literal, example)
  }
  await walk({
    countRows: true,
    onPair: (fresh, left, right, gap, text, first) => {
      const leftKey = pairKeyOf(right.entry_id, left.entry_id, 'before')
      const rightKey = pairKeyOf(left.entry_id, right.entry_id, 'after')
      let literal = null
      let example = null
      let article = null
      for (const variant of fresh) {
        if (!variant.keep.has(leftKey) && !variant.keep.has(rightKey)) continue
        if (literal === null) {
          literal = text.slice(left.start_cp, right.end_cp).join('').toLowerCase().replace(/\s+/gu, ' ')
          example = `${first.paper_id}\u0000${first.block_key}\u0000${first.sentence}\u0000${left.start_cp},${left.end_cp},${right.start_cp},${right.end_cp}`
          article = articleOf(first.paper_id, first.group_id)
        }
        addPair(variant, left.entry_id, right.entry_id, 'after', gap, literal, example, article)
        addPair(variant, right.entry_id, left.entry_id, 'before', gap, literal, example, article)
      }
    },
  })
  const exampleBlock = db.prepare(`SELECT b.text, b.sentence_rule, b.group_id, p.title FROM block b JOIN paper_index p ON p.paper_id = b.paper_id
    WHERE b.paper_id = ? AND b.block_key = ?`)
  const exampleFromKey = key => {
    const [paperId, blockKey, sentence, ranges] = key.split('\u0000').map(flat)
    const [ls, le, rs, re] = ranges.split(',').map(Number)
    const block = exampleBlock.get(paperId, blockKey)
    if (!block) return null
    // 例句复制成独立字符串（切片会一直拖着整段原文）。
    const text = flat(sentencesByRule(block.text, block.sentence_rule)[Number(sentence) - 1]?.text?.trimEnd() ?? null)
    return { paperId, groupId: block.group_id, label: flat(exampleSourceLabel(paperId, block.title, block.group_id)), text,
      highlights: [[ls, le], [rs, re]].sort((a, b) => a[0] - b[0]) }
  }
  // 每份可见范围分别排名、编码；算完一份就放掉它的中间数据。
  for (const variant of variants) {
    variant.keep = null
    const { freq } = variant
    const ranked = new Map()
    for (const pair of variant.pairs.values()) {
      await maybePause()
      if (pair.c < params.minPairs || pair.a < params.minArticles) continue
      const { t: target, o: other, side } = pair
      // 按夹的词分组，取最常见的一种；原词里正好是词头形式的优先，没有就取最常见的原词。
      const forms = pair.m ? [...pair.m].map(([formKey, value]) => [formKey, value.n, value.ex]) : [[pair.f, pair.fc, pair.ex]]
      const byGap = new Map()
      for (const [formKey, n, ex] of forms) {
        const [gapText, literal] = formKey.split('\u0001')
        if (!byGap.has(gapText)) byGap.set(gapText, { n: 0, literals: new Map(), ex })
        const entry = byGap.get(gapText)
        entry.n += n
        entry.literals.set(literal, (entry.literals.get(literal) ?? 0) + n)
      }
      const [gapText, top] = [...byGap].sort((a, b) => b[1].n - a[1].n)[0]
      const head = lower(target)
      const otherWord = lower(other)
      const lemma = [side === 'before' ? otherWord : head, gapText, side === 'before' ? head : otherWord].filter(Boolean).join(' ')
      const form = top.literals.has(lemma) ? lemma : [...top.literals].sort((a, b) => b[1] - a[1])[0][0]
      const score = round(logDice(pair.c, freq.get(target) ?? 0, freq.get(other) ?? pair.c), 2)
      if (top.n / pair.c < params.minFormShare || phrases.has(lemma) || phrases.has(form) || score < params.minScore) continue
      if (!ranked.has(target)) ranked.set(target, { before: [], after: [] })
      ranked.get(target)[side].push({ entryId: other, form: flat(form), count: pair.c, articles: pair.a, score, ex: top.ex })
    }
    variant.pairs = null
    variant.collocations = {}
    for (const [target, sides] of ranked) {
      const pick = list => list.sort((a, b) => b.articles - a.articles || b.score - a.score).slice(0, params.limit)
        .map(({ ex, ...item }) => ({ ...item, headword: headwordOf?.(item.entryId) ?? null, examples: [exampleFromKey(ex)].filter(Boolean) }))
      variant.collocations[target] = encode({ frequency: freq.get(target) ?? 0, before: pick(sides.before), after: pick(sides.after) })
      await maybePause()
    }
    variant.freq = null
  }

  // ---- 完形同组（数据小：每道完形题一组选项） ----
  // 和逐词算法一样：目标（role = option）可以是任何词条（含短语），同组的另一个选项只要单词词条。
  const options = db.prepare(`SELECT o.paper_id, b.question_id, b.group_id, o.entry_id, o.role, p.title, p.visibility = 'public' AS pub
    FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
    JOIN paper_index p ON p.paper_id = o.paper_id
    WHERE b.block_kind = 'option' AND b.group_type = 'cloze' AND o.ambiguous = 0 AND ${vis}
    ORDER BY o.paper_id, b.question_id`)
  let question = null
  const flushQuestion = () => {
    if (!question) return
    const ids = [...new Set(question.ids)].sort()
    const article = articleKey(question.paperId, question.groupId)
    const key = `${article}#${ids.join(',')}`
    for (const variant of variants) {
      if (!eligible(variant, question.pub) || variant.seenQuestions.has(key)) continue
      variant.seenQuestions.add(key)
      const { questionsOf, tally } = variant
      for (const target of new Set(question.targets)) {
        questionsOf.set(target, (questionsOf.get(target) ?? 0) + 1)
        const pos = posOf?.(target) ?? null
        for (const other of ids) {
          if (other === target) continue
          if (pos && posOf(other) && posOf(other) !== pos) continue
          if (!tally.has(target)) tally.set(target, new Map())
          const byOther = tally.get(target)
          if (!byOther.has(other)) byOther.set(other, { entryId: other, times: 0, articles: new Set(), example: null })
          const item = byOther.get(other)
          item.times++
          item.articles.add(article)
          item.example ??= { paperId: question.paperId, groupId: question.groupId, questionId: question.questionId,
            label: exampleSourceLabel(question.paperId, question.title, question.groupId) }
        }
      }
    }
    question = null
  }
  for (const row of options.iterate()) {
    if (!question || question.paperId !== row.paper_id || question.questionId !== row.question_id) {
      flushQuestion()
      question = { paperId: row.paper_id, questionId: row.question_id, groupId: row.group_id, title: row.title, pub: row.pub, ids: [], targets: [] }
    }
    if (!nonWords.has(row.entry_id)) question.ids.push(row.entry_id)
    if (row.role === 'option') question.targets.push(row.entry_id)
    await maybePause()
  }
  flushQuestion()
  const out = {}
  for (const variant of variants) {
    const coOptions = {}
    for (const [target, byOther] of variant.tally) {
      const items = [...byOther.values()].filter(item => item.times >= params.minTimes && item.articles.size >= params.minCoArticles)
        .sort((a, b) => b.times - a.times || a.entryId.localeCompare(b.entryId)).slice(0, params.limit)
        .map(({ articles, ...item }) => ({ ...item, articles: articles.size, headword: headwordOf?.(item.entryId) ?? null }))
      if (items.length) coOptions[target] = encode({ questions: variant.questionsOf.get(target) ?? 0, items })
    }
    out[variant.name] = { collocations: variant.collocations, coOptions, scanned: variant.scanned }
  }
  return single ? out.only : out
}
