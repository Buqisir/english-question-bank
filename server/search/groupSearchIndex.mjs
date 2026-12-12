// 找题检索第一期：服务器词面索引的快照和检索接口（BUB-502）。
//
// 快照按已入索引的发布版本建（publishedAssetPaths indexed，含软发布），每组一条文档：
//   画像   中文大意 + 话题 + 体裁（public-search-metadata + paragraph-summaries；应用文用 gist）
//   搜法   searchPhraseStore 的快照（画像哈希对不上的组已被它当作没有）
//   关键词 metadata.keywords（导题时写的，生产很少）
//   原文   canonical/canonical-question-groups-v1.json 里该组 content 的正文段落：只取段落里的文字，
//          空位（blank_ref）不填，题目、选项、答案（questionRefs / variant）一律不读。
//          应用文的正文段落是中文题目要求，进 prompt 字段。
// 请求按读者过滤：paperHidden / groupHidden（会员只见公开卷，staff 另见软发布）。
//
// 生产卷目录只有 versions/<v>/，当前版本要从库里的发布记录读：快照只在有发布读者时缓存
// （后台走 runWithReader 自开的只读读者）。请求里从不当场建索引：没建好就回 warming，
// 页面退回浏览器检索；建索引分片进行，每片不超过 buildSliceMs 就让出事件循环。
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { buildProfileText, groupSummaryText } from '../../shared/similar/profile.mjs'
import { hasPublicationRequest, groupHidden, paperHidden, publishedAssetPaths } from '../paper-canonical/visibility.mjs'
import { defineRoute } from '../router/index.mjs'
import { enterBackgroundStage } from '../observability.mjs'
import { LEXICAL_SEARCH_VERSION, MAX_HITS, buildLexicalIndexSteps, searchLexicalIndex } from './groupLexicalSearch.mjs'

const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/i
const CANONICAL_GROUPS_FILE = 'canonical/canonical-question-groups-v1.json'
export const GROUP_SEARCH_BUILD_SLICE_MS = 8
export const GROUP_SEARCH_QUERY_MAX_CHARS = 200
const MAX_STALE_RETRIES = 3

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** 一组 canonical content 的正文文字：只走段落（含分栏、列表）里的文字节点。 */
export function canonicalPassageText(content) {
  const out = []
  const visit = blocks => {
    for (const block of Array.isArray(blocks) ? blocks : []) {
      if (!block || typeof block !== 'object') continue
      if (Array.isArray(block.inlines)) {
        out.push(block.inlines.filter(inline => inline?.kind === 'text' && typeof inline.text === 'string').map(inline => inline.text).join(''))
      }
      if (Array.isArray(block.blocks)) visit(block.blocks)
      if (Array.isArray(block.columns)) for (const column of block.columns) visit(column?.blocks)
      if (Array.isArray(block.items)) for (const item of block.items) visit(item?.blocks)
    }
  }
  visit(content?.blocks)
  return out.join('\n')
}

function passageTextsOf(baseDir) {
  const file = path.join(baseDir, CANONICAL_GROUPS_FILE)
  if (!existsSync(file)) return new Map()
  return new Map((readJson(file).groups || [])
    .map(group => [String(group?.identity?.groupId || ''), canonicalPassageText(group?.content)]))
}

const yearOf = paperId => Number(String(paperId).match(/(?:^|[^0-9])(20\d{2})(?![0-9])/)?.[1]) || null
const slotOf = groupId => String(groupId).match(/:reading-([a-d])$/i)?.[1]?.toUpperCase() || null

/**
 * 一卷的检索文档（纯函数，测试直接用）。
 * @returns {import('./groupLexicalSearch.mjs').LexicalDocument[]}
 */
