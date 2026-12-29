// 哪些卷的正文先上了、PDF 还没补（BUB-766）。落没落后只问当前发布版自己（清单里的记录、报告里的 pdfPackFrom），
// 这张表只记它自己说不出的：从什么时候起、补到哪一步、报过警没有。和发布队列同一个小库；库丢了，重新看一遍就补回来。
import { DatabaseSync } from 'node:sqlite'
import { logError, logEvent, runNamed } from '../observability.mjs'
import { alertTargetsFromEnv, createAlertDelivery } from '../monitoring/alertWatcher.mjs'
import { loadStoredProductsFromReport, publishedProductReport } from '../paper-import/frozenProducts.mjs'
import { pdfBehindInventory, pdfFollowsEnabled } from '../paper-import/pdfBehind.mjs'
import { readPublicationPack, upgradePackEditions } from '../paper-import/pdfUpgradePack.mjs'
import { publishQueuePath } from './publishQueueStore.mjs'

export const PDF_FOLLOW = Object.freeze({ pollMs: 5_000, lateMs: 24 * 60 * 60_000, retryMs: 60 * 60_000, perTurn: 3 })
// waiting 等着补；making 正在补；failed 没补成；held 补好了但多了页，等 Owner 点头。
export const PDF_FOLLOW_STATES = Object.freeze(['waiting', 'making', 'failed', 'held'])

/** 当前发布版哪几款还落后：[款]，都不落后就是空的。 */
export async function currentBehindEditions(openDatabase, paperId) {
  const db = openDatabase({ readOnly: true })
  let consumption, report, pack
  try {
    const row = db.prepare('SELECT source_asset_version, publication_digest FROM canonical_paper_publications WHERE paper_id = ? AND is_current = 1').get(paperId)
    if (!row) return []
    consumption = { paperId, sourceAssetVersion: row.source_asset_version, publicationDigest: row.publication_digest }
    report = publishedProductReport({ db, consumption }).report
    if (!report) return []
    pack = readPublicationPack(db, paperId, row.publication_digest, report)
  } finally { db.close() }
  const { manifest } = await loadStoredProductsFromReport({ report, consumption })
  return pdfBehindInventory(manifest, { packBehind: pack?.behind, blockEditions: upgradePackEditions(pack) }).behind?.editions ?? []
}

const currentPublications = openDatabase => {
  const db = openDatabase({ readOnly: true })
  try {
    return db.prepare(`SELECT paper_id AS paperId, publication_digest AS digest, created_at AS createdAt FROM canonical_paper_publications
      WHERE is_current = 1 AND visibility IN ('staff','public')`).all()
  } finally { db.close() }
}

const rowOf = row => row && { paperId: row.paper_id, publicationDigest: row.publication_digest, editions: JSON.parse(row.editions_json),
  since: row.since, state: row.state, reason: row.reason, alertedAt: row.alerted_at }

