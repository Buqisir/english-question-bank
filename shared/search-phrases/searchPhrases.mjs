// 导题时写的「可能的搜法」（BUB-382；方案「检索、相似篇章与听力推荐算法完善方案」第 3 项，
// Owner 2026-12-10 19:14 PT 按建议办）。
//
// 大意和检索 metadata 定稿后，小模型 worker 只读每组的「画像文本」（大意 + 话题 + 体裁），
// 给每组写 8 条老师和学生可能在找题框里输入的中文短语，外加最多 2 条英文关键词
// （prompts/group-search-phrases-v1.md）。导题时写好、存成品，运行时不调模型。
// 规划线程 2026-12-11 盲评后定：输入口径固定为画像文本（只给大意或加英文原文都更差），记在 input 字段；
// 每组独立写两次取并集（两次逐组重合只有约 9%，单次是在抽签；并集不低于任何一次），记在 runs 字段；
// 英文关键词单独一列 phrasesEn（英文查询明显变好，中文查询不受影响）。
// 每卷一个 search-phrases-v1.json，放在发布版本之外的侧库（和相似向量同一种放法），
// 每组按「画像文本」的哈希绑定：服务器用已发布的大意、话题、体裁重算画像，哈希对不上的组当作没有。
// 这里的哈希不含向量模型版本，换向量模型不会让搜法作废；画像本身变了才作废。
//
// 导题机器（scripts/import-pipeline）和服务器（server/search/searchPhrases.mjs）共用本模块。
import { createHash } from 'node:crypto'
import { buildProfileText, groupSummaryText } from '../similar/profile.mjs'

export const SEARCH_PHRASES_SCHEMA_VERSION = 'search-phrases-v1'
export const SEARCH_PHRASES_FILE_NAME = 'search-phrases-v1.json'
export const SEARCH_PHRASES_PROMPT_VERSION = 'group-search-phrases-v1'
export const SEARCH_PHRASES_PROMPT_FILE = 'prompts/group-search-phrases-v1.md'
export const SEARCH_PHRASES_INPUT = 'profile-text'
export const SEARCH_PHRASES_REQUEST_VERSION = 'search-phrases-request-v1'

// 写搜法的题型：评测过的四类篇章和读后续写（原文故事有大意）。应用文没有画像配方、也没评测过，这次不做
// （规划线程 2026-12-11），等找题检索补了应用文查询再定。
export const SEARCH_PHRASE_FAMILIES = Object.freeze(new Set([
  'reading', 'cloze', 'seven-choices', 'grammar-fill', 'continuation-writing',
]))
export const SEARCH_PHRASES_RUNS = 2

export const SEARCH_PHRASES_WRITTEN = 8
// 清理后少于这个数，这组交回 worker 重写一次（规划线程 2026-12-11）。
export const SEARCH_PHRASES_MIN_KEPT = 4
const PHRASE_MIN_CHARS = 2
const PHRASE_MAX_CHARS = 12
const MAX_KEPT = SEARCH_PHRASES_WRITTEN * SEARCH_PHRASES_RUNS
export const SEARCH_PHRASES_EN_MAX = 2
// 英文关键词：小写，1–4 个词，只有字母和单个空格。
const EN_PHRASE = /^[a-z]+(?: [a-z]+){0,3}$/u
const EN_MAX_CHARS = 40
const MAX_GROUPS_PER_PAPER = 200
const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/i
const HASH_PATTERN = /^sha256:[0-9a-f]{64}$/

