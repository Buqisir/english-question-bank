import { setTimeout as sleep } from 'node:timers/promises'
import { getHeapStatistics } from 'node:v8'
import { listCurrentPublications, loadPaperForIndex } from '../paper-dictionary/otterPublications.mjs'
import { blocksOf } from '../paper-dictionary/otterMatch.mjs'
import { groupTypeOf, paperYearOf, transcriptBlocks } from '../paper-dictionary/otterIndexer.mjs'
import { openPassageLocateIndex, passageLocateIndexPath } from './passageLocateIndex.mjs'

// 贴一段英文找原卷（F1）：卷子发布（软发布、硬发布、返修新版本、回滚）后，以及每 5 分钟，
// 把侧库和当前发布对账：新卷、换了版本或可见范围的卷整份重建，撤下的卷删掉。
// 只读本机的发布文件，不调任何 HTTP 接口。服务里跑在自己的线程（passageLocateWorker.mjs，BUB-650）：指纹按随机
// 哈希存，换一份卷要碰遍全库的页，冷盘时一个事务 0.6–1 秒；读发布列表、读卷、拆单元、写入、查询都不占主线程。
// 默认关：QUESTION_BANK_PASSAGE_LOCATE_ENABLED=1 才建库和对外查询（Owner 点头后由部署环境打开）。
const BLANK = /__\s*(\d{1,3})\s*__/gu
const FILLED_FAMILIES = new Set(['grammarFill', 'cloze', 'sevenChoices'])
const REBUILD_THRESHOLD = 20

function firstAlternative(answer) {
  return String(answer ?? '').split(/\s*(?:\/|／|;|；|\bor\b)\s*/u)[0].trim()
}

function optionText(options, label) {
  const option = (options ?? []).find(item => String(item.label).trim() === label)
  return typeof (option?.text ?? option?.content) === 'string' ? String(option.text ?? option.content) : ''
}

// 「填好答案的全文」：把 __56__ 换成该空的权威答案。只用来匹配老师贴来的填好版本，
// 不存展示文本、不返回给前端。
export function completedText(text, group) {
  const byNumber = new Map((group.questions ?? []).map(question => [Number(question.number ?? question.questionNo ?? question.stem), question]))
  const family = groupTypeOf(group)
  let filled = 0
  const result = String(text).replace(BLANK, (marker, number) => {
    const question = byNumber.get(Number(number))
    const answer = typeof question?.answer === 'string' ? question.answer.trim() : ''
    if (!answer) return marker
    let replacement = ''
    if (family === 'grammarFill') replacement = /^[A-G]$/u.test(answer) ? '' : firstAlternative(answer)
    else if (family === 'cloze') replacement = optionText(question.options, answer)
    else if (family === 'sevenChoices') replacement = optionText(group.optionBank, answer)
    if (!replacement) return marker
    filled++
    return ` ${replacement} `
  })
  return filled ? result : null
}

// 一套卷拆成可搜的单元：每个题组一份正文（段落 + 七选五选项库）、一份题干、一份听力原文。
// 选择题选项不收（太短，到处都有）。
export function passageUnits(paper) {
  const groups = new Map(paper.groups.map(group => [group.groupId, group]))
  const parts = new Map()
  const push = (groupId, kind, text) => {
    const key = `${groupId}\u0000${kind}`
    if (!parts.has(key)) parts.set(key, { groupId, kind, texts: [] })
    parts.get(key).texts.push(text)
  }
  for (const block of Object.values(blocksOf(paper))) {
    if (block.kind === 'paragraph' || block.kind === 'bank') push(block.groupId, 'passage', block.raw)
    else if (block.kind === 'stem') push(block.groupId, 'stems', block.raw)
  }
  for (const block of transcriptBlocks(paper)) push(block.groupId, 'transcript', block.raw)
  const units = []
  for (const { groupId, kind, texts } of parts.values()) {
    const group = groups.get(groupId) ?? { groupId }
    const groupType = groupTypeOf(group)
    const display = texts.join('\n')
    units.push({ groupId, groupType, kind, variant: 'source', text: display, display: kind === 'transcript' ? null : display })
    if (kind === 'passage' && FILLED_FAMILIES.has(groupType)) {
      const filled = completedText(display, group)
      if (filled) units.push({ groupId, groupType, kind, variant: 'completed', text: filled, display: null })
    }
  }
  return units
}

function assertInTime(deadline) {
  if (Date.now() > deadline) throw Object.assign(new Error('passage locate query expired'), { code: 'PASSAGE_LOCATE_TIMEOUT', status: 503 })
}

export const passageLocateEnabled = env => ['1', 'true', 'on', 'yes'].includes(String(env.QUESTION_BANK_PASSAGE_LOCATE_ENABLED ?? '').toLowerCase())

