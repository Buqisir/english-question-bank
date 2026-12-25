// 个人空间首页汇总（个人空间方案第一期：N1 今天、N2 我的东西、N3 草稿卷列表）。
// 只做汇总和入口：每个模块出一份小摘要（几个数加最近两条），这里只负责拼；某个模块的表不在或没数据，
// 那一段就缺省（键不出现），页面照常显示其余部分。整页一个请求，只读用户库；唯一的例外是桌上那张卷子的小样
// （draftPreview.mjs，BUB-571）：给了 bankDb 才读，最多两份草稿卷各读一个题组的开头。
//
// 学习者是参数（方案「先给学生用，给老师和班级留位置」五条边界之一）：所有摘要函数按 learnerId 算；
// 现在只允许算自己（learner = 'self'），以后班级授权后老师用同一个函数看学生的汇总，不另写一套。
import { readDraftPreview } from './draftPreview.mjs'
import { listeningProgress } from '../listening-rec/progress.mjs'
import { listeningSummary } from '../listening-rec/summary.mjs'
import { summarizeWorkshopDocuments } from '../user-data/workshopDocuments.mjs'
import { createSourceNames } from '../paper-title/sourceNames.mjs'

export const MY_SPACE_OVERVIEW_SCHEMA = 1
const RECENT = 2
const TODAY_MAX = 3

export class LearnerNotAllowedError extends Error {
  constructor() {
    super('只能查看自己的个人空间。')
    this.status = 403
    this.code = 'learner_not_allowed'
  }
}

/** 现在只有 self；别的取值（以后的「班里某个学生」）一律拒绝。 */
export function resolveLearner(viewerId, learner = 'self') {
  if (learner !== 'self') throw new LearnerNotAllowedError()
  return viewerId
}

function hasTable(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name))
}

/** SQLite datetime('now') 写的是 'YYYY-MM-DD HH:MM:SS'（UTC），统一成 ISO 好比较、好在前端显示。 */
export function isoTime(value) {
  if (!value) return null
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? `${value.replace(' ', 'T')}Z` : value
}

const later = (a, b) => (!a ? b : !b ? a : a > b ? a : b)

// —— 草稿卷 ——

// 内容块（单元练习、单句语法填空）也算一组：只有块的草稿卷不能显示「0 组」，也要能「接着做」。
// 老库可能还没建 draft_paper_blocks（第一次加块时才建），没有就不数。
function blockCountSql(db) {
  return hasTable(db, 'draft_paper_blocks')
    ? ' + (SELECT COUNT(*) FROM draft_paper_blocks b WHERE b.draft_paper_id = d.id AND b.removed_at IS NULL)' : ''
}
function blockExistsSql(db) {
  return hasTable(db, 'draft_paper_blocks')
    ? ' OR EXISTS (SELECT 1 FROM draft_paper_blocks b WHERE b.draft_paper_id = d.id AND b.removed_at IS NULL)' : ''
}

function draftRows(db, learnerId, limit) {
  return db.prepare(`
    SELECT d.id, d.title, d.updated_at AS updatedAt, d.current_marker AS isCurrent,
      (SELECT COUNT(*) FROM draft_paper_items i WHERE i.draft_paper_id = d.id)${blockCountSql(db)} AS itemCount
    FROM draft_papers d
    WHERE d.user_id = ? AND d.status = 'active'
    ORDER BY d.updated_at DESC, d.created_at DESC
    ${limit ? 'LIMIT ?' : ''}
  `).all(...(limit ? [learnerId, limit] : [learnerId]))
    .map(row => ({ id: row.id, title: row.title, itemCount: row.itemCount, updatedAt: isoTime(row.updatedAt), isCurrent: row.isCurrent === 1 }))
}

/** 草稿卷列表页（N3）：全部在用的草稿卷，只给题数，不读题目内容。 */
export function listDraftShelf(db, learnerId) {
  if (!hasTable(db, 'draft_papers')) return { draftPapers: [] }
  return { draftPapers: draftRows(db, learnerId, 0) }
}