const cjk = /\p{Script=Han}/u
// 答案隔离：题里的空和选项都是英文，搜法只许写中文；三个及以上连续拉丁字母（英文单词）一律不收，
// 英文答案词就不可能混进搜法。两个字母的缩写（AI）可以。
const LATIN_WORD = /[A-Za-z]{3,}/u
const separators = /[\s，,、；;。.!！?？:：/|"“”'‘’()（）《》<>【】[\]]/u
// 题型、卷名、考试词：这些由找题的条件解析处理，写进搜法只会把不相干的篇章顶上来。
const EXAM_WORDS = /阅读理解|完形|七选五|语法填空|读后续写|书面表达|应用文写作|真题|高考|模拟题|试卷|题目|原文/u
const YEAR = /(?:19|20)\d\d|\d{2,4}年/u

const chars = (text) => [...text].length
const sha256 = (text) => `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`

export class SearchPhrasesError extends Error {
  constructor(message, status = 400) {
    super(message)
    this.name = 'SearchPhrasesError'
    this.status = status
  }
}

/** 画像文本的哈希（和向量模型版本无关）。 */
export function phraseProfileHash(profileText) {
  return sha256(`${SEARCH_PHRASES_SCHEMA_VERSION}\n${profileText}`)
}

/**
 * 一卷每组的画像：大意 + 话题 + 体裁（和相似向量同一口径）。
 * @returns {Map<string, {family, profileText, profileHash}>}
 */
export function buildPhraseProfiles({ paragraphSummaries, publicSearchMetadata }) {
  const summaryByGroup = new Map()
  for (const group of paragraphSummaries?.groups || []) {
    if (group?.groupId) summaryByGroup.set(String(group.groupId), groupSummaryText(group))
  }
  const profiles = new Map()
  for (const group of publicSearchMetadata?.groups || []) {
    const groupId = String(group?.groupId || '')
    if (!groupId || !SEARCH_PHRASE_FAMILIES.has(group.family)) continue
    const summary = summaryByGroup.get(groupId)
    const profileText = buildProfileText({
      summary,
      topicLabels: Array.isArray(group.topicLabels) ? group.topicLabels : [],
      genre: group.genre,
    })
    if (!profileText) continue
    profiles.set(groupId, { family: group.family, profileText, profileHash: phraseProfileHash(profileText) })
  }
  return profiles
}

/** worker 写回的搜法格式问题（要退回 worker 改）；空数组表示格式合格。 */
export function searchPhraseIssues(phrases) {
  if (!Array.isArray(phrases)) return ['searchPhrases 必须是数组']
  const issues = []
  if (phrases.length !== SEARCH_PHRASES_WRITTEN) issues.push(`searchPhrases 要正好 ${SEARCH_PHRASES_WRITTEN} 条，现在 ${phrases.length} 条`)
  for (const phrase of phrases) {
    if (typeof phrase !== 'string') { issues.push('searchPhrases 每条必须是字符串'); continue }
    const normal = phrase.normalize('NFKC')
    if (!cjk.test(normal) || LATIN_WORD.test(normal)) issues.push(`「${phrase}」要用中文（英文词写成中文或不写）`)
    else if (chars(normal) < PHRASE_MIN_CHARS || chars(normal) > PHRASE_MAX_CHARS) issues.push(`「${phrase}」长度应为 ${PHRASE_MIN_CHARS}–${PHRASE_MAX_CHARS} 字`)
    if (separators.test(normal)) issues.push(`「${phrase}」含空白或标点，一条只写一个搜法`)
  }
  return issues
}

/** 英文关键词的格式问题：最多 2 条，小写，1–4 个词。 */
export function phrasesEnIssues(phrasesEn) {
  if (phrasesEn == null) return []
  if (!Array.isArray(phrasesEn)) return ['phrasesEn 必须是数组']
  const issues = []
  if (phrasesEn.length > SEARCH_PHRASES_EN_MAX) issues.push(`phrasesEn 最多 ${SEARCH_PHRASES_EN_MAX} 条，现在 ${phrasesEn.length} 条`)
  for (const phrase of phrasesEn) {
    if (typeof phrase !== 'string' || !EN_PHRASE.test(phrase) || phrase.length > EN_MAX_CHARS) issues.push(`「${phrase}」要写成小写英文，1–4 个词，不带标点`)
  }
  if (new Set(phrasesEn).size !== phrasesEn.length) issues.push('phrasesEn 有重复')
  return issues
}

/**
 * 清理：丢掉不该进索引的短语，记下原因。不改写短语本身。只有三条：重复、题型 / 考试词、年份。
 * （「照抄大意」那条实测会拉低找题分数，不用；按向量余弦过滤也没有收益，不用。规划线程 2026-12-11。）
 */
export function cleanSearchPhrases(phrases) {
  const kept = []
  const dropped = []
  const seen = new Set()
  for (const phrase of phrases) {
    const normal = String(phrase).normalize('NFKC').trim()
    let reason = null
    if (seen.has(normal)) reason = 'duplicate'
    else if (EXAM_WORDS.test(normal)) reason = 'exam-word'
    else if (YEAR.test(normal)) reason = 'year'
    seen.add(normal)
    if (reason) dropped.push({ phrase: normal, reason })
    else kept.push(normal)
  }
  return { kept, dropped }
}

/**
 * 一卷的侧库文档，从已算好的画像出发（导题时从本卷文件算，回补时从服务器只读导出）。
 * 每组把各次（runs）合格的写法清理后按次序取并集；中文至少要剩 4 条，英文去重后最多 2 条。
 * 某一次没写、画像对不上或格式不对，只少那一次（runs 记实际收了几次），问题照样报出来。
 * @param profiles Map<groupId, {family, profileText, profileHash}>
 * @param runs [[{groupId, profileHash?, searchPhrases, phrasesEn?}], …]：每次 worker 写的一份；带 profileHash 的要和当前画像一致
 */
export function buildSearchPhrasesDocumentFromProfiles({ paperId, candidateDigest = null, profiles, runs, generator, generatedAt }) {
  const groups = {}
  const problems = []
  const byRun = runs.map((notes) => new Map(notes.filter((note) => Array.isArray(note.searchPhrases)).map((note) => [note.groupId, note])))
  const known = new Set(byRun.flatMap((notes) => [...notes.keys()]))
  for (const groupId of known) if (!profiles.has(groupId)) problems.push({ groupId, reason: 'no-profile' })
  for (const [groupId, profile] of profiles) {
    const kept = []
    const phrasesEn = []
    const dropped = []
    let used = 0
    let written = 0
    byRun.forEach((notes, index) => {
      const note = notes.get(groupId)
      if (!note) return
      const run = index + 1
      if (note.profileHash && note.profileHash !== profile.profileHash) { problems.push({ groupId, run, reason: 'stale' }); return }
      const issues = [...searchPhraseIssues(note.searchPhrases), ...phrasesEnIssues(note.phrasesEn)]
      if (issues.length) { problems.push({ groupId, run, reason: 'format', issues }); return }
      const cleaned = cleanSearchPhrases(note.searchPhrases)
      used += 1
      written += note.searchPhrases.length
      for (const item of cleaned.dropped) dropped.push(item)
      for (const phrase of cleaned.kept) {
        if (kept.includes(phrase)) dropped.push({ phrase, reason: 'other-run' }) // 另一次也写了，正常
        else kept.push(phrase)
      }
      for (const phrase of note.phrasesEn || []) if (!phrasesEn.includes(phrase) && phrasesEn.length < SEARCH_PHRASES_EN_MAX) phrasesEn.push(phrase)
    })
    if (!used) continue
    if (kept.length < SEARCH_PHRASES_MIN_KEPT) { problems.push({ groupId, reason: 'too-few', kept: kept.length, dropped }); continue }
    groups[groupId] = { family: profile.family, profileHash: profile.profileHash, runs: used, written, phrases: kept, phrasesEn, dropped }
  }
  return {
    document: {
      schemaVersion: SEARCH_PHRASES_SCHEMA_VERSION,
      promptVersion: SEARCH_PHRASES_PROMPT_VERSION,
      input: SEARCH_PHRASES_INPUT,
      generator: String(generator || 'unknown'),
      generatedAt: generatedAt || new Date().toISOString(),
      paperId,
      candidateDigest,
      groups,
    },
    problems,
  }
}

/** 导题时：从本卷的大意和检索 metadata 算画像，再建侧库文档。 */
export function buildSearchPhrasesDocument({ paragraphSummaries, publicSearchMetadata, ...rest }) {
  return buildSearchPhrasesDocumentFromProfiles({ ...rest, profiles: buildPhraseProfiles({ paragraphSummaries, publicSearchMetadata }) })
}

/**
 * 写搜法 worker 读的请求：每组只给画像文本（没有英文原文、题目和答案），外加提示词。
 * worker 写回 {"promptVersion", "groups": [{"groupId", "profileHash", "phrases": [8 条], "phrasesEn": [1–2 条]}]}，profileHash 原样照抄。
 * 同一份请求由两个互不相干的 worker 各写一份（search-phrases-authored-1/2.json）。
 */
export function buildSearchPhrasesRequest({ paperId, profiles, prompt }) {
  return {
    schemaVersion: SEARCH_PHRASES_REQUEST_VERSION,
    paperId,
    promptVersion: SEARCH_PHRASES_PROMPT_VERSION,
    input: SEARCH_PHRASES_INPUT,
    prompt,
    outputShape: '{"promptVersion":"group-search-phrases-v1","groups":[{"groupId":…,"profileHash":…,"phrases":[8 条中文],"phrasesEn":[1–2 条小写英文]}]}',
    groups: [...profiles].map(([groupId, profile]) => ({ groupId, family: profile.family, profileHash: profile.profileHash, text: profile.profileText })),
  }
}

/** worker 写回的文件转成 notes；结构不对直接报错。 */
export function authoredSearchPhraseNotes(authored) {
  if (!authored || typeof authored !== 'object' || !Array.isArray(authored.groups)) throw new SearchPhrasesError('搜法文件要有 groups 数组')
  return authored.groups.map((group) => ({ groupId: String(group?.groupId || ''), profileHash: group?.profileHash || null,
    searchPhrases: group?.phrases, phrasesEn: group?.phrasesEn ?? null }))
}

/**
 * 对照请求检查 worker 写回的文件，列出要它重写的组（缺、画像对不上、格式不对、清理后不足 4 条）。
 * 空数组表示可以收。worker 写完自己跑一次，有问题只改列出的组，改一次。
 */
export function searchPhrasesAuthoredProblems(request, authored) {
  let notes
  try { notes = authoredSearchPhraseNotes(authored) } catch (error) { return [{ groupId: null, message: error.message }] }
  const byGroup = new Map()
  const problems = []
  for (const note of notes) {
    if (byGroup.has(note.groupId)) problems.push({ groupId: note.groupId, message: `${note.groupId} 写了两次` })
    byGroup.set(note.groupId, note)
  }
  const wanted = new Set(request.groups.map((group) => group.groupId))
  for (const note of notes) if (!wanted.has(note.groupId)) problems.push({ groupId: note.groupId, message: `${note.groupId} 不在请求里` })
  for (const group of request.groups) {
    const note = byGroup.get(group.groupId)
    if (!note) { problems.push({ groupId: group.groupId, message: `${group.groupId} 没写` }); continue }
    if (note.profileHash !== group.profileHash) { problems.push({ groupId: group.groupId, message: `${group.groupId} 的 profileHash 要原样照抄请求里的` }); continue }
    const issues = [...searchPhraseIssues(note.searchPhrases), ...phrasesEnIssues(note.phrasesEn)]
    if (issues.length) { problems.push({ groupId: group.groupId, message: `${group.groupId}：${issues.join('；')}` }); continue }
    const { kept, dropped } = cleanSearchPhrases(note.searchPhrases)
    if (kept.length < SEARCH_PHRASES_MIN_KEPT) {
      problems.push({ groupId: group.groupId, message: `${group.groupId}：去掉 ${dropped.map((item) => `「${item.phrase}」`).join('')}（重复、题型词或年份）后只剩 ${kept.length} 条，重写这一组` })
    }
  }
  return problems
}

/** 服务器收上传时的校验，返回只含已知字段的规范化副本。 */
export function validateSearchPhrasesDocument(document, expectedPaperId = null) {
  const fail = (message) => { throw new SearchPhrasesError(`搜法文件无效：${message}`) }
  if (!document || typeof document !== 'object' || Array.isArray(document)) fail('不是 JSON 对象')
  if (document.schemaVersion !== SEARCH_PHRASES_SCHEMA_VERSION) fail(`schemaVersion 应为 ${SEARCH_PHRASES_SCHEMA_VERSION}`)
  const { paperId } = document
  if (typeof paperId !== 'string' || !PAPER_ID_PATTERN.test(paperId)) fail('paperId 格式不对')
  if (expectedPaperId && paperId !== expectedPaperId) fail('paperId 与地址不一致')
  if (document.input != null && document.input !== SEARCH_PHRASES_INPUT) fail(`input 应为 ${SEARCH_PHRASES_INPUT}`)
  for (const key of ['promptVersion', 'generator']) {
    if (typeof document[key] !== 'string' || !document[key] || document[key].length > 80) fail(`${key} 不对`)
  }
  if (document.generatedAt != null && (typeof document.generatedAt !== 'string' || Number.isNaN(Date.parse(document.generatedAt)))) fail('generatedAt 不对')
  if (document.candidateDigest != null && typeof document.candidateDigest !== 'string') fail('candidateDigest 不对')
  const groups = document.groups
  if (!groups || typeof groups !== 'object' || Array.isArray(groups)) fail('groups 应为对象')
  const entries = Object.entries(groups)
  if (entries.length > MAX_GROUPS_PER_PAPER) fail('组数过多')
  const normalized = {}
  for (const [groupId, group] of entries) {
    if (!groupId.startsWith(`group:${paperId}:`)) fail(`${groupId} 不属于这套卷`)
    if (!SEARCH_PHRASE_FAMILIES.has(group?.family)) fail(`${groupId} family 不支持`)
    if (typeof group.profileHash !== 'string' || !HASH_PATTERN.test(group.profileHash)) fail(`${groupId} profileHash 格式不对`)
    const phrases = group.phrases
    if (!Array.isArray(phrases) || phrases.length < 1 || phrases.length > MAX_KEPT) fail(`${groupId} phrases 条数不对`)
    for (const phrase of phrases) {
      // NFKC like the worker-side check, so full-width Latin letters count as English words here too.
      const normal = typeof phrase === 'string' ? phrase.normalize('NFKC') : ''
      if (!normal || normal !== phrase || !cjk.test(normal) || LATIN_WORD.test(normal) || chars(normal) > PHRASE_MAX_CHARS || separators.test(normal)) fail(`${groupId} 有不合格的短语`)
    }
    if (new Set(phrases).size !== phrases.length) fail(`${groupId} 短语重复`)
    const phrasesEn = group.phrasesEn ?? []
    if (phrasesEnIssues(phrasesEn).length) fail(`${groupId} phrasesEn 不合格`)
    const runs = group.runs ?? 1
    if (!Number.isInteger(runs) || runs < 1 || runs > SEARCH_PHRASES_RUNS) fail(`${groupId} runs 不对`)
    const written = Number(group.written)
    if (!Number.isInteger(written) || written < phrases.length || written > runs * SEARCH_PHRASES_WRITTEN) fail(`${groupId} written 不对`)
    normalized[groupId] = { family: group.family, profileHash: group.profileHash, runs, written, phrases: [...phrases], phrasesEn: [...phrasesEn] }
  }
  return {
    schemaVersion: SEARCH_PHRASES_SCHEMA_VERSION,
    promptVersion: document.promptVersion,
    input: SEARCH_PHRASES_INPUT,
    generator: document.generator,
    generatedAt: document.generatedAt ?? null,
    paperId,
    candidateDigest: document.candidateDigest ?? null,
    groups: normalized,
  }
}