export function createPassageLocateWriter({
  rootDir, openDatabase, paperAssetsDir, env = process.env, logger = console, pauseMs = 300,
  intervalMs = 5 * 60_000, loadPaper = loadPaperForIndex, now = () => Date.now(),
}) {
  const enabled = passageLocateEnabled(env)
  const filePath = passageLocateIndexPath(rootDir, env)
  const failedAt = new Map()
  let index = null
  let running = null
  let stopping = false
  let again = false
  let timer = null
  let interval = null
  let lastRun = null

  function current() {
    if (!enabled) return null
    index ??= openPassageLocateIndex({ filePath, now })
    return index
  }

  async function reconcile() {
    const target = current()
    if (!target) return { skipped: 'disabled' }
    const started = now()
    const refs = listCurrentPublications(openDatabase)
    const live = new Set(refs.map(ref => ref.paper_id))
    const indexed = target.indexedPapers()
    const result = { indexed: 0, removed: 0, failed: 0, skipped: 0 }
    let writeMs = 0
    for (const paperId of indexed.keys()) {
      if (live.has(paperId)) continue
      target.removePaper(paperId)
      result.removed++
    }
    const todo = refs.filter(ref => {
      const have = indexed.get(ref.paper_id)
      const same = have && have.versionName === ref.version_name && have.publicationDigest === ref.publication_digest
      if (same && have.status === 'failed') {
        const key = `${ref.paper_id}@${ref.version_name}@${ref.publication_digest}`
        if (now() - (failedAt.get(key) ?? 0) < 60 * 60_000) return false
        failedAt.set(key, now())
        return true
      }
      return !same || have.visibility !== (ref.visibility === 'public' ? 'public' : 'staff')
    })
    // 一次要建很多套（首建、整库重建、大批发布）时先标成没建好，跑完再标回来。
    if (todo.length > REBUILD_THRESHOLD) target.setMeta('complete', '0')
    for (const ref of todo) {
      if (stopping) return result
      try {
        const paper = await loadPaper({ openDatabase, paperAssetsDir }, ref)
        if (!paper) { result.skipped++; continue }
        await sleep(0)
        const units = passageUnits(paper)
        const writeStarted = performance.now()
        target.replacePaper({
          paperId: paper.paperId, versionName: paper.versionName, publicationDigest: paper.publicationDigest,
          visibility: ref.visibility, tier: paper.tier, year: paperYearOf(paper.paperId, paper.title, paper.year), title: paper.title,
        }, units)
        writeMs += performance.now() - writeStarted
        result.indexed++
      } catch (error) {
        result.failed++
        failedAt.set(`${ref.paper_id}@${ref.version_name}@${ref.publication_digest}`, now())
        try { target.markFailed(ref, error.message) } catch {}
        logger.warn?.(`[passage-locate] ${ref.paper_id} ${ref.version_name}: ${error.message}`)
      }
      await sleep(pauseMs)
    }
    // 这一轮一套都没建成（比如发布文件目录配错）就不算建好，前端继续走原找题。
    if (!(todo.length && result.failed + result.skipped === todo.length)) target.setMeta('complete', '1')
    lastRun = { at: new Date(started).toISOString(), ms: now() - started, ...result }
    if (result.indexed || result.removed || result.failed) logger.info?.(`[passage-locate] ${JSON.stringify({ ...lastRun, writeMs: Math.round(writeMs), ...memory() })}`)
    return result
  }

  // This thread's own heap (its share of the service's memory).
  function memory() {
    const heap = getHeapStatistics()
    return { heapUsedMb: Math.round(heap.used_heap_size / 1048576), heapTotalMb: Math.round(heap.total_heap_size / 1048576) }
  }

  function run() {
    if (running) {
      again = true
      return running
    }
    running = reconcile()
      .catch(error => {
        logger.warn?.(`[passage-locate] reconcile failed: ${error.message}`)
        return { error: error.message }
      })
      .finally(() => {
        running = null
        if (again && !stopping) {
          again = false
          schedule(1000)
        }
      })
    return running
  }

  function schedule(delayMs = 5000) {
    if (!enabled || stopping) return
    clearTimeout(timer)
    timer = setTimeout(() => run(), delayMs)
    timer.unref?.()
  }

  return {
    get enabled() { return enabled },
    status() {
      if (!enabled) return { state: 'disabled' }
      const target = current()
      const counts = target.counts()
      return { state: target.complete ? 'ready' : 'building', building: Boolean(running), ...counts, lastRun }
    },
    // 一次查询分两步，中间由主线程按读者过滤：先给候选卷的版本，再只在读得到的卷里排结果。
    // 等的人已经放弃（过了 deadline）就不查了，免得排队的查询越积越多。
    candidates(text, { deadline = Infinity } = {}) {
      assertInTime(deadline)
      const target = current()
      return { state: target.complete ? 'ready' : 'building', ...target.candidates(text) }
    },
    results(text, unitIds, readable, { deadline = Infinity } = {}) {
      assertInTime(deadline)
      return current().results(text, unitIds, readable)
    },
    memory,
    schedule,
    reconcile: run,
    start({ firstDelayMs = 60_000 } = {}) {
      if (!enabled) return
      schedule(firstDelayMs)
      interval = setInterval(() => run(), intervalMs)
      interval.unref?.()
    },
    // 写到一份卷的中间不会停：等这一份写完，再关库。
    async stop() {
      stopping = true
      clearTimeout(timer)
      clearInterval(interval)
      await running
      index?.close()
      index = null
    },
  }
}