function draftSummary(db, learnerId, bankDb) {
  if (!hasTable(db, 'draft_papers')) return null
  const count = db.prepare("SELECT COUNT(*) AS count FROM draft_papers WHERE user_id = ? AND status = 'active'").get(learnerId).count
  if (!count) return null
  // 小样最多两份：桌上正在组的一份，架子上另一份。读不出来就没有小样，不影响首页。
  const previewOf = id => {
    if (!bankDb) return null
    try { return readDraftPreview({ userDb: db, bankDb, draftPaperId: id }) } catch (error) {
      console.warn('[my-space] draft preview skipped:', error?.message || error)
      return null
    }
  }
  const recent = draftRows(db, learnerId, RECENT)
  const resume = db.prepare(`
    SELECT d.id, d.title, d.updated_at AS updatedAt,
      (SELECT COUNT(*) FROM draft_paper_items i WHERE i.draft_paper_id = d.id)${blockCountSql(db)} AS itemCount
    FROM draft_papers d WHERE d.user_id = ? AND d.status = 'active'
      AND (EXISTS (SELECT 1 FROM draft_paper_items i WHERE i.draft_paper_id = d.id)${blockExistsSql(db)})
    ORDER BY d.updated_at DESC, d.created_at DESC LIMIT 1
  `).get(learnerId)
  const resumePreview = resume ? previewOf(resume.id) : null
  // 架子上摆的是最近一份「不在桌上」的；只有一份时就摆它自己。
  const shelved = recent.find(row => row.id !== resume?.id) ?? recent[0]
  const shelvedPreview = shelved && (shelved.id === resume?.id ? resumePreview : previewOf(shelved.id))
  return {
    count,
    lastUsedAt: recent[0]?.updatedAt ?? null,
    recent: recent.map(({ isCurrent: _isCurrent, ...row }) => (row.id === shelved?.id && shelvedPreview ? { ...row, preview: shelvedPreview } : row)),
    resume: resume ? { id: resume.id, title: resume.title, itemCount: resume.itemCount, updatedAt: isoTime(resume.updatedAt), preview: resumePreview } : null,
  }
}

// —— 已保存的 PDF ——

function pdfSummary(db, learnerId) {
  if (!hasTable(db, 'my_space_artifacts')) return null
  const count = db.prepare('SELECT COUNT(*) AS count FROM my_space_artifacts WHERE user_id = ?').get(learnerId).count
  if (!count) return null
  const recent = db.prepare(`
    SELECT id, title, file_name AS fileName, page_count AS pageCount, generated_at AS generatedAt
    FROM my_space_artifacts WHERE user_id = ? ORDER BY generated_at DESC, id LIMIT ?
  `).all(learnerId, RECENT).map(row => ({ id: row.id, title: row.title || row.fileName, pageCount: row.pageCount || 1, generatedAt: isoTime(row.generatedAt) }))
  return { count, lastUsedAt: recent[0]?.generatedAt ?? null, recent }
}

// —— 字帖（老师工具箱，字帖二期）——
// 账号有过字帖才出这块板：表不在（还没人存过）或没有字帖就缺键。表由 workshop 接口第一次写时建；这里用只读库，
// 读不出来就当没有这块板。

function copybookSummary(db, learnerId) {
  if (!hasTable(db, 'workshop_documents')) return null
  let summary
  try {
    summary = summarizeWorkshopDocuments(db, learnerId, { recent: 10 })
  } catch (error) {
    // summarizeWorkshopDocuments 先跑 CREATE … IF NOT EXISTS：表在但索引/新列的迁移还没跑时，只读库会报写错。
    // 这时只少这块板，首页其余部分照常（审查 12-10）。
    console.warn('[my-space] copybook summary skipped:', error?.message || error)
    return null
  }
  const count = summary.byTool.copybook || 0
  if (!count) return null
  const recent = summary.recent.filter(row => row.tool === 'copybook').slice(0, RECENT)
    .map(row => ({ id: row.id, title: row.title, updatedAt: isoTime(row.updatedAt) }))
  return { count, lastUsedAt: recent[0]?.updatedAt ?? null, recent }
}

// —— 生词本 ——
// 读第二版的表（words + occurrences，和生词本列表 vocabulary-notebook/store.mjs listPapers 同一口径：删掉的不算，
// 同一个词在几份卷里收过只算一个词）。第一版的两张表 2026-12-10 起不再写入，读它们会漏掉之后收的词（BUB-571 修）。

