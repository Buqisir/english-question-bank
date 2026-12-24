// 语法单空题库的侧库（规格「存储、更新和接口」）。
// 题目本身不落盘：每次从当前发布版本的卷子、答案表、检索元数据和语法填空讲评（没有也能切）现切（cut.mjs，纯程序、毫秒级），
// 按文件签名缓存，卷子返修重发、新卷发布后下一次快照自动带上，旧卷不用回补切题。
// 落盘的只有预制质检结果 <root>/qc-v1.json：按指纹（空所在的那一句）记「只要本句 / 要向前带几句 / 只留在原篇」。
// 卷子返修后片段文字和答案没变的，指纹不变，质检结果照用；变了的回到待质检。删掉整个目录 = 重新质检，题目不丢。
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { publishedAssetPaths } from '../paper-canonical/visibility.mjs'
import { backgroundTurns } from '../search/backgroundTurns.mjs'
import { drainSteps, runSliced, syncLibraryScan } from '../search/libraryScan.mjs'
import { CUT_RULE_VERSION, MAX_FRAGMENT_SENTENCES, cutGrammarFillGroup } from './cut.mjs'
import { AND_JOINS, PREPOSITION_PARTNERS, fineGrammarCategory, missingFineLabel } from '../../shared/grammar-single-blank/fine.mjs'
import { shortPaperTitle } from '../../shared/paper-title/shortPaperTitle.mjs'
import { paperSourceLabel } from '../../shared/paperRegion.mjs'

export const GRAMMAR_SINGLE_BLANK_QC_SCHEMA = 'grammar-single-blank-qc-v1'
export const QC_STATUSES = Object.freeze(['ready', 'review', 'rejected'])
export const MAX_EXPAND = MAX_FRAGMENT_SENTENCES - 1
const ANALYSIS_FILE = path.join('analyses', 'grammar-fill-analysis-v1.json')
const METADATA_FILE = 'public-search-metadata-v1.json'
const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/
const FINGERPRINT_PATTERN = /^[0-9a-f]{16}$/
const CACHE_MS = 10 * 60 * 1000
const MAX_QC_ENTRIES_PER_UPLOAD = 2000

export class GrammarSingleBlankError extends Error {
  constructor(message, status = 400, code = 'GRAMMAR_SINGLE_BLANK_INVALID') {
    super(message)
    this.status = status
    this.code = code
  }
}

export const itemIdOf = fingerprint => `gsb-${fingerprint}`
export const ITEM_ID_PATTERN = /^gsb-[0-9a-f]{16}$/

/** 同一道题的多个出处：真题在前、年份新的在前。 */
export const occurrenceOrder = (a, b) => Number(b.source.real) - Number(a.source.real) || (b.source.year ?? 0) - (a.source.year ?? 0)
  || a.occurrenceId.localeCompare(b.occurrenceId)

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const filesOf = baseDir => ({
  asset: path.join(baseDir, 'paper-asset.json'),
  analysis: path.join(baseDir, ANALYSIS_FILE),
  labels: path.join(baseDir, METADATA_FILE),
  meta: path.join(baseDir, 'import-meta.json'),
})

function signature(file) {
  try {
    const stat = statSync(file)
    return `${stat.size}:${stat.mtimeMs}`
  } catch {
    return '-'
  }
}