export function paperSearchDocuments({ paperId, publicSearchMetadata, paragraphSummaries, passageTexts = new Map(), phraseGroups = new Map(), paperYear = null }) {
  // 年份和卡片一致：用导题元数据里的年份（库里 sources.year 也从它来）；卷号里的年份常是届别（2026 届的卷 2025 年考）。
  const year = Number.isInteger(paperYear) ? paperYear : yearOf(paperId)
  const summaries = new Map((paragraphSummaries?.groups || []).map(group => [String(group?.groupId || ''), groupSummaryText(group)]))
  const documents = []
  for (const group of publicSearchMetadata?.groups || []) {
    const groupId = String(group?.groupId || '')
    if (!groupId || !group.family || group.family === 'listening') continue
    const topicLabels = Array.isArray(group.topicLabels) ? group.topicLabels : []
    const genre = typeof group.genre === 'string' && group.genre.trim() ? group.genre.trim() : null
    const summary = summaries.get(groupId) || (typeof group.gist === 'string' ? group.gist : '')
    const profile = buildProfileText({ summary, topicLabels, genre: genre || '' })
      || buildProfileText({ summary: '-', topicLabels, genre: genre || '' })?.slice(2) || ''
    const phrases = phraseGroups.get(groupId)
    const passage = passageTexts.get(groupId) || ''
    const writingPrompt = group.family === 'application-writing'
    documents.push({
      groupId, paperId, family: group.family, genre, year, slot: slotOf(groupId),
      realExam: /^paper-gaokao-/.test(paperId),
      profile,
      phrases: phrases?.phrases || [],
      phrasesEn: phrases?.phrasesEn || [],
      keywords: Array.isArray(group.keywords) ? group.keywords.filter(keyword => typeof keyword === 'string') : [],
      prompt: writingPrompt ? passage : '',
      english: writingPrompt ? '' : passage,
    })
  }
  return documents
}

/**
 * @param {{paperAssetsDir: string, searchPhraseStore?: {getSnapshot: Function}|null, runWithReader?: Function|null,
 *   warn?: Function, buildSliceMs?: number, rewarmQuietMs?: number, now?: Function}} options
 */
