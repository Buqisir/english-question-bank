import { randomUUID } from 'node:crypto'
import { fsrs, generatorParameters, Rating } from 'ts-fsrs'
import { ensureVocabularyNotebookShape } from '../vocabulary-notebook/store.mjs'
import { sentenceRange } from '../../shared/vocabulary-notebook/anchor.mjs'
import { cardStateFromRow, createWordReviewStore, ensureWordReviewShape, LISTENING_SOURCE_KINDS, WORD_SOURCE_KINDS } from './store.mjs'
import { entryRedirects } from '../paper-dictionary/entryRedirects.mjs'
import { createSourceNames } from '../paper-title/sourceNames.mjs'

// 间隔参数（方案「间隔怎么排」）：目标记忆率 0.9，最长 365 天，新卡当天 10 分钟、1 小时各再见一次。
export const SCHEDULER_PARAMS = Object.freeze({
  request_retention: 0.9,
  maximum_interval: 365,
  enable_fuzz: true,
  enable_short_term: true,
  learning_steps: ['10m', '1h'],
  relearning_steps: ['10m'],
})
// 认读卡稳定度到这个天数后，下一次改出填空卡。
export const CLOZE_STABILITY_DAYS = 21
const RATINGS = { again: Rating.Again, good: Rating.Good }
const GLOSS_LANGS = new Set(['zh-Hans', 'en', 'vi', 'id', 'es', 'th', 'ms', 'fil'])
const MAX_ANSWERS = 200
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000
// 和前端待发箱留多久、听力作答收多旧（MAX_BACKDATE_MS）一样。
const MAX_OFFLINE_AGE_MS = 30 * 24 * 60 * 60 * 1000

function fail(code, message, status = 400) {
  const error = new Error(message)
  error.code = code
  error.status = status
  return error
}

/** 复习对象所在时区今天 0 点（UTC ISO）。时区名不认识就按北京时间。 */
export function startOfLocalDay(now, timeZone) {
  let zone = 'Asia/Shanghai'
  try {
    if (timeZone) {
      new Intl.DateTimeFormat('en-US', { timeZone }).format(now)
      zone = timeZone
    }
  } catch { /* 用默认时区 */ }
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(now).map((part) => [part.type, part.value]))
  const localAsUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second)
  const offset = localAsUtc - Math.floor(now.getTime() / 1000) * 1000
  return new Date(Date.UTC(+parts.year, +parts.month - 1, +parts.day) - offset).toISOString()
}

function parseLearner(value) {
  const learner = value == null || value === '' ? 'self' : String(value)
  // 第 1 步只做自己复习；名册学生（student:<id>）在第 3 步加归属校验后再开。
  if (learner !== 'self') throw fail('WORD_REVIEW_LEARNER_UNSUPPORTED', '暂不支持这个复习对象', 400)
  return learner
}

function firstIpa(pronunciationJson) {
  try {
    const list = JSON.parse(pronunciationJson || '[]')
    for (const group of list) {
      for (const item of group?.items || [group]) {
        if (item?.ipa) return typeof item.ipa === 'string' ? item.ipa : item.ipa.us || item.ipa.uk || null
      }
    }
  } catch { /* 没有音标就不显示 */ }
  return null
}

/**
 * 同一个义项在生词本里可能有好几处出处（跨卷、跨版本都是不同条目），一次只出一张，其余留到下次。
 * 有獭獭义项编号时按 entryId+senseId 认；只有词条、还没判义的按词条认（背面都是第一义）；没有词条的按「词头键 + 中文义」认。
 */
export function siblingKey(row) {
  // 并掉的旧词条（BUB-512）和搬走的义项（BUB-561，found#s4 → find#s1）：旧卡和去处词条的新卡按现在的义项认作同一个。
  // 卡上存的编号不改写，每张卡各自的进度不动；两张旧卡认作同一个时一次出一张，另一张留到下次。
  const redirects = entryRedirects()
  const sense = row.sense_id ? redirects.sense(row.sense_id) : null
  if (row.entry_id && sense?.senseId) return `sense:${sense.moved ? sense.entryId : redirects.entry(row.entry_id)}#${sense.senseId}`
  if (row.entry_id && !row.sense_id) return `entry:${redirects.entry(row.entry_id)}`
  return `gloss:${row.lexical_key}|${(row.gloss_zh || '').trim()}`
}

