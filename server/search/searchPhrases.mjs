// 导题时写的「可能的搜法」侧库（BUB-382）：上传、存放、按画像校验后读出。
//
// 服务器不跑模型。每卷一个 <paperId>.json，存在搜法侧库目录（默认在相似向量目录下的
// search-phrases/，跟着它进每日 R2 备份；QUESTION_BANK_SEARCH_PHRASES_ROOT 可改）。
// 读的时候用已发布版本的大意、话题、体裁重算画像哈希，对不上的组当作没有：
// 返修改了大意或话题而搜法还没补，只会少几条搜法，不会拿旧搜法去配新内容。
//
// 可见性：快照按已入索引的发布版本建（publishedAssetPaths indexed），和相似向量一样；
// 按请求账号过滤（软发布只给 staff）由找题检索在用快照时做。
// 生产卷目录只有 versions/<v>/，当前版本要从库里的发布记录读：快照只在有发布读者时
// （请求里，或 runWithReader 自开的只读读者）才缓存；没有读者建出来的只认旧 latest/ 布局，
// 可能是空的，绝不缓存。
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { hasPublicationRequest, publishedAssetPaths } from '../paper-canonical/visibility.mjs'
import { runSliced, syncLibraryScan } from './libraryScan.mjs'
import { publicErrorMessage } from '../publicError.mjs'
import { defineRoute } from '../router/index.mjs'
import {
  SearchPhrasesError, buildPhraseProfiles, validateSearchPhrasesDocument,
} from '../../shared/search-phrases/searchPhrases.mjs'

export { SearchPhrasesError }

const PAPER_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/i

/** 待补清单和每日体检里搜法这一类的名字（相似向量是 passage）。 */
export const SEARCH_PHRASES_KIND = 'search-phrases'
export const SEARCH_PHRASES_PENDING_LIMIT = 200

const pendingKey = item => `${item.paperId}\u0000${item.groupId}`

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

/**
 * @param {{paperAssetsDir: string, phrasesDir: string, warn?: Function, runWithReader?: Function}} options
 *   runWithReader(fn): 在自己的发布读者上下文里跑 fn（staff 身份、自开只读库，用完关）。请求之外
 *   （后台、体检）要读快照就走 readSnapshot()，它靠这个读者。
 * getSnapshot() → { generation, groups: Map<groupId, {paperId, family, phrases, phrasesEn, runs, promptVersion}>, stats }
 *   在请求里建并缓存；没有发布读者时照建但不缓存。
 * readSnapshot() → Promise<snapshot>：请求里直接用 getSnapshot；请求外用 runWithReader；两者都没有就报错。
 */