export function createPdfFollow({ dbPath, openDatabase, behindEditions = paperId => currentBehindEditions(openDatabase, paperId),
  notify = () => {}, now = () => Date.now(), limits = PDF_FOLLOW, log = logEvent }) {
  const db = new DatabaseSync(dbPath)
  db.exec(`PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS pdf_follow (
      paper_id TEXT PRIMARY KEY,
      publication_digest TEXT NOT NULL,
      editions_json TEXT NOT NULL,
      since INTEGER,
      state TEXT,
      reason TEXT,
      alerted_at INTEGER
    );
    UPDATE pdf_follow SET state = 'waiting' WHERE state = 'making';`)
  const skipUntil = new Map() // could not be read, or the phone could not be reached, just now
  const tell = async (paperId, message) => {
    try { await notify(message); return true } catch (error) {
      logError('pdf-follow-notify-failed', error, { paperId })
      return false
    }
  }
  let timer = null
  let working = null
  let stopped = false
  const get = paperId => rowOf(db.prepare('SELECT * FROM pdf_follow WHERE paper_id = ?').get(paperId)) ?? null
  const behind = () => db.prepare('SELECT * FROM pdf_follow WHERE since IS NOT NULL ORDER BY since, paper_id').all().map(rowOf)

  /** 去看这一份的当前版，把行改成它现在的样子。 */
  async function look({ paperId, digest, createdAt }) {
    const editions = await behindEditions(paperId)
    if (stopped) return
    const before = get(paperId)
    const same = before?.publicationDigest === digest
    if (!editions.length) {
      db.prepare(`INSERT INTO pdf_follow (paper_id, publication_digest, editions_json) VALUES (?, ?, '[]') ON CONFLICT (paper_id) DO UPDATE SET
        publication_digest = excluded.publication_digest, editions_json = '[]', since = NULL, state = NULL, reason = NULL, alerted_at = NULL`).run(paperId, digest)
      if (before?.since) log('pdf-follow-caught-up', { paperId, afterMs: now() - before.since })
      return
    }
    // Corrected again before the PDFs caught up: the wait is counted from the first text they lack.
    const since = before?.since ?? Date.parse(`${createdAt.replace(' ', 'T')}Z`)
    db.prepare(`INSERT INTO pdf_follow (paper_id, publication_digest, editions_json, since, state) VALUES (?, ?, ?, ?, 'waiting')
      ON CONFLICT (paper_id) DO UPDATE SET publication_digest = excluded.publication_digest, editions_json = excluded.editions_json, since = excluded.since,
        state = excluded.state, reason = NULL`).run(paperId, digest, JSON.stringify(editions), since)
    if (!same) log('pdf-follow-behind', { paperId, editions })
  }
  const currentOf = paperId => currentPublications(openDatabase).find(row => row.paperId === paperId)

  async function turn() {
    const publications = currentPublications(openDatabase)
    const seen = new Map(db.prepare('SELECT paper_id, publication_digest FROM pdf_follow').all().map(row => [row.paper_id, row.publication_digest]))
    const due = publications.filter(({ paperId, digest }) => seen.get(paperId) !== digest && !(skipUntil.get(digest) > now()))
    for (const publication of due.slice(0, limits.perTurn)) {
      try { await look(publication) } catch (error) {
        skipUntil.set(publication.digest, now() + limits.retryMs)
        logError('pdf-follow-unreadable', error, { paperId: publication.paperId })
      }
    }
    for (const row of behind()) {
      const publication = publications.find(({ paperId }) => paperId === row.paperId)
      if (!publication) { db.prepare('DELETE FROM pdf_follow WHERE paper_id = ?').run(row.paperId); continue }
      if (stopped || row.alertedAt || now() - row.since < limits.lateMs) continue
      if (skipUntil.get(row.paperId) > now()) continue
      // The row may be older than the pack that ended the wait: nobody is called for that.
      const still = await behindEditions(row.paperId).catch(() => row.editions)
      if (!still.length) { await look(publication); continue }
      if (!await tell(row.paperId, { title: 'EQB 有一份卷的 PDF 一天还没补上', text: `${row.paperId}：正文已经改了，PDF 还是上一版（${row.reason ?? '还没开始补'}）。` })) {
        skipUntil.set(row.paperId, now() + limits.retryMs)
        continue
      }
      db.prepare('UPDATE pdf_follow SET alerted_at = ? WHERE paper_id = ?').run(now(), row.paperId)
      log('pdf-follow-late', { paperId: row.paperId, state: row.state })
    }
  }

  function tick() {
    if (stopped || working) return working
    working = Promise.resolve(runNamed('pdf-follow', turn)).catch(error => logError('pdf-follow-failed', error)).finally(() => { working = null })
    return working
  }
  return {
    tick, get, behind,
    /** 一款补好以后马上看，不等下一轮。 */
    async refresh(paperId) {
      const publication = currentOf(paperId)
      if (publication) await look(publication)
    },
    /** 只改还落后的卷；没有落后的，出包照旧，不记。 */
    async mark(paperId, state, reason = null) {
      if (!PDF_FOLLOW_STATES.includes(state)) throw Object.assign(new Error('状态无效'), { code: 'PDF_FOLLOW_STATE_INVALID', status: 400 })
      const publication = currentOf(paperId)
      if (publication && get(paperId)?.publicationDigest !== publication.digest) await look(publication)
      const row = get(paperId)
      if (!row?.since) return null
      db.prepare('UPDATE pdf_follow SET state = ?, reason = ? WHERE paper_id = ?').run(state, reason, paperId)
      if (state === 'held' && row.state !== 'held') {
        await tell(paperId, { title: 'EQB 有一份卷的新 PDF 多了一页，等你点头', text: `${paperId}：${reason ?? ''}。点头以前，下载的还是上一版。` })
      }
      return get(paperId)
    },
    /** 页面那一句写哪种：正在补就 making，别的都 stopped。刚发布、还没轮到看的，算正在补。 */
    pageState(paperId, publicationDigest) {
      const row = get(paperId)
      if (row?.publicationDigest !== publicationDigest) return skipUntil.has(publicationDigest) ? 'stopped' : 'making'
      return ['waiting', 'making'].includes(row.state) && now() - row.since < limits.lateMs ? 'making' : 'stopped'
    },
    start() { timer ||= setInterval(tick, limits.pollMs); timer.unref() },
    /** 手上这一轮做完再关库，免得推过手机却没记下。 */
    stop() {
      stopped = true
      clearInterval(timer)
      if (working) void working.then(() => db.close())
      else db.close()
    },
  }
}

let running = null
/** 读卷的几处都从这里问。没有开起来（测试、命令行）就是 stopped：不说「正在做」。 */
export function pdfBehindState(paperId, publicationDigest) {
  try { return running?.pageState(paperId, publicationDigest) ?? 'stopped' } catch (error) {
    logError('pdf-follow-state-unreadable', error, { paperId })
    return 'stopped'
  }
}

export function startPdfFollow({ importOpsPath, openDatabase, env = process.env }) {
  const targets = alertTargetsFromEnv(env)
  try {
    running = createPdfFollow({ dbPath: publishQueuePath(importOpsPath), openDatabase,
      notify: targets?.ntfyTopic ? message => createAlertDelivery(targets).notify(message) : () => {} })
  } catch (error) {
    // The site works without it: pages then say nothing is being made.
    logError('pdf-follow-unavailable', error)
    return null
  }
  // Switched off, no paper falls behind any more; those that still are stay watched until they have caught up.
  if (!pdfFollowsEnabled(env) && !running.behind().length) { stopPdfFollow(); return null }
  running.start()
  return running
}
export const currentPdfFollow = () => running
export function stopPdfFollow() { running?.stop(); running = null }