function writeJsonAtomic(file, document) {
  mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`
  try {
    writeFileSync(temp, `${JSON.stringify(document)}\n`)
    renameSync(temp, file)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

function extraAnswersOf(value, fail) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.length > 10 || value.some(answer => typeof answer !== 'string' || !answer.trim() || answer.length > 80)) {
    fail('extraAnswers 应为最多 10 个答案')
  }
  return [...new Set(value.map(answer => answer.trim()))]
}

const oneOf = (value, allowed, fail, name) => {
  if (value === undefined || value === null) return null
  if (!allowed.includes(value)) fail(`${name} 应为 ${allowed.join(' / ')}`)
  return value
}

/** 校验一条质检结果，返回规范化副本。 */
export function validateQcEntry(fingerprint, entry) {
  const fail = message => { throw new GrammarSingleBlankError(`质检结果 ${fingerprint} 无效：${message}`) }
  if (!FINGERPRINT_PATTERN.test(fingerprint)) fail('指纹格式不对')
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) fail('不是对象')
  if (!QC_STATUSES.includes(entry.status)) fail(`status 应为 ${QC_STATUSES.join(' / ')}`)
  const expand = entry.expand ?? 0
  if (!(expand === 'passage' || (Number.isSafeInteger(expand) && expand >= 0 && expand <= MAX_EXPAND))) {
    fail(`expand 应为 0–${MAX_EXPAND} 或 passage`)
  }
  if (expand === 'passage' && entry.status === 'ready') fail('需整篇的题不能标 ready')
  const text = (value, max) => (value === undefined || value === null ? null
    : typeof value === 'string' && value.length <= max ? value : fail('文字字段太长或不是字符串'))
  const checkedBy = text(entry.checkedBy, 80)
  if (!checkedBy) fail('checkedBy 必填（做质检的模型或人）')
  return {
    status: entry.status,
    expand,
    cutRule: text(entry.cutRule, 16) ?? CUT_RULE_VERSION,
    checkedBy,
    note: text(entry.note, 300),
    // 质检加的可接受答案（另一个答案也成立）：判分时和答案表并列。
    extraAnswers: extraAnswersOf(entry.extraAnswers, fail),
    tier: text(entry.tier, 40),
    rounds: Array.isArray(entry.rounds) ? entry.rounds.slice(0, 2 * (MAX_EXPAND + 2)).map(round => ({
      stage: typeof round?.stage === 'number' || typeof round?.stage === 'string' ? round.stage : null,
      model: String(round?.model ?? '').slice(0, 80),
      answer: String(round?.answer ?? '').slice(0, 80),
      correct: Boolean(round?.correct),
      match: round?.match === 'spelling' ? 'spelling' : round?.correct ? 'exact' : null,
    })) : [],
    // 查过的其他答案，三档：equal 同样该给分（最后宽度上的已写进 extraAnswers）；edge 勉强通、不给分；no 不对。
    alternatives: Array.isArray(entry.alternatives) ? entry.alternatives.slice(0, 20).map(item => ({
      stage: typeof item?.stage === 'number' ? item.stage : null,
      model: String(item?.model ?? '').slice(0, 80),
      answer: String(item?.answer ?? '').slice(0, 80),
      verdict: oneOf(item?.verdict, ['equal', 'edge', 'no'], fail, 'alternatives.verdict'),
      reason: String(item?.reason ?? '').slice(0, 200),
      // 带上文后排除它的凭据：新加的上文里和它冲突的原词。
      ...(item?.conflict ? { conflict: String(item.conflict).slice(0, 200) } : {}),
    })) : [],
    // 细类里程序算不出、由质检标的三样（shared/grammar-single-blank/fine.mjs）。
    partner: oneOf(entry.partner, Object.keys(PREPOSITION_PARTNERS), fail, 'partner'),
    joins: oneOf(entry.joins, Object.keys(AND_JOINS), fail, 'joins'),
    position: oneOf(entry.position, ['pre', 'post'], fail, 'position'),
    at: text(entry.at, 40) ?? new Date().toISOString(),
  }
}

/** 一卷的语法填空组 → 切题输入。analysis、metadata 都可以没有；讲评新版的 answer-evidence 精确位置一并带上。 */
export function grammarFillGroupsOf(paperId, asset, analysis, metadata = null) {
  const groups = []
  const labels = new Map((metadata?.groups ?? []).filter(group => group.family === 'grammar-fill')
    .flatMap(group => group.metadata?.questions ?? []).map(question => [question.questionId, question]))
  const answerKey = asset.answerKey?.answers ?? {}
  for (const group of Object.values(asset.content?.groups ?? {})) {
    if (group?.groupType !== 'grammarFill') continue
    const groupAnalysis = analysis?.groups?.[group.groupId]
    const teaching = groupAnalysis?.teachingContent
    const evidenceByQuestion = new Map()
    for (const annotation of teaching?.annotations ?? []) {
      if (annotation?.kind !== 'answer-evidence') continue
      for (const questionId of annotation.questionIds ?? []) {
        const ranges = (annotation.sourceRanges ?? []).filter(range => range?.textId === teaching.sourceTextId)
        evidenceByQuestion.set(questionId, [...(evidenceByQuestion.get(questionId) ?? []), ...ranges])
      }
    }
    const blanks = (group.questionIds ?? []).map(questionId => {
      const question = asset.content.questions?.[questionId]
      return {
        questionId,
        blankNo: Number(question?.questionNo ?? question?.stem),
        answerKey: answerKey[questionId]?.answer ?? null,
        analysis: analysis?.blanks?.[questionId] ?? null,
        labels: labels.get(questionId) ?? null,
        evidenceRanges: evidenceByQuestion.get(questionId) ?? [],
      }
    })
    groups.push({ paperId, groupId: group.groupId, paragraphs: group.passage?.paragraphs ?? [], blanks })
  }
  return groups
}

const versionOf = (asset, analysis) => analysis?.sourceAssetVersion ?? asset.paper?.assetVersion ?? null

function sourceOf(paperId, asset, meta) {
  const paper = meta?.paper ?? {}
  const year = Number.isSafeInteger(paper.year) ? paper.year : null
  const real = typeof paper.sourceType === 'string' ? /真题|高考/.test(paper.sourceType) && !/模拟/.test(paper.sourceType) : false
  return { paperId, title: sourceTitle(paperId, asset, paper), year, real, sourceType: paper.sourceType ?? null }
}

// 卷名短形式（出处一行小字，Fable 12-10 13:08 PT）：和词条出处、听力题单、我的错题共用 shortPaperTitle
// （真题「2025 新课标 I 卷」、模拟「2026 太原二模」）。输入优先导入元数据的卷名，资产标题是占位（「source」「paper」、内部编号）
// 就不用；都没有只留年份和地区。出处里不出现内部编号（线程 B 12-10 发现）。
const PLACEHOLDER_TITLE = /^(?:source|paper|untitled|paper-asset 试卷)$/i
function sourceTitle(paperId, asset, paper) {
  const assetTitle = String(asset.paper?.title ?? '').trim()
  const usable = assetTitle && !PLACEHOLDER_TITLE.test(assetTitle) && assetTitle !== paperId && !/^paper-[\w-]+$/.test(assetTitle) ? assetTitle : ''
  const name = (typeof paper.paperName === 'string' ? paper.paperName.trim() : '') || usable
  const year = Number.isSafeInteger(paper.year) ? String(paper.year) : ''
  if (!name) return paperSourceLabel({ year: paper.year, region: paper.region }) || '试卷'
  // 「26.3…」「26届…」这类两位年份前缀去掉，换成完整年份；共用函数没给出年份的补上（「2025 100所名校联考」）。
  const short = shortPaperTitle(paperId, name).replace(/^\d{2}(?:\.\d{1,2}|\s*届)\s*/u, '')
  return year && !/(?:19|20)\d{2}/.test(short) ? `${year} ${short}` : short
}

/**
 * @param {{paperAssetsDir: string, rootDir: string, warn?: Function, now?: () => number}} options
 * getSnapshot() → { items: Map<itemId, 出处[]（按 occurrenceOrder 排好）>, byQuestion: Map<'paperId|questionId', itemId>, excluded, stats }
 * 内存索引：请求只读这份快照。发布 / 撤卷 / 返修后由 afterPublish 调 invalidate()，另外每 10 分钟按文件签名对账一次
 * （没变的卷不重切），质检结果写回时立即失效。
 */
export function createGrammarSingleBlankStore({ paperAssetsDir, rootDir, warn = console.warn, now = Date.now, runWithReader = null }) {
  const qcFile = path.join(rootDir, 'qc-v1.json')
  const papers = new Map()
  let cache = null
  let qcCache = null
  let epoch = 0
  let inflight = null
  let outdated = false // 发布之后、重建完成之前：手里的快照缺刚换版本的卷

  function readQc() {
    const key = signature(qcFile)
    if (qcCache?.key === key) return qcCache.value
    let value = new Map()
    if (existsSync(qcFile)) {
      try {
        const document = readJson(qcFile)
        if (document.schemaVersion !== GRAMMAR_SINGLE_BLANK_QC_SCHEMA) throw new Error('schemaVersion 不对')
        // cut-1 的质检没查过答案是否唯一，宽度写法也不同：不算数，当待质检。
        value = new Map(Object.entries(document.entries ?? {}).filter(([, entry]) => entry?.cutRule && entry.cutRule !== 'cut-1'))
      } catch (error) {
        warn(`[grammar-single-blank] 忽略 ${qcFile}：${error.message}`)
      }
    }
    qcCache = { key, value }
    return value
  }

  function readGroups(paperId, files, asset = readJson(files.asset)) {
    const analysis = existsSync(files.analysis) ? readJson(files.analysis) : null
    return { version: versionOf(asset, analysis),
      groups: grammarFillGroupsOf(paperId, asset, analysis, existsSync(files.labels) ? readJson(files.labels) : null) }
  }

  function cutPaper(paperId, files, qc) {
    const asset = readJson(files.asset)
    let meta = null
    try { meta = readJson(files.meta) } catch { meta = null }
    const source = sourceOf(paperId, asset, meta)
    const items = []
    const excluded = []
    const { groups, version } = readGroups(paperId, files, asset)
    for (const group of groups) {
      const first = cutGrammarFillGroup(group)
      // 质检说要带上文或只留在原篇的空，按质检结果重切这一组。
      const expand = new Map()
      for (const item of first.items) {
        const entry = qc.get(item.fingerprint)
        if (entry && entry.expand !== 0) expand.set(item.questionId, entry.expand)
      }
      const cut = expand.size ? cutGrammarFillGroup({ ...group, expand }) : first
      const baseFingerprints = new Map(first.items.map(item => [item.questionId, item.fingerprint]))
      for (const item of cut.items) {
        const fingerprint = baseFingerprints.get(item.questionId) ?? item.fingerprint
        const entry = qc.get(fingerprint)
        const answers = [...item.answers]
        for (const extra of entry?.extraAnswers ?? []) if (!answers.some(answer => answer.toLowerCase() === extra.toLowerCase())) answers.push(extra)
        items.push({
          ...item,
          answers,
          // 可接受答案不止一个（答案表本来就并列，或质检加了）：题面注明「可有多个答案」。
          multipleAnswers: answers.length > 1,
          // 题目 id 用内容指纹：返修不改这句话 id 就不变，同一篇文章被多套卷收录时是同一道题。
          // 卷 + 组 + 空号只作出处和查找入口（occurrenceId / by-question）。
          itemId: itemIdOf(fingerprint),
          occurrenceId: item.itemId,
          fingerprint,
          sourceAssetVersion: version,
          source,
          fine: fineGrammarCategory({ ...item, hint: item.stem.hint, answer: item.answers[0], qc: entry })?.key ?? null,
          qcStatus: item.contextKind === 'passage' ? (entry?.status === 'rejected' ? 'rejected' : 'passage') : entry?.status ?? 'pending',
          qc: entry ?? null,
        })
      }
      excluded.push(...cut.excluded.map(entry => ({ paperId, groupId: group.groupId, ...entry })))
    }
    return { items, excluded }
  }

  function build() {
    return drainSteps(buildSteps())
  }

  // 每卷让出一次，后台分片建（BUB-559）。
  function* buildSteps() {
    const started = now()
    const qc = readQc()
    const qcKey = qcCache?.key ?? '-'
    const items = new Map()
    const byQuestion = new Map()
    const excluded = []
    const stats = { cutRule: CUT_RULE_VERSION, papers: 0, groups: 0, occurrences: 0, items: 0, excluded: 0, invalid: 0, byQc: {}, byContext: {} }
    const seen = new Set()
    if (existsSync(paperAssetsDir)) {
      for (const entry of readdirSync(paperAssetsDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !PAPER_ID_PATTERN.test(entry.name)) continue
        yield
        const paths = publishedAssetPaths(paperAssetsDir, entry.name, { indexed: true })
        if (!paths) continue
        const files = filesOf(paths.baseDir)
        if (!existsSync(files.asset) || !(existsSync(files.analysis) || existsSync(files.labels))) continue
        seen.add(entry.name)
        const key = [paths.baseDir, qcKey, ...Object.values(files).map(signature)].join('|')
        let built = papers.get(entry.name)
        if (built?.key !== key) {
          try {
            built = { key, value: cutPaper(entry.name, files, qc) }
          } catch (error) {
            warn(`[grammar-single-blank] 忽略 ${entry.name}：${error.message}`)
            built = { key, value: null }
          }
          papers.set(entry.name, built)
        }
        if (!built.value) { stats.invalid += 1; continue }
        stats.papers += 1
        stats.groups += new Set(built.value.items.map(item => item.groupId)).size
        excluded.push(...built.value.excluded)
        for (const item of built.value.items) {
          byQuestion.set(`${item.paperId}|${item.questionId}`, item.itemId)
          if (!items.has(item.itemId)) items.set(item.itemId, [])
          items.get(item.itemId).push(item)
          stats.occurrences += 1
        }
      }
    }
    for (const paperId of papers.keys()) if (!seen.has(paperId)) papers.delete(paperId)
    for (const occurrences of items.values()) {
      occurrences.sort(occurrenceOrder)
      const [item] = occurrences
      stats.byQc[item.qcStatus] = (stats.byQc[item.qcStatus] ?? 0) + 1
      stats.byContext[item.contextKind] = (stats.byContext[item.contextKind] ?? 0) + 1
    }
    stats.items = items.size
    stats.excluded = excluded.length
    stats.excludedByReason = excluded.reduce((counts, entry) => ({ ...counts, [entry.reason]: (counts[entry.reason] ?? 0) + 1 }), {})
    stats.buildMs = Math.round(now() - started)
    return { builtAt: now(), items, byQuestion, excluded, stats }
  }

  function getSnapshot() {
    if (cache && now() - cache.builtAt <= CACHE_MS) return cache
    // 到了对账时间：旧快照先照用，后台分片重建再换。
    if (cache && runWithReader) {
      void warm()
      return cache
    }
    cache = syncLibraryScan('grammar-single-blank', build)
    return cache
  }

  function invalidate() {
    epoch += 1
    cache = null
  }

  /** 后台分片建，建好再整体换；途中又失效就接着重建（没变的卷不重切）。失败返回 null，下次再试。 */
  function warm() {
    if (!runWithReader) return Promise.resolve(null)
    inflight ??= (async () => {
      for (;;) {
        const started = epoch
        const snapshot = await runWithReader(() => runSliced(buildSteps(), {
          task: 'grammar-single-blank', isStale: () => started !== epoch,
        }))
        if (!snapshot || started !== epoch) continue
        cache = snapshot
        return cache
      }
    })().catch(error => {
      warn(`[grammar-single-blank] 后台建快照失败：${error?.message || error}`)
      return null
    }).finally(() => { inflight = null })
    return inflight
  }

  /** 发布之后：旧快照先照用（读取时按本次请求的可见性滤），后台重建再换。没人用过就不建，免得白占内存。 */
  function refresh() {
    if (!runWithReader || !cache) { invalidate(); return Promise.resolve(null) }
    epoch += 1
    outdated = true
    return warm().then(snapshot => {
      outdated = false
      if (!snapshot) cache = null // 重建失败就不再用旧快照，下个请求重建
      return snapshot
    })
  }

  /** 旧快照正在被换掉：按题号没取到的题，可能只是所属的卷刚换了版本。 */
  const isRefreshing = () => outdated && inflight !== null

  /** 等发布后的那次重建结束，最多 maxMs；没在重建就立刻返回。 */
  async function settled(maxMs = Infinity) {
    if (!isRefreshing()) return
    backgroundTurns.hurry('grammar-single-blank') // 有请求在等：下一片就轮到它
    if (maxMs === Infinity) { await inflight; return }
    let timer
    await Promise.race([inflight, new Promise(resolve => { timer = setTimeout(resolve, maxMs) })])
    clearTimeout(timer)
  }

  /** 按指纹合并写入质检结果（导题账号或 Owner）。同一指纹后写的覆盖先写的。 */
  function writeQc(document) {
    if (document?.schemaVersion !== GRAMMAR_SINGLE_BLANK_QC_SCHEMA) throw new GrammarSingleBlankError(`schemaVersion 应为 ${GRAMMAR_SINGLE_BLANK_QC_SCHEMA}`)
    const entries = Object.entries(document.entries ?? {})
    if (!entries.length || entries.length > MAX_QC_ENTRIES_PER_UPLOAD) throw new GrammarSingleBlankError(`一次传 1 到 ${MAX_QC_ENTRIES_PER_UPLOAD} 条`)
    const normalized = entries.map(([fingerprint, entry]) => [fingerprint, validateQcEntry(fingerprint, entry)])
    const merged = new Map(readQc())
    for (const [fingerprint, entry] of normalized) merged.set(fingerprint, entry)
    writeJsonAtomic(qcFile, { schemaVersion: GRAMMAR_SINGLE_BLANK_QC_SCHEMA, entries: Object.fromEntries(merged) })
    qcCache = null
    // 旧快照先照用，后台分片重建再换：下一个请求不用一口气重切全库。
    void refresh()
    return { written: normalized.length, stored: merged.size }
  }

  /**
   * 给质检工具的待做清单：每道题只给本句，以及向前多带 1..MAX_EXPAND 句的片段（到头或超长就停），
   * 外加答案（只给导题账号和 Owner）。onlyPending=false 时连已质检的也给（规则改版后重做）。
   */
  function qcQueue(options) {
    return drainSteps(qcQueueSteps(options))
  }

  /** 同一份清单，在请求里分片做：清单要逐卷读文件、逐题重切，冷的时候一口气做完要 2.5 秒（12-23）。 */
  const buildQcQueue = options => runSliced(qcQueueSteps(options), { task: 'grammar-qc-queue', urgent: true })

  function* qcQueueSteps({ onlyPending = true, limit = 500, snapshot = getSnapshot() } = {}) {
    const out = []
    // 一次清单里每卷只读一遍文件（同一卷的十个空共用）。
    const groupsByPaper = new Map()
    const versions = new Map()
    const stagesByGroup = new Map()
    const groupsOf = paperId => {
      if (!groupsByPaper.has(paperId)) {
        let groups = null
        try {
          const paths = publishedAssetPaths(paperAssetsDir, paperId, { indexed: true })
          if (paths) {
            const read = readGroups(paperId, filesOf(paths.baseDir))
            versions.set(paperId, read.version)
            groups = read.groups
          }
        } catch {
          groups = null
        }
        groupsByPaper.set(paperId, groups)
      }
      return groupsByPaper.get(paperId)
    }
    for (const [item] of snapshot.items.values()) {
      if (out.length >= limit) break
      if (onlyPending && item.qc) continue
      yield item.paperId
      // 卷这会儿读不到（撤掉了、文件出错）：这次不进清单，免得质检工具把空宽度当成「需整篇」写死。
      const group = groupsOf(item.paperId)?.find(entry => entry.groupId === item.groupId)
      if (!group) continue
      // 分片途中这套卷换了版本：快照里的旧指纹不能配新版切出的题面，留给下一次清单。
      if (versions.get(item.paperId) !== item.sourceAssetVersion) continue
      if (!stagesByGroup.has(group)) stagesByGroup.set(group, stagesOf(group))
      out.push({ fingerprint: item.fingerprint, itemId: item.itemId, facetKey: item.facetKey, route: item.route, fine: item.fine,
        needs: missingFineLabel({ ...item, hint: item.stem.hint }), answers: item.answers, stages: stagesByGroup.get(group).get(item.questionId) ?? [] })
    }
    return { cutRule: CUT_RULE_VERSION, total: snapshot.items.size, items: out }
  }

  /** 一组每个空的可用宽度：整组每个宽度只切一遍。 */
  function stagesOf(group) {
    const stages = new Map()
    for (let expand = 0; expand <= MAX_EXPAND; expand += 1) {
      const { items } = cutGrammarFillGroup({ ...group, expand: new Map(group.blanks.map(blank => [blank.questionId, expand])) })
      for (const item of items) {
        const found = stages.get(item.questionId) ?? []
        // 到了篇首（句数没增加）或超长就停。
        if (found.length !== expand || item.contextKind === 'passage' || item.sentenceCount !== expand + 1) continue
        stages.set(item.questionId, [...found, { expand, stem: item.stem, sentenceCount: item.sentenceCount, contextKind: item.contextKind }])
      }
    }
    return stages
  }

  // One paper's blanks, whichever paper the shared item is listed under (import done sheet, BUB-626).
  function paperQc(paperId) {
    const { byQuestion, items, excluded } = getSnapshot()
    const own = [...byQuestion].filter(([key]) => key.startsWith(`${paperId}|`))
    return { paperId, questions: own.length, excluded: excluded.filter(entry => entry.paperId === paperId).length,
      pending: own.filter(([, itemId]) => !items.get(itemId)?.[0]?.qc).map(([key]) => key.slice(paperId.length + 1)) }
  }

  const isWarm = () => cache !== null
  // 请求进门前等它建好（libraryScan.mjs awaitLibraryIndexes）。没有后台读者（测试、脚本）时没有这一项。
  const libraryIndex = runWithReader ? { isWarm, build: () => warm().then(snapshot => { if (!snapshot) throw new Error('build failed') }), task: 'grammar-single-blank' } : null

  return { paperQc, getSnapshot, invalidate, isWarm, isRefreshing, libraryIndex, refresh, settled, warm, writeQc, qcQueue, buildQcQueue }
}