function vocabularySummary(db, learnerId, sourceNames) {
  if (!hasTable(db, 'vocabulary_notebook_words') || !hasTable(db, 'vocabulary_notebook_occurrences')) return null
  const live = `FROM vocabulary_notebook_occurrences o
    JOIN vocabulary_notebook_words w ON w.id = o.word_id AND w.user_id = o.user_id AND w.deleted_at IS NULL
    WHERE o.user_id = ? AND o.deleted_at IS NULL AND o.source_kind = 'paper'`
  const { count } = db.prepare(`SELECT COUNT(DISTINCT o.word_id) AS count ${live}`).get(learnerId)
  if (!count) return null
  const papers = db.prepare(`SELECT o.paper_id AS paperId, COUNT(DISTINCT o.word_id) AS entryCount,
      MAX(o.created_at) AS lastAddedAt ${live}
    GROUP BY o.paper_id ORDER BY lastAddedAt DESC, o.paper_id ASC`).all(learnerId)
  const latest = latestWord(db, learnerId)
  return {
    count,
    paperCount: papers.length,
    lastUsedAt: isoTime(papers[0].lastAddedAt),
    recent: papers.slice(0, RECENT).map(({ paperId, entryCount }) => ({ paperId, paperTitle: sourceNames.paperName(paperId), entryCount })),
    ...(latest ? { latest } : {}),
  }
}

/** 最近收的一个词，印在最上面那张词卡上；只要词和一个音标，不给释义（看着词先想意思）。 */
function latestWord(db, learnerId) {
  const row = db.prepare(`SELECT headword, pronunciation_json AS pronunciations FROM vocabulary_notebook_words
    WHERE user_id = ? AND deleted_at IS NULL ORDER BY last_added_at DESC, id LIMIT 1`).get(learnerId)
  if (!row) return null
  let list = []
  try { list = JSON.parse(row.pronunciations || '[]') } catch { /* 坏的音标就不印 */ }
  // 存的样子是按词性分组：[{ pos, items: [{ dialect, ipa }] }]，取第一个有音标的。
  const ipa = (Array.isArray(list) ? list : []).flatMap(group => group?.items ?? []).map(item => item?.ipa)
    .find(value => typeof value === 'string' && value) ?? null
  return { headword: row.headword, ipa }
}

// —— 过生词 ——
// 账号过过的生词组（vocabulary_sets，名下所有学生合着数）。只数和读最近一组的组名、头一个词，不读学生档案。
// 组名是老师自己起的，里面可能写了学生姓名；它和卷名一样随汇总进本机缓存。表由过生词接口第一次用时建，没有就缺键；
// 读失败给 count: null，页面写「没读出来」，不写「还是空的」（老师会以为学生数据丢了），首页其余照常。

function vocabularyReviewSummary(db, learnerId) {
  if (!hasTable(db, 'vocabulary_sets') || !hasTable(db, 'vocabulary_set_entries')) return null
  const count = db.prepare('SELECT COUNT(*) AS count FROM vocabulary_sets WHERE user_id = ?').get(learnerId).count
  if (!count) return null
  const latest = db.prepare(`SELECT id, title, created_at AS createdAt FROM vocabulary_sets
    WHERE user_id = ? ORDER BY created_at DESC, id LIMIT 1`).get(learnerId)
  const first = db.prepare('SELECT snapshot_json AS snapshot FROM vocabulary_set_entries WHERE set_id = ? ORDER BY order_index LIMIT 1').get(latest.id)
  let headword = null
  try { headword = JSON.parse(first?.snapshot || '{}').headword || null } catch { /* 坏的快照就不印词 */ }
  return { count, lastUsedAt: isoTime(latest.createdAt), latest: { id: latest.id, title: latest.title, createdAt: isoTime(latest.createdAt), headword } }
}

// —— 今天 · 听力那一行 ——
// 临时逻辑（Fable 规划线程「头脑风暴个人空间功能与优化」2026-12-10 定）：「做今日听力和伴听连播」线程的
// todayListeningSummary 上线后，这一行整体换成它给的那一行（去向 = 今日听力），本函数删除。
// 优先级：题本里有没做的题 → 接着练；否则有没听写的错题 → N 道该听写；否则同一坑当前错 ≥ 2 → 弱点建议。
export function listeningTodayRow(summary) {
  if (summary.resume) {
    const { id, name, remaining, updatedAt } = summary.resume
    return { module: 'listening', kind: 'continue', source: 'listening-notebook', id, title: name, remaining, at: isoTime(updatedAt) }
  }
  if (summary.undictated) {
    return { module: 'listening', kind: 'due', source: 'listening-dictation', count: summary.undictated, at: summary.lastMistakeAt }
  }
  return null
}

// —— 拼起来 ——