function dedupeSiblings(rows) {
  const seen = new Set()
  return rows.filter((row) => {
    const key = siblingKey(row)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function intervalLabel(from, to) {
  const minutes = Math.max(1, Math.round((to.getTime() - from.getTime()) / 60000))
  if (minutes < 60) return { unit: 'minute', value: minutes }
  if (minutes < 24 * 60) return { unit: 'hour', value: Math.round(minutes / 60) }
  return { unit: 'day', value: Math.round(minutes / (24 * 60)) }
}

/**
 * 出处里目标词在原句中的 UTF-16 区间（卡片直接 slice），和生词本 selectionInSentence 同口径：
 * 有锚点就信锚点（句内 code point，短语 surface 是各段拼起来的，不拿来比对）；旧数据（legacy）用收词时的句内偏移。
 * 算不出来返回 null：这一处先不出卡，但已有的卡不删。
 */
export function targetInSentence(row) {
  if (row.anchor_status !== 'legacy' && row.start_cp != null) {
    const range = sentenceRange(row.sentence_text || '', row.start_cp, row.end_cp)
    if (range) return range
  }
  const at = row.legacy_selection_start == null ? NaN : Number(row.legacy_selection_start)
  const length = (row.surface || '').length
  if (Number.isInteger(at) && at >= 0 && length > 0 && at + length <= (row.sentence_text || '').length) return { start: at, end: at + length }
  return null
}

export function createScheduler(overrides = {}) {
  return fsrs(generatorParameters({ ...SCHEDULER_PARAMS, ...overrides }))
}

// 听写卡（今日听力）每天固定几句、做完就结束：不走当天内重学，「忘了」最短也排到明天。
export const DICTATION_SCHEDULER_OVERRIDES = Object.freeze({ enable_short_term: false })

export function createWordReviewRuntime({
  openUserDatabase,
  // 出处只存卷号和题组号，出卡时换成卷名和题型（BUB-646）。
  sourceNames = createSourceNames(),
  // (word, occurrence, viewer) → { pos, text }：生词本取释义的那一个函数。卡上只有编号，出卡时才取，词典改了释义旧卡跟着变。
  glossOf = null,
  // 词典和索引都加载好了没有：好了就不会有「这一刻读不出」的释义，不用逐张查。
  glossesReady = () => false,
  now: clock = () => new Date(),
  scheduler = createScheduler(),
  dictationScheduler = createScheduler(DICTATION_SCHEDULER_OVERRIDES),
}) {
  const schedulerFor = (row) => (row.card_kind === 'dictation' ? dictationScheduler : scheduler)

  function withStore(fn) {
    const db = openUserDatabase({ readOnly: false })
    try {
      ensureVocabularyNotebookShape(db)
      ensureWordReviewShape(db)
      return fn(createWordReviewStore(db), db)
    } finally {
      db.close()
    }
  }

  function readPrefs(store, userId, learner) {
    const row = store.prefs(userId, learner)
    if (!row) return { glossLangs: ['zh-Hans'], dailyNew: 15, dailyReviewMax: 100, autoFromNotebook: true }
    let glossLangs = ['zh-Hans']
    try { glossLangs = JSON.parse(row.gloss_langs) } catch { /* 默认中文 */ }
    return { glossLangs, dailyNew: row.daily_new, dailyReviewMax: row.daily_review_max, autoFromNotebook: Boolean(row.auto_from_notebook) }
  }

  /** 这一处的词性和释义。没接词典时（测试）用收词记录里存的。 */
  const glossAt = (word, place, viewer) => (glossOf ? glossOf(word, place, viewer) : null) ?? { pos: null, text: place.gloss_zh || null }

  /** 生词本里每一处原句一张卡：缺的补上，生词本里删掉的跟着删。 */
  function syncNotebook(store, db, userId, prefs, nowIso, viewer) {
    if (!prefs.autoFromNotebook) return { added: 0, removed: 0, unread: null }
    const unread = new Set()
    // 生词本 v2（词 + 出处，main 9aad6964 起）：出处 id 沿用旧语境 id，卡的来源键不变。
    const words = new Map(db.prepare('SELECT * FROM vocabulary_notebook_words WHERE user_id = ? AND deleted_at IS NULL').all(userId).map((word) => [word.id, word]))
    const contexts = db.prepare('SELECT * FROM vocabulary_notebook_occurrences WHERE user_id = ? AND deleted_at IS NULL').all(userId)
    const existing = store.cardSourceIds(userId, 'self', 'notebook')
    let added = 0
    db.exec('BEGIN')
    try {
      for (const row of contexts) {
        const word = words.get(row.word_id)
        if (!word) continue
        const known = existing.delete(row.id)
        // 两本词典都没有释义的词不进复习：卡背是空的，没法判断记没记住。补了词条下次自动进来；已有的卡先收起，进度留着。
        // 词典还没加载好时读不出释义，不算没有：收着的照旧收着，没收的这一次先不出、也不算进「今天 N 张」。
        const gloss = glossAt(word, row, viewer)
        if (gloss.unread) unread.add(row.id)
        else {
          if (known) store.setSuspended(userId, 'self', 'notebook', row.id, !gloss.text, nowIso)
          if (!gloss.text) continue
        }
        const range = targetInSentence(row)
        if (!range) continue
        const context = { ...row, lexical_key: word.word_key, entry_id: word.entry_id, headword: word.headword, pronunciation_json: word.pronunciation_json, selection_start: range.start, selection_end: range.end }
        const card = {
          id: randomUUID(),
          userId,
          learner: 'self',
          sourceKind: 'notebook',
          sourceId: context.id,
          lexicalKey: context.lexical_key,
          entryId: context.entry_id ?? null,
          senseId: context.sense_id ?? null,
          headword: context.headword,
          sentenceText: context.sentence_text,
          targetStart: context.selection_start,
          targetEnd: context.selection_end,
          anchor: {
            paperId: context.paper_id,
            versionName: context.version_name ?? null,
            sourceRevision: context.source_revision ?? null,
            groupId: context.group_id,
            blockId: context.block_id ?? null,
            paragraphId: context.paragraph_id ?? null,
            questionId: context.question_id ?? null,
            sentence: context.sentence ?? null,
            start: context.start_cp ?? null,
            end: context.end_cp ?? null,
            blockHash: context.block_hash ?? null,
            sentenceDigest: context.sentence_digest,
          },
          sourceLabel: '',
          glossZh: context.gloss_zh,
          ipa: firstIpa(context.pronunciation_json),
        }
        // 已有的卡跟着生词本更新内容（释义晚到、词头改了、原句改版），排程状态不动。
        if (known) store.refreshCardContent(card, nowIso)
        else added += store.insertCard(card, nowIso)
      }
      const removed = store.deleteCardsBySource(userId, 'self', 'notebook', existing)
      db.exec('COMMIT')
      return { added, removed, unread }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function glossOfCard(db, row, viewer) {
    if (row.source_kind === 'notebook') {
      const place = db.prepare('SELECT * FROM vocabulary_notebook_occurrences WHERE user_id = ? AND id = ?').get(row.user_id, row.source_id)
      const word = place && db.prepare('SELECT * FROM vocabulary_notebook_words WHERE user_id = ? AND id = ?').get(row.user_id, place.word_id)
      if (word) return glossAt(word, place, viewer)
    }
    return { pos: null, text: row.gloss_zh || null }
  }

  /** 该出、但这一刻读不出释义的词卡：队列里不出，数量里也不算，两边才对得上。unread 是刚同步出来的；没同步、词典又没就绪时才现读。 */
  function waitingOnDictionary(store, db, userId, learner, nowIso, kinds, unread, viewer) {
    if (!glossOf || unread?.size === 0 || (!unread && glossesReady())) return []
    const cards = store.openNotebookCards(userId, learner, nowIso, kinds)
    if (unread) return cards.filter((row) => unread.has(row.source_id))
    if (cards.length === 0) return cards
    const words = new Map(db.prepare('SELECT * FROM vocabulary_notebook_words WHERE user_id = ?').all(userId).map((word) => [word.id, word]))
    const places = new Map(db.prepare('SELECT * FROM vocabulary_notebook_occurrences WHERE user_id = ?').all(userId).map((place) => [place.id, place]))
    return cards.filter((row) => {
      const place = places.get(row.source_id)
      const word = place && words.get(place.word_id)
      return Boolean(word && glossAt(word, place, viewer).unread)
    })
  }

  function cardDto(row, at, gloss) {
    const card = cardStateFromRow(row)
    const preview = schedulerFor(row).repeat(card, at)
    const anchor = JSON.parse(row.anchor_json)
    return {
      id: row.id,
      kind: row.card_kind,
      headword: row.headword,
      ipa: row.ipa,
      sentence: row.sentence_text,
      target: { start: row.target_start, end: row.target_end },
      source: { label: row.source_kind === 'notebook' ? sourceNames.sourceLabel(anchor) : row.source_label, kind: row.source_kind, anchor },
      pos: gloss.pos,
      glosses: gloss.text ? { 'zh-Hans': gloss.text } : {},
      isNew: row.state === 0,
      next: {
        again: intervalLabel(at, preview[Rating.Again].card.due),
        good: intervalLabel(at, preview[Rating.Good].card.due),
      },
    }
  }

  return {
    /**
     * 别的模块（今日听力）把卡放进同一个排程：一个复习对象一个每日上限。
     * cards: [{ sourceKind: 'listening', sourceId, cardKind: 'dictation', lexicalKey, headword, sentenceText,
     *           targetStart, targetEnd, anchor, sourceLabel }]，同一来源已有卡就跳过。返回新建张数。
     */
    addCards(userId, { learner: rawLearner, cards } = {}) {
      const learner = parseLearner(rawLearner)
      if (!Array.isArray(cards) || cards.length === 0 || cards.length > MAX_ANSWERS) throw fail('WORD_REVIEW_REQUEST_INVALID', '复习卡不正确')
      for (const card of cards) {
        const kindOk = (card?.sourceKind === 'listening' && card.cardKind === 'dictation')
          || (card?.sourceKind === 'course' && ['recognize', 'cloze'].includes(card.cardKind))
        if (!kindOk || typeof card.sourceId !== 'string' || !card.sourceId || typeof card.sentenceText !== 'string'
          || typeof card.lexicalKey !== 'string' || typeof card.headword !== 'string' || typeof card.sourceLabel !== 'string'
          || !Number.isInteger(card.targetStart) || !Number.isInteger(card.targetEnd) || typeof card.anchor !== 'object') {
          throw fail('WORD_REVIEW_REQUEST_INVALID', '复习卡不正确')
        }
      }
      const nowIso = clock().toISOString()
      return withStore((store, db) => {
        let added = 0
        db.exec('BEGIN')
        try {
          for (const card of cards) added += store.insertCard({ ...card, id: randomUUID(), userId, learner }, nowIso)
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
        return { added }
      })
    },

    queue(userId, { learner: rawLearner, timeZone, sources = 'word', viewer = null } = {}) {
      const learner = parseLearner(rawLearner)
      const at = clock()
      const nowIso = at.toISOString()
      return withStore((store, db) => {
        const prefs = readPrefs(store, userId, learner)
        const { unread } = syncNotebook(store, db, userId, prefs, nowIso, viewer)
        const dayStart = startOfLocalDay(at, timeZone)
        const kinds = sources === 'listening' ? LISTENING_SOURCE_KINDS : WORD_SOURCE_KINDS
        // 上限按复习对象一天算，单词和听写共用；取卡时按页面筛来源。
        // 读不出释义的不占名额：多取这么多张，去掉以后再按上限截。
        const waiting = new Set(waitingOnDictionary(store, db, userId, learner, nowIso, kinds, unread, viewer).map((row) => row.id))
        const readable = (take, limit) => take(limit + waiting.size).filter((row) => !waiting.has(row.id)).slice(0, limit)
        const due = readable((limit) => store.dueCards(userId, learner, nowIso, limit, kinds),
          Math.max(0, prefs.dailyReviewMax - store.reviewsSince(userId, learner, dayStart)))
        const startedToday = store.newCardsStartedSince(userId, learner, dayStart)
        const fresh = readable((limit) => store.newCards(userId, learner, limit, kinds), Math.max(0, prefs.dailyNew - startedToday))
        return {
          asOf: nowIso,
          prefs,
          cards: dedupeSiblings([...due, ...fresh]).map((row) => ({ row, gloss: glossOfCard(db, row, viewer) }))
            .filter(({ row, gloss }) => row.source_kind !== 'notebook' || gloss.text)
            .map(({ row, gloss }) => cardDto(row, at, gloss)),
        }
      })
    },

    /**
     * 按词批量读掌握状态，给生词本「全部生词」列表用（和规划线程「规划生词本与卷子联动」约定，掌握状态只存在复习侧）。
     * keys 是獭獭 entryId，词典里没有的词用 lemma:/surface: 键；按卡上的 entry_id 或 lexical_key 认。
     * 一个词几张卡：全部「记住了」（复习态且稳定度 ≥ 21 天）才算 known，答过任何一张算 learning，否则 new；没有卡也是 new。
     * 只读，不同步生词本，不改卡。
     */
    masteryByEntryIds(userId, keys, { learner: rawLearner } = {}) {
      const learner = parseLearner(rawLearner)
      const wanted = [...new Set((Array.isArray(keys) ? keys : []).filter((key) => typeof key === 'string' && key))].slice(0, 20000)
      const result = new Map(wanted.map((key) => [key, 'new']))
      if (wanted.length === 0) return result
      let db
      try {
        db = openUserDatabase({ readOnly: true })
      } catch {
        return result
      }
      try {
        const hasCards = db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'word_review_cards'`).get()
        if (!hasCards) return result
        const store = createWordReviewStore(db)
        for (let i = 0; i < wanted.length; i += 400) {
          for (const row of store.masteryRows(userId, learner, wanted.slice(i, i + 400), WORD_SOURCE_KINDS)) {
            const key = result.has(row.entry_id) ? row.entry_id : row.lexical_key
            if (!result.has(key)) continue
            const level = row.cards > 0 && row.known === row.cards ? 'known' : row.started > 0 ? 'learning' : 'new'
            const rank = { new: 0, learning: 1, known: 2 }
            // entry_id 和 lexical_key 两路都命中同一个词时取进度更多的那一路。
            if (rank[level] > rank[result.get(key)]) result.set(key, level)
          }
        }
        return result
      } finally {
        db.close()
      }
    },

    /** sync: false：这个请求里刚同步过生词（个人空间首页先算今日听力），不再写一遍库。 */
    summary(userId, { learner: rawLearner, timeZone, sources = 'word', sync = true, viewer = null } = {}) {
      const learner = parseLearner(rawLearner)
      const at = clock()
      return withStore((store, db) => {
        const prefs = readPrefs(store, userId, learner)
        const unread = sync ? syncNotebook(store, db, userId, prefs, at.toISOString(), viewer).unread : null
        const kinds = sources === 'listening' ? LISTENING_SOURCE_KINDS : WORD_SOURCE_KINDS
        const dayStart = startOfLocalDay(at, timeZone)
        const counts = store.counts(userId, learner, at.toISOString(), kinds)
        const startedToday = store.newCardsStartedSince(userId, learner, dayStart)
        const waiting = waitingOnDictionary(store, db, userId, learner, at.toISOString(), kinds, unread, viewer)
        const waitingNew = waiting.filter((row) => row.state === 0).length
        const due = (counts.due || 0) - (waiting.length - waitingNew)
        const newToday = Math.min((counts.fresh || 0) - waitingNew, Math.max(0, prefs.dailyNew - startedToday))
        return {
          today: due + newToday,
          due,
          newToday,
          mastery: { fresh: counts.fresh || 0, learning: counts.learning || 0, known: counts.known || 0 },
          total: counts.total || 0,
          reviewedToday: store.answeredCardsSince(userId, learner, dayStart, kinds),
        }
      })
    },

    answer(userId, body) {
      const answers = Array.isArray(body?.answers) ? body.answers : null
      if (!answers || answers.length === 0 || answers.length > MAX_ANSWERS) {
        throw fail('WORD_REVIEW_REQUEST_INVALID', '作答记录不正确')
      }
      const at = clock()
      const nowIso = at.toISOString()
      return withStore((store, db) => {
        const results = []
        db.exec('BEGIN')
        try {
          for (const item of answers) {
            const clientMutationId = typeof item?.clientMutationId === 'string' && item.clientMutationId.length <= 80 ? item.clientMutationId : ''
            const rating = RATINGS[item?.rating]
            if (!clientMutationId || !rating || typeof item?.cardId !== 'string') {
              // 一条坏的不连累同一批的别的：点名退回，前端跳过它。
              results.push({ clientMutationId: item?.clientMutationId ?? null, status: 'invalid' })
              continue
            }
            if (store.hasLog(userId, clientMutationId)) {
              results.push({ clientMutationId, status: 'duplicate' })
              continue
            }
            const row = store.getCard(userId, item.cardId)
            if (!row) {
              results.push({ clientMutationId, status: 'missing' })
              continue
            }
            // 离线作答带本地时间：太新（钟快）按服务器现在算；太旧（超过 30 天）按 30 天前算，不变成「刚答的」。
            let reviewedAt = new Date(item.reviewedAt)
            if (Number.isNaN(reviewedAt.getTime()) || reviewedAt.getTime() > at.getTime() + MAX_CLOCK_SKEW_MS) reviewedAt = at
            else if (reviewedAt.getTime() < at.getTime() - MAX_OFFLINE_AGE_MS) reviewedAt = new Date(at.getTime() - MAX_OFFLINE_AGE_MS)
            const card = cardStateFromRow(row)
            if (row.last_review && reviewedAt < card.last_review) reviewedAt = card.last_review
            const next = schedulerFor(row).next(card, reviewedAt, rating).card
            const cardKind = row.card_kind === 'recognize' && rating === Rating.Good && next.stability >= CLOZE_STABILITY_DAYS
              ? 'cloze' : row.card_kind
            const durationMs = Number.isFinite(item.durationMs) ? Math.max(0, Math.min(600000, Math.round(item.durationMs))) : null
            store.saveAnswer({
              userId, cardId: row.id, clientMutationId, rating, stateBefore: row.state, reviewedAt: reviewedAt.toISOString(),
              next, cardKind, durationMs, logId: randomUUID(), nowIso,
            })
            results.push({ clientMutationId, status: 'saved', cardId: row.id, due: next.due.toISOString(), kind: cardKind })
          }
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
        return { results }
      })
    },

    savePrefs(userId, body) {
      const learner = parseLearner(body?.learner)
      const glossLangs = Array.isArray(body?.glossLangs) ? [...new Set(body.glossLangs.map(String))] : null
      const dailyNew = Number(body?.dailyNew)
      const dailyReviewMax = body?.dailyReviewMax == null ? 100 : Number(body.dailyReviewMax)
      if (!glossLangs || glossLangs.length === 0 || glossLangs.length > 2 || !glossLangs.every((lang) => GLOSS_LANGS.has(lang))
        || !Number.isInteger(dailyNew) || dailyNew < 0 || dailyNew > 100
        || !Number.isInteger(dailyReviewMax) || dailyReviewMax < 10 || dailyReviewMax > 500 || typeof body?.autoFromNotebook !== 'boolean') {
        throw fail('WORD_REVIEW_PREFS_INVALID', '复习设置不正确')
      }
      const prefs = { glossLangs, dailyNew, dailyReviewMax, autoFromNotebook: body.autoFromNotebook }
      return withStore((store) => {
        store.savePrefs(userId, learner, prefs, clock().toISOString())
        return prefs
      })
    },
  }
}