export function createGroupSearchIndexStore({
  paperAssetsDir, searchPhraseStore = null, runWithReader = null, warn = console.warn,
  buildSliceMs = GROUP_SEARCH_BUILD_SLICE_MS, rewarmQuietMs = 30_000, now = () => performance.now(),
}) {
  let cache = null
  // rewarm 之后旧快照照常答，新快照建好再换（BUB-502 验收 E）：可见性每次请求现查，旧索引不会多给。
  let stale = false
  // 过期快照的自动重排最多连续 MAX_STALE_RETRIES 次没缓存上（没有发布读者等），之后等下一次 rewarm。
  let staleRetries = 0
  let epoch = 0
  let inflight = null
  let warmTimer = null
  let lastBuild = null

  // 每一步 yield 一个名字（刚做完的是哪段），最长一步记进建好日志，loop-stall 好对上。
  function* buildSteps() {
    const stats = { papers: 0, groups: 0, papersWithoutMetadata: 0, groupsWithPhrases: 0, groupsWithPassage: 0, invalidPapers: 0 }
    // 搜法快照自己会在没有读者时不缓存；这里总在读者上下文里调。冷建要读全库，所以逐卷分步建（生产冷建一整片 419 ms）。
    const phraseSnapshot = !searchPhraseStore ? null
      : searchPhraseStore.snapshotSteps ? yield* searchPhraseStore.snapshotSteps() : searchPhraseStore.getSnapshot()
    const phraseGroups = phraseSnapshot ? phraseSnapshot.groups : new Map()
    yield 'search-phrases'
    const documents = []
    if (existsSync(paperAssetsDir)) {
      for (const entry of readdirSync(paperAssetsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isDirectory() || !PAPER_ID_PATTERN.test(entry.name)) continue
        loadPaper(entry.name, { phraseGroups, stats, documents })
        yield `paper:${entry.name}`
      }
    }
    stats.groups = documents.length
    const index = yield* buildLexicalIndexSteps(documents)
    return { version: LEXICAL_SEARCH_VERSION, index, stats }
  }

  function loadPaper(paperId, { phraseGroups, stats, documents }) {
    const paths = publishedAssetPaths(paperAssetsDir, paperId, { indexed: true })
    if (!paths || !existsSync(paths.assetPath)) return
    const metadataPath = path.join(paths.baseDir, 'public-search-metadata-v1.json')
    if (!existsSync(metadataPath)) { stats.papersWithoutMetadata += 1; return }
    try {
      const summariesPath = path.join(paths.baseDir, 'paragraph-summaries-v1.json')
      const importMetaPath = path.join(paths.baseDir, 'import-meta.json')
      let paperYear = null
      try { paperYear = existsSync(importMetaPath) ? Number(readJson(importMetaPath)?.paper?.year) || null : null } catch { paperYear = null }
      const paperDocuments = paperSearchDocuments({
        paperId,
        publicSearchMetadata: readJson(metadataPath),
        paragraphSummaries: existsSync(summariesPath) ? readJson(summariesPath) : null,
        passageTexts: passageTextsOf(paths.baseDir),
        phraseGroups,
        paperYear,
      })
      stats.papers += 1
      for (const document of paperDocuments) {
        if (document.phrases.length) stats.groupsWithPhrases += 1
        if (document.english || document.prompt) stats.groupsWithPassage += 1
        documents.push(document)
      }
    } catch (error) {
      stats.invalidPapers += 1
      warn(`[group-search] 忽略 ${paperId}：${error.message}`)
    }
  }

  async function buildSliced(isStale) {
    const steps = buildSteps()
    const started = now()
    let sliceStart = started
    let longestSlice = 0
    let longestStep = { ms: 0, label: '' }
    const leaveStage = enterBackgroundStage('group-search')
    try {
      for (;;) {
        if (isStale()) {
          steps.return()
          return null
        }
        const stepStart = now()
        const step = steps.next()
        const stepMs = now() - stepStart
        if (stepMs > longestStep.ms) longestStep = { ms: stepMs, label: step.done ? 'index' : String(step.value ?? 'index') }
        if (step.done) {
          longestSlice = Math.max(longestSlice, now() - sliceStart)
          lastBuild = {
            ms: Math.round(now() - started), longestSliceMs: Math.round(longestSlice),
            longestStepMs: Math.round(longestStep.ms), longestStepLabel: longestStep.label,
          }
          return step.value
        }
        if (now() - sliceStart >= buildSliceMs) {
          longestSlice = Math.max(longestSlice, now() - sliceStart)
          await yieldToEventLoop()
          sliceStart = now()
        }
      }
    } finally {
      leaveStage()
    }
  }

  /** 后台建（启动预热、发布后重建）：在 runWithReader 自己的读者里，替换定时器继承的请求上下文。 */
  function buildInBackground() {
    if (cache !== null && !stale) return Promise.resolve(cache)
    if (!runWithReader) return Promise.resolve(null)
    inflight ??= runWithReader(async () => {
      for (let attempt = 0; ; attempt += 1) {
        const started = epoch
        const snapshot = await buildSliced(() => attempt < 2 && started !== epoch)
        if (cache !== null && !stale) return cache
        if (snapshot === null) continue
        if (started !== epoch) return snapshot
        if (!hasPublicationRequest()) {
          warn('[group-search] 没有发布记录读者，这次索引不缓存')
          return snapshot
        }
        cache = snapshot
        stale = false
        staleRetries = 0
        warn(`[group-search] 已建索引：${snapshot.stats.papers} 卷 ${snapshot.stats.groups} 组，搜法 ${snapshot.stats.groupsWithPhrases} 组，`
          + `用时 ${lastBuild?.ms} ms，最长一片 ${lastBuild?.longestSliceMs} ms（最长一步 ${lastBuild?.longestStepMs} ms：${lastBuild?.longestStepLabel}）`)
        return cache
      }
    }).finally(() => {
      inflight = null
      // 建的途中又来了变化（这次没缓存）：旧快照还过期着，再排一次。
      // 这一轮没缓存上（没有读者、建的时候出错、途中又有变化）都算一次。
      if (stale) {
        staleRetries += 1
        if (staleRetries < MAX_STALE_RETRIES) warm({ delayMs: rewarmQuietMs })
      }
    })
    return inflight
  }

  /** 丢掉快照，下一次请求回 warming（测试和硬重置用）。 */
  function invalidate() {
    epoch += 1
    cache = null
    stale = false
    if (warmTimer) { clearTimeout(warmTimer); warmTimer = null }
  }

  /**
   * 发布、上传搜法之后：旧快照标成过期但继续答，安静 rewarmQuietMs 后在后台重建，建好再换
   * （连续变化只建一次；软发布批量、逐卷上传搜法时检索不停）。
   */
  function rewarm() {
    epoch += 1
    staleRetries = 0
    if (cache !== null) stale = true
    if (warmTimer) { clearTimeout(warmTimer); warmTimer = null }
    warm({ delayMs: rewarmQuietMs })
  }

  function warm({ delayMs = 0 } = {}) {
    if ((cache !== null && !stale) || warmTimer || !runWithReader) return
    warmTimer = setTimeout(() => {
      warmTimer = null
      buildInBackground().catch(error => warn(`[group-search] 建索引失败：${error?.message || error}`))
    }, delayMs)
    warmTimer.unref?.()
  }

  /**
   * 请求里检索。索引没建好时不当场建（会卡住事件循环），返回 null 并在后台开始建。
   * @param {string} query
   * @param {{limit?: number}} [options]
   */
  function search(query, { limit = MAX_HITS } = {}) {
    if (cache === null) {
      warm()
      return null
    }
    const hiddenPapers = new Map()
    const visible = document => {
      if (!hiddenPapers.has(document.paperId)) hiddenPapers.set(document.paperId, Boolean(paperHidden(document.paperId)))
      return !hiddenPapers.get(document.paperId)
    }
    const result = searchLexicalIndex(cache.index, query, { limit, visible })
    return { ...result, hits: result.hits.filter(hit => !groupHidden(hit.groupId)) }
  }

  return { buildInBackground, invalidate, rewarm, warm, search, isWarm: () => cache !== null, isStale: () => stale, lastBuild: () => lastBuild }
}