/**
 * @param options.db             用户库（只读）
 * @param options.learnerId      resolveLearner 算出的学习者
 * @param options.listening      是否带听力（导题账号没有听力题本）
 * @param options.labelSnapshot  listeningRecLabelStore.getSnapshot()，可为 null
 * @param options.listeningToday 今日听力那一行（server/listening-today/routes.mjs todayListeningSummary），给了就用它代替 listeningTodayRow；null 表示今天没有要做的
 * @param options.reviewToday    今天还要背几个词（server/word-review summary().plan，复习加新词）；0 或不给就没有这一行
 * @param options.bankDb         题库（只读），给了才读草稿卷小样
 * @param options.sourceNames    卷号换成卷名（server/paper-title/sourceNames.mjs）
 * @param options.now            测试用
 * @param options.timeZone       学习者的时区，错题「隔天做对才算会」按它分天
 */
export function buildMySpaceOverview({ db, learnerId, listening = true, labelSnapshot = null, listeningToday, wordStudy = null, bankDb = null, sourceNames = createSourceNames(), now = new Date(), timeZone }) {
  const shelf = {}
  const today = []

  const listen = listening ? listeningSummary(db, learnerId, labelSnapshot, { now, timeZone }) : null
  const drafts = draftSummary(db, learnerId, bankDb)
  const vocabulary = vocabularySummary(db, learnerId, sourceNames)
  let vocabularyReview = null
  try { vocabularyReview = vocabularyReviewSummary(db, learnerId) } catch (error) {
    console.warn('[my-space] vocabulary review summary skipped:', error?.message || error)
    vocabularyReview = { count: null, lastUsedAt: null, latest: null }
  }
  const pdfs = pdfSummary(db, learnerId)
  const copybooks = copybookSummary(db, learnerId)

  if (listen && (listen.notebooks.count || listen.mistakes)) {
    shelf.notebooks = {
      count: listen.notebooks.count,
      mistakes: listen.mistakes,
      lastUsedAt: later(listen.notebooks.lastUpdatedAt, listen.lastMistakeAt),
      recent: listen.notebooks.recent,
    }
  }
  if (vocabulary) shelf.vocabulary = vocabulary
  if (vocabularyReview) shelf.vocabularyReview = vocabularyReview
  if (drafts) shelf.drafts = { count: drafts.count, lastUsedAt: drafts.lastUsedAt, recent: drafts.recent }
  if (pdfs) shelf.pdfs = pdfs
  if (copybooks) shelf.copybooks = copybooks

  // 今天：每个模块最多一行，个人空间只拼不算（Fable 规划线程 2026-12-10 定）。最多三行，超过时按最近动过取前三。
  // 行的 kind 是 continue / due（弱点放在「我的进展」最弱那条旁边，不在这里）；以后加老师布置的，只是多一个模块，版面和接口都不改。
  const candidates = []
  const listeningRow = listen ? (listeningToday !== undefined ? listeningToday : listeningTodayRow(listen)) : null
  if (listeningRow) candidates.push(listeningRow)
  if (drafts?.resume) {
    const { id, title, itemCount, updatedAt, preview } = drafts.resume
    candidates.push({ module: 'drafts', kind: 'continue', source: 'draft-paper', id, title, itemCount, at: updatedAt, ...(preview ? { preview } : {}) })
  }
  // 今天背词：没有「最近动过」的时间，排在后面。
  // 一个都没背过的不报数（像没做完的作业），只介绍有什么可背：kind 是 intro，页面判断「桌上空着」时不算它。
  if (wordStudy?.studied) {
    if (wordStudy.today > 0) candidates.push({ module: 'vocabulary', kind: 'due', source: 'word-review', count: wordStudy.today, at: null })
  } else if (wordStudy && (wordStudy.bookWords || wordStudy.notebookWords)) {
    candidates.push({ module: 'vocabulary', kind: 'intro', source: 'word-review', bookWords: wordStudy.bookWords, notebookWords: wordStudy.notebookWords, firstWord: wordStudy.firstWord ?? null, at: null })
  }
  // 我的进展（二期）：听力按设问类型数做对 / 做过；没作答就不给这个键，页面整层不出。
  const progress = {}
  if (listening && hasTable(db, 'listening_attempts')) {
    const listeningCounts = listeningProgress(db, learnerId, labelSnapshot)
    if (listeningCounts.attempted > 0) progress.listening = listeningCounts
  }

  for (const row of candidates.sort((a, b) => (b.at ?? '').localeCompare(a.at ?? '')).slice(0, TODAY_MAX)) today.push(row)

  return {
    schemaVersion: MY_SPACE_OVERVIEW_SCHEMA,
    learner: 'self',
    generatedAt: now.toISOString(),
    today: { rows: today },
    shelf,
    // 我的进展（二期）：progress.listening = listeningProgress 原样；progress.vocabulary 等学生复习线程的掌握三档。
    progress,
  }
}