export function createSearchPhraseStore({ paperAssetsDir, phrasesDir, warn = console.warn, runWithReader = null, onWrite = null }) {
  let cache = null
  let generation = 0

  // 失效计数：分片建到一半被 invalidate（新上传）时，建好的这份不缓存。
  let epoch = 0

  /** 分步建快照：每卷 yield 一次卷名（找题检索在后台分片建索引时借它让出事件循环，BUB-502）。 */
  function* buildSteps() {
    const groups = new Map()
    const stats = {
      papers: 0, papersWithPhrases: 0, groups: 0, stale: 0, missing: 0, invalidFiles: 0,
      papersPending: 0, papersWithoutProfileSources: 0, orphanFiles: 0,
    }
    // 待补清单（BUB-384 的 kind 维度）：缺搜法或画像变了的组。只有画像文本（中文大意、话题、体裁）
    // 和哈希，不带题面和答案。hasKeywords = 导题时写的 6–8 个关键词在不在（只给个布尔）。
    const pending = []
    const publishedPaperIds = new Set()
    if (existsSync(paperAssetsDir)) {
      for (const entry of readdirSync(paperAssetsDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !PAPER_ID_PATTERN.test(entry.name)) continue
        const paths = publishedAssetPaths(paperAssetsDir, entry.name, { indexed: true })
        if (!paths || !existsSync(paths.assetPath)) continue
        publishedPaperIds.add(entry.name)
        const summariesPath = path.join(paths.baseDir, 'paragraph-summaries-v1.json')
        const metadataPath = path.join(paths.baseDir, 'public-search-metadata-v1.json')
        if (!existsSync(metadataPath)) { stats.papersWithoutProfileSources += 1; continue }
        stats.papers += 1
        try {
          const publicSearchMetadata = readJson(metadataPath)
          // The directory name passed PAPER_ID_PATTERN; the metadata's own id is not trusted for a file name.
          const paperId = entry.name
          const paragraphSummaries = existsSync(summariesPath) ? readJson(summariesPath) : null
          const profiles = buildPhraseProfiles({ paragraphSummaries, publicSearchMetadata })
          if (profiles.size === 0) continue
          const file = path.join(phrasesDir, `${paperId}.json`)
          let stored = null
          if (existsSync(file)) {
            try { stored = validateSearchPhrasesDocument(readJson(file), paperId) } catch (error) {
              stats.invalidFiles += 1
              warn(`[search-phrases] 忽略 ${file}：${error.message}`)
            }
          }
          let used = 0
          let keywordGroups = null
          const pendingBefore = pending.length
          for (const [groupId, profile] of profiles) {
            const entry = stored?.groups[groupId]
            if (!entry || entry.profileHash !== profile.profileHash) {
              const reason = entry ? 'stale' : 'missing'
              stats[reason] += 1
              keywordGroups ??= new Set((publicSearchMetadata.groups || [])
                .filter(group => Array.isArray(group?.keywords) && group.keywords.length > 0).map(group => String(group.groupId)))
              pending.push({ kind: SEARCH_PHRASES_KIND, paperId, groupId, family: profile.family, reason,
                profileText: profile.profileText, profileHash: profile.profileHash, hasKeywords: keywordGroups.has(groupId) })
              continue
            }
            groups.set(groupId, { paperId, family: profile.family, phrases: entry.phrases, phrasesEn: entry.phrasesEn, runs: entry.runs, promptVersion: stored.promptVersion })
            used += 1
          }
          if (used) stats.papersWithPhrases += 1
          if (pending.length > pendingBefore) stats.papersPending += 1
        } catch (error) {
          warn(`[search-phrases] 忽略 ${entry.name}：${error.message}`)
        }
        yield `search-phrases:${entry.name}`
      }
    }
    if (existsSync(phrasesDir)) {
      for (const name of readdirSync(phrasesDir)) {
        if (name.endsWith('.json') && !publishedPaperIds.has(name.slice(0, -5))) stats.orphanFiles += 1
      }
    }
    pending.sort((a, b) => pendingKey(a) < pendingKey(b) ? -1 : pendingKey(a) > pendingKey(b) ? 1 : 0)
    stats.groups = groups.size
    generation += 1
    return { generation, groups, stats, pending }
  }

  function build() {
    const steps = buildSteps()
    for (;;) {
      const step = steps.next()
      if (step.done) return step.value
    }
  }

  let warnedNoReader = false
  function adopt(snapshot) {
    if (!hasPublicationRequest()) {
      if (!warnedNoReader) {
        warnedNoReader = true
        warn('[search-phrases] 没有发布记录读者，这次快照不缓存（只认旧的 latest/ 布局）')
      }
      return snapshot
    }
    cache = snapshot
    if (cache.stats.stale || cache.stats.invalidFiles) {
      warn(`[search-phrases] 已加载 ${cache.stats.groups} 组；过期 ${cache.stats.stale}，缺失 ${cache.stats.missing}，坏文件 ${cache.stats.invalidFiles}`)
    }
    return cache
  }

  function getSnapshot() {
    if (cache !== null) return cache
    return adopt(syncLibraryScan('search-phrases', build))
  }

  /**
   * getSnapshot 的分步版：在调用方的发布读者里逐卷 yield，建完和 getSnapshot 一样缓存。
   * 建的途中有新上传（invalidate）就只返回这份、不缓存，下次再建。
   */
  function* snapshotSteps() {
    if (cache !== null) return cache
    const started = epoch
    const snapshot = yield* buildSteps()
    if (cache !== null) return cache
    if (started !== epoch) return snapshot
    return adopt(snapshot)
  }

  // 后台（体检、定时器）一律走自己的读者：定时器里 hasPublicationRequest() 可能继承了
  // 已经结束的请求上下文（库已关），所以有 runWithReader 就不用请求分支。
  // urgent：有请求在等，插到队列前面。
  async function readSnapshot({ urgent = false } = {}) {
    if (cache !== null) return cache
    if (runWithReader) return runWithReader(() => runSliced(snapshotSteps(), { task: 'search-phrases', urgent }))
    if (hasPublicationRequest()) return getSnapshot()
    throw new Error('[search-phrases] 请求之外读快照要传 runWithReader')
  }

  function invalidate() {
    cache = null
    epoch += 1
  }

  /**
   * 原子写入一卷上传的搜法。不要求这卷已发布（送审后、发布前就会上传）。
   * merge: 上传里没有的组沿用已存的（只补待补的几组时用：回补、返修后补写）；已存文件坏了就整份换掉。
   * 顶层 promptVersion / generator 取这次上传的（目前只有一个提示词版本）；返修删掉的组留在文件里，
   * 读的时候按 no-profile 忽略，不影响检索。
   */
  function writePaperPhrases(paperId, document, { merge = false } = {}) {
    if (!PAPER_ID_PATTERN.test(String(paperId || ''))) throw new SearchPhrasesError('paperId 格式不对')
    let normalized = validateSearchPhrasesDocument(document, paperId)
    mkdirSync(phrasesDir, { recursive: true })
    const file = path.join(phrasesDir, `${paperId}.json`)
    if (merge && existsSync(file)) {
      let stored = null
      try { stored = validateSearchPhrasesDocument(readJson(file), paperId) } catch { stored = null }
      if (stored) {
        const groups = { ...stored.groups, ...normalized.groups }
        normalized = validateSearchPhrasesDocument({ ...normalized, groups }, paperId)
      }
    }
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`
    try {
      writeFileSync(temp, `${JSON.stringify(normalized)}\n`)
      renameSync(temp, file)
    } catch (error) {
      rmSync(temp, { force: true })
      throw error
    }
    invalidate()
    // 找题检索的词面索引收搜法，上传后让它安静一阵再重建（BUB-502）。
    try { onWrite?.(paperId) } catch (error) { warn(`[search-phrases] onWrite 失败：${error?.message || error}`) }
    return { paperId, groups: Object.keys(normalized.groups).length, promptVersion: normalized.promptVersion }
  }

  /**
   * 一卷存着的搜法和各组现状（读回核对用，只读）：fresh = 画像对得上，stale = 画像变了，
   * missing = 有画像没搜法。这卷没有已入索引的发布版本时 groups 状态都按 unpublished。
   */
  function readPaperPhrases(paperId) {
    if (!PAPER_ID_PATTERN.test(String(paperId || ''))) throw new SearchPhrasesError('paperId 格式不对')
    const file = path.join(phrasesDir, `${paperId}.json`)
    if (!existsSync(file)) throw new SearchPhrasesError('这卷还没有搜法', 404)
    let stored
    try { stored = validateSearchPhrasesDocument(readJson(file), paperId) } catch (error) {
      // A stored file that no longer passes the checks is a server-side state, not a bad request.
      throw new SearchPhrasesError(`存着的搜法文件过不了校验，要重传：${error.message}`, 409)
    }
    const paths = publishedAssetPaths(paperAssetsDir, paperId, { indexed: true })
    const metadataPath = paths ? path.join(paths.baseDir, 'public-search-metadata-v1.json') : null
    const summariesPath = paths ? path.join(paths.baseDir, 'paragraph-summaries-v1.json') : null
    const profiles = metadataPath && existsSync(metadataPath)
      ? buildPhraseProfiles({ paragraphSummaries: existsSync(summariesPath) ? readJson(summariesPath) : null, publicSearchMetadata: readJson(metadataPath) })
      : null
    const groups = {}
    for (const [groupId, group] of Object.entries(stored.groups)) {
      const profile = profiles?.get(groupId)
      groups[groupId] = { family: group.family, runs: group.runs, phrases: group.phrases.length, phrasesEn: group.phrasesEn.length,
        profileHash: group.profileHash, status: !profiles ? 'unpublished' : !profile ? 'no-profile' : profile.profileHash === group.profileHash ? 'fresh' : 'stale' }
    }
    const missing = profiles ? [...profiles.keys()].filter((groupId) => !stored.groups[groupId]) : []
    return { paperId, promptVersion: stored.promptVersion, generator: stored.generator, generatedAt: stored.generatedAt, groups, missing }
  }

  return { getSnapshot, snapshotSteps, readSnapshot, invalidate, writePaperPhrases, readPaperPhrases }
}

/**
 * 搜法待补清单的一页（从快照里现成的列表读，不扫盘）。按 paperId、groupId 排好；cursor 是上一页
 * nextCursor（最后一条的 paperId + groupId），中间有卷补好或变了也不会跳过、重复别的组。
 * 指定 paperId 时一次给完这卷。
 */
export function listPendingSearchPhrases(snapshot, { paperId = null, cursor = null, limit = SEARCH_PHRASES_PENDING_LIMIT } = {}) {
  if (paperId != null && !PAPER_ID_PATTERN.test(String(paperId))) throw new SearchPhrasesError('paperId 格式不对')
  let after = null
  if (cursor != null && cursor !== '') {
    let decoded = null
    try { decoded = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8')) } catch { decoded = null }
    if (!Array.isArray(decoded) || decoded.length !== 2 || !decoded.every(part => typeof part === 'string')) throw new SearchPhrasesError('cursor 不对')
    after = pendingKey({ paperId: decoded[0], groupId: decoded[1] })
  }
  const size = Math.min(SEARCH_PHRASES_PENDING_LIMIT, Math.max(1, Number.parseInt(limit, 10) || SEARCH_PHRASES_PENDING_LIMIT))
  const all = (snapshot?.pending || []).filter(item => paperId == null || item.paperId === paperId)
  const rest = after == null ? all : all.filter(item => pendingKey(item) > after)
  const items = paperId == null ? rest.slice(0, size) : rest
  const last = items.at(-1)
  return {
    kind: SEARCH_PHRASES_KIND,
    total: all.length,
    papers: new Set(all.map(item => item.paperId)).size,
    items: items.map(({ paperId: id, groupId, family, reason, profileText, profileHash, hasKeywords }) => ({
      paperId: id, groupId, family, reason, profileText, profileHash, hasKeywords,
    })),
    nextCursor: items.length < rest.length && last ? Buffer.from(JSON.stringify([last.paperId, last.groupId])).toString('base64url') : null,
  }
}

/** 每日体检里搜法这一类的计数（不带 id、不带文字），字段和相似向量的 vectorHealthCounts 一致。 */
export function searchPhraseHealthCounts(snapshot) {
  const stats = snapshot?.stats || {}
  return {
    kind: SEARCH_PHRASES_KIND,
    papers: stats.papers ?? 0,
    papersWithPhrases: stats.papersWithPhrases ?? 0,
    groups: (stats.groups ?? 0) + (stats.stale ?? 0) + (stats.missing ?? 0),
    fresh: stats.groups ?? 0,
    stale: stats.stale ?? 0,
    missing: stats.missing ?? 0,
    papersPending: stats.papersPending ?? 0,
    invalidFiles: stats.invalidFiles ?? 0,
    papersWithoutProfileSources: stats.papersWithoutProfileSources ?? 0,
    orphanFiles: stats.orphanFiles ?? 0,
  }
}

const UPLOAD_MAX_BYTES = 512_000

function routeErrorMessage(error) {
  const status = error?.status
  if (status >= 400 && status < 500) return error instanceof Error ? error.message : String(error)
  return publicErrorMessage(error)
}

function refuse(context, response) {
  const session = context.session
  const allowed = session?.role === 'owner' || session?.accountKind === 'import_agent'
  if (context.authMode === 'enforced' && !allowed) {
    context.sendJson(response, 403, { error: 'forbidden' })
    return true
  }
  if (!context.searchPhraseStore) {
    context.sendJson(response, 503, { error: '搜法存储未启用' })
    return true
  }
  return false
}

// GET /api/search-phrases/:paperId —— 只给导题账号和 Owner：读回一卷存着的搜法条数和各组是否还对得上画像
// （回补逐卷核对用；不返回短语本身）。
async function handleRead({ response, match, context }) {
  if (refuse(context, response)) return
  try {
    context.sendJson(response, 200, context.searchPhraseStore.readPaperPhrases(decodeURIComponent(match[1])))
  } catch (error) {
    context.sendJson(response, error instanceof URIError ? 400 : error.status || 500, { error: routeErrorMessage(error) })
  }
}

// PUT /api/search-phrases/:paperId[?merge=1] —— 导题账号或 Owner 上传一卷的搜法（送审后由 fast-import 调；
// 回补和返修后补写只传待补的组，带 merge=1 保留这卷别的组）。
// 写完只把快照标成作废，下次有人读时才重建（目前还没有消费方），连续上传不会连续重建。
async function handleUpload({ request, response, match, url, context }) {
  if (refuse(context, response)) return
  let body
  try {
    body = await context.readJsonBody(request, { maxBytes: UPLOAD_MAX_BYTES })
  } catch (error) {
    context.sendJson(response, 400, { error: routeErrorMessage(error) })
    return
  }
  let paperId
  try {
    paperId = decodeURIComponent(match[1])
  } catch {
    context.sendJson(response, 400, { error: 'paperId 格式不对' })
    return
  }
  try {
    const merge = url?.searchParams?.get('merge') === '1'
    context.sendJson(response, 200, { ok: true, merge, ...context.searchPhraseStore.writePaperPhrases(paperId, body, { merge }) })
  } catch (error) {
    context.sendJson(response, error.status || 500, { error: routeErrorMessage(error) })
  }
}

export function createSearchPhraseRoutes() {
  return [
    defineRoute('PUT', /^\/api\/search-phrases\/([^/]+)$/, handleUpload),
    defineRoute('GET', /^\/api\/search-phrases\/([^/]+)$/, handleRead),
  ]
}