// ---------------------------------------------------------------------------
// GET /api/search/groups?q=…&limit=… —— 找题页的检索。登录后可用；每个账号每分钟有上限。
// 只回题组号、命中字段、命中的查询词段和放宽了哪些条件，不回正文、搜法原文和分数以外的内容。

export function createGroupSearchRateLimiter({ perMinute = 60, now = () => Date.now() } = {}) {
  const windows = new Map()
  return key => {
    const minute = Math.floor(now() / 60_000)
    const entry = windows.get(key)
    if (!entry || entry.minute !== minute) {
      if (windows.size > 10_000) windows.clear()
      windows.set(key, { minute, count: 1 })
      return true
    }
    entry.count += 1
    return entry.count <= perMinute
  }
}

async function handleSearch({ response, url, context }) {
  const store = context.groupSearchIndex
  const session = context.session || null
  if (!store) {
    context.sendJson(response, 404, { error: '找题检索没有开启' })
    return
  }
  const query = String(url?.searchParams?.get('q') || '').trim()
  if (!query) {
    context.sendJson(response, 400, { error: '要有查询词' })
    return
  }
  if (query.length > GROUP_SEARCH_QUERY_MAX_CHARS) {
    context.sendJson(response, 400, { error: `查询词太长了，最多 ${GROUP_SEARCH_QUERY_MAX_CHARS} 个字` })
    return
  }
  let userId = null
  try { userId = context.resolveDataUserId?.(context) || session?.userId || null } catch { userId = session?.userId || null }
  const rateKey = userId ? `user:${userId}` : 'anonymous'
  if (context.groupSearchRateLimiter && !context.groupSearchRateLimiter(rateKey)) {
    context.sendJson(response, 429, { error: '搜得太频繁了，请稍后再试。' })
    return
  }
  const limit = Math.max(1, Math.min(MAX_HITS, Number(url.searchParams.get('limit')) || MAX_HITS))
  const started = performance.now()
  const result = store.search(query, { limit })
  const ms = Math.round((performance.now() - started) * 10) / 10
  if (result === null) {
    context.logEvent?.('group_search', { warming: true, queryLength: query.length })
    context.sendJson(response, 503, { warming: true, error: '检索索引还在准备，请稍后再试。' })
    return
  }
  const { parsed, relaxed, hits } = result
  response.setHeader?.('Cache-Control', 'private, no-store')
  // 不记查询原文（规划线程定，零结果要不要记原文之后问 Owner）。
  context.logEvent?.('group_search', {
    queryLength: query.length, hits: hits.length, relaxed: relaxed.join(',') || undefined,
    unsupported: parsed.unsupported || undefined, ms,
  })
  context.sendJson(response, 200, {
    version: LEXICAL_SEARCH_VERSION,
    parsed: {
      family: parsed.family, genre: parsed.genre, year: parsed.year, sectionLetters: parsed.sectionLetters,
      unsupported: parsed.unsupported, text: parsed.text,
    },
    relaxed,
    hits: hits.map(hit => ({ groupId: hit.groupId, matchedFields: hit.matchedFields, matchedSegments: hit.matchedSegments })),
  })
}

export function createGroupSearchRoutes() {
  return [defineRoute('GET', /^\/api\/search\/groups$/, handleSearch)]
}
