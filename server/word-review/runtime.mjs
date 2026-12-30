import { randomUUID } from 'node:crypto'
import { fsrs, generatorParameters, Rating } from 'ts-fsrs'
import { ensureVocabularyNotebookShape } from '../vocabulary-notebook/store.mjs'
import { sentenceRange } from '../../shared/vocabulary-notebook/anchor.mjs'
import { cardStateFromRow, createWordReviewStore, ensureWordReviewShape, LISTENING_SOURCE_KINDS, placeOfCard, snapshotOf, WORD_SOURCE_KINDS } from './store.mjs'
import { spreadDays, spreadDue, startOfLocalDay, DAY_MS, loadCounter } from './plan.mjs'
import { buildSession, planOf } from './session.mjs'
import { createWordBooks } from './wordBook.mjs'
import { entryRedirects } from '../paper-dictionary/entryRedirects.mjs'
import { createSourceNames } from '../paper-title/sourceNames.mjs'

export { startOfLocalDay }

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
const RATINGS = { again: Rating.Again, good: Rating.Good, easy: Rating.Easy }
const ANSWER_MODES = new Set(['choice', 'self', 'quiz', 'known'])
const DAILY_MINUTES = [8, 12, 20]
const CHECK_MODES = ['auto', 'choice', 'self']
const ACCENTS = ['uk', 'us']
const DEFAULT_PREFS = Object.freeze({
  glossLangs: ['zh-Hans'], dailyNew: 15, dailyReviewMax: 100, autoFromNotebook: true,
  dailyMinutes: 12, checkMode: 'auto', accent: 'uk', books: ['gaokao-core'],
})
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

function parseLearner(value) {
  const learner = value == null || value === '' ? 'self' : String(value)
  // 第 1 步只做自己复习；名册学生（student:<id>）在第 3 步加归属校验后再开。
  if (learner !== 'self') throw fail('WORD_REVIEW_LEARNER_UNSUPPORTED', '暂不支持这个复习对象', 400)
  return learner
}

function firstIpa(pronunciations) {
  try {
    const list = typeof pronunciations === 'string' ? JSON.parse(pronunciations || '[]') : pronunciations
    for (const group of list) {
      for (const item of group?.items || [group]) {
        if (item?.ipa) return typeof item.ipa === 'string' ? item.ipa : item.ipa.us || item.ipa.uk || null
      }
    }
  } catch { /* 没有音标就不显示 */ }
  return null
}

/** 这一处写的是什么：原句带 surface，卡按例句里标的位置取；看不出来的是 null。 */
const writtenAt = (row) => row.surface ?? (row.sentence_text && row.target_end > row.target_start ? row.sentence_text.slice(row.target_start, row.target_end) : null)

/**
 * 同一个义项在生词本里可能有好几处出处（跨卷、跨版本都是不同条目），一次只出一张，其余留到下次。
 * 有獭獭义项编号时按 entryId+senseId 认；只有词条、还没判义的按词条认（背面都是第一义）；没有词条的按「词头键 + 中文义」认。
 */
export function siblingKey(row) {
  // 并掉的旧词条（BUB-512）和搬走的义项（BUB-561，found#s4 → find#s1）：旧卡和去处词条的新卡按现在的义项认作同一个。
  // 卡上存的编号不改写，每张卡各自的进度不动；两张旧卡认作同一个时一次出一张，另一张留到下次。
  const redirects = entryRedirects()
  const sense = row.sense_id ? redirects.sense(row.sense_id, writtenAt(row)) : null
  if (row.entry_id && sense?.senseId) return `sense:${sense.moved ? sense.entryId : redirects.entry(row.entry_id)}#${sense.senseId}`
  if (row.entry_id && !row.sense_id) return `entry:${redirects.entry(row.entry_id)}`
  return `gloss:${row.lexical_key}|${(row.gloss_zh || '').trim()}`
}

/** 词义编号搬过家的（词条合并、义项撤下）换成现在的；没有去处的照旧。 */
function currentSenseKey(key) {
  if (!key?.startsWith('sense:')) return key
  const { senseId } = entryRedirects().sense(key.slice('sense:'.length))
  return senseId ? `sense:${senseId}` : key
}

/** 词书卡现在是哪个词义。source_id 是建卡时的编号，不跟着改写。 */
const courseSenseKey = (row) => currentSenseKey(row.sense_id ? `sense:${row.sense_id}` : row.source_id)

/** 一张单词卡按哪些编号认：第一个是它自己的词义，后面是背面显示的那一义。 */
function senseKeysOf(card) {
  if (card.source_kind === 'course') return [courseSenseKey(card)]
  return [...new Set([card.senseOf ?? siblingKey(card), shownOnCard(card)].filter(Boolean).map(currentSenseKey))]
}

/** 一个词义的编号（记在卡的 anchor_json.sense 里）。义项编号自带词条（w:find#s1）；不带的补上词，免得几个词的 s1 混成一张。 */
function senseKey(word, senseId) {
  return `sense:${senseId.includes('#') ? senseId : `${word.word_key}#${senseId}`}`
}

/** 判过义的原句归哪个词义；没判的返回 null。 */
function judgedSenseKey(word, row, gloss) {
  if (!row.sense_id) return null
  const { senseId, misfit } = entryRedirects().sense(row.sense_id, writtenAt(row))
  if (senseId) return senseKey(word, senseId)
  // 义项搬去了变形的词条，这一处写的是原形：旧编号会认到变形的卡上，当没判过。
  if (misfit) return gloss.senseId && !gloss.pending ? senseKey(word, gloss.senseId) : null
  // 义项撤下、没有去处：这一处后来重新判过就用新判的，没有就还用旧编号，等判了再跟过去。
  return gloss.senseId && !gloss.pending ? senseKey(word, gloss.senseId) : `sense:${row.sense_id}`
}

/** 这张卡背面是哪一义；看不出来（没有词条，或旧卡没记）是 null。 */
function shownOnCard(card) {
  if (card.anchor.shown) return card.anchor.shown
  return card.sense_id ? judgedSenseKey({ word_key: card.lexical_key }, card, { senseId: null }) : null
}

const furtherAlong = (a, b) => Number(b.reps > 0) - Number(a.reps > 0) || b.stability - a.stability || b.reps - a.reps

/**
 * 每张旧卡现在归哪个词义（卡 id → 词义编号）；不在结果里的，词义已经从生词本里删了。
 * 编号没变的照旧；变了的（释义晚到、词条合并、改挂到别的词）跟着它的原句走：先看正在用的那一句，再看其余几句。
 * 原句被并进另一处时（updateAnchor 的 folded）旧编号没了，按同一卷同一句同一个词认；
 * 换过例句（收了新的、删了旧的，中间没同步过）时，按背面是同一义认；两边有一边看不出背面是哪一义的，按词头认。
 */
function claimCards(cards, senses) {
  const keyOfPlace = new Map()
  const keyOfText = new Map()
  const keyOfShown = new Map()
  const keyOfHeadword = new Map()
  const keyOfUnshown = new Map()
  const textKey = (paperId, digest, word) => JSON.stringify([paperId, digest, word.toLowerCase()])
  for (const [key, places] of senses) {
    for (const { row, word, shown, unsure, range } of places) {
      keyOfPlace.set(row.id, key)
      if (shown && !keyOfShown.has(shown)) keyOfShown.set(shown, key)
      if (!keyOfHeadword.has(word.headword)) keyOfHeadword.set(word.headword, key)
      // 词典没加载好的先不认：可能是另一个意思，认错了两张卡的进度就混了。
      if (!shown && !unsure && !keyOfUnshown.has(word.headword)) keyOfUnshown.set(word.headword, key)
      if (range) keyOfText.set(textKey(row.paper_id, row.sentence_digest, row.sentence_text.slice(range.start, range.end)), key)
    }
  }
  const claims = new Map()
  for (const card of cards) {
    const key = senses.has(card.senseOf) ? card.senseOf
      : card.placeIds.map((id) => keyOfPlace.get(id)).find(Boolean)
        ?? keyOfText.get(textKey(card.anchor.paperId, card.anchor.sentenceDigest, card.sentence_text.slice(card.target_start, card.target_end)))
        ?? (card.shown ? keyOfShown.get(card.shown) ?? keyOfUnshown.get(card.headword) : keyOfHeadword.get(card.headword))
    if (key) claims.set(card.id, key)
  }
  return claims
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
// 单词卡的到期日由 spreadDue 挑人少的一天，ts-fsrs 自带的随机错开关掉：两种叠在一起会挪出约定的范围（BUB-698）。
export const WORD_SCHEDULER_OVERRIDES = Object.freeze({ enable_fuzz: false })

/** 每日上限算哪些卡。听写只算听写自己的：背词按分钟定量，一天能过一百张，和它共用上限，今日听力就没有听写了。旧单词页照旧两样都算。 */
const quotaKindsOf = (kinds) => (kinds === LISTENING_SOURCE_KINDS ? kinds : [...WORD_SOURCE_KINDS, ...LISTENING_SOURCE_KINDS])

export function createWordReviewRuntime({
  openUserDatabase,
  // 出处只存卷号和题组号，出卡时换成卷名和题型（BUB-646）。
  sourceNames = createSourceNames(),
  // (word, occurrence, viewer) → { pos, text }：生词本取释义的那一个函数。卡上只有编号，出卡时才取，词典改了释义旧卡跟着变。
  glossOf = null,
  pronunciationsOf = null,
  // 词典和索引都加载好了没有：好了就不会有「这一刻读不出」的释义，不用逐张查。
  glossesReady = () => false,
  now: clock = () => new Date(),
  scheduler = createScheduler(WORD_SCHEDULER_OVERRIDES),
  dictationScheduler = createScheduler(DICTATION_SCHEDULER_OVERRIDES),
  wordBooks = createWordBooks(),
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
    if (!row) return { ...DEFAULT_PREFS }
    const list = (json, fallback) => {
      try {
        const value = JSON.parse(json)
        return Array.isArray(value) ? value : fallback
      } catch {
        return fallback
      }
    }
    return {
      glossLangs: list(row.gloss_langs, DEFAULT_PREFS.glossLangs),
      dailyNew: row.daily_new,
      dailyReviewMax: row.daily_review_max,
      autoFromNotebook: Boolean(row.auto_from_notebook),
      dailyMinutes: row.daily_minutes,
      checkMode: row.check_mode,
      accent: row.accent,
      books: list(row.books_json, DEFAULT_PREFS.books).filter((id) => wordBooks.ids.includes(id)),
    }
  }

  /** 词书里的一张卡，写成库里的样子。例句和释义也存一份：退回旧版，或词书里撤了这个词，卡照样能出。 */
  function courseCard(content) {
    const { senseKey, entryId, senseId, headword, glossFull, ipa, example } = content
    return {
      sourceKind: 'course', sourceId: senseKey, lexicalKey: entryId, entryId, senseId, headword,
      sentenceText: example.en, targetStart: example.target.start, targetEnd: example.target.end,
      anchor: { ...example.from, sense: senseKey }, sourceLabel: '', glossZh: glossFull, ipa: ipa.uk ?? ipa.us,
    }
  }

  /** 单词卡到期日错开；听写卡照旧。 */
  function spread(store, row, next, from) {
    const reach = row.card_kind === 'dictation' || next.state !== 2 ? 0 : spreadDays(next.scheduled_days)
    if (reach === 0) return next
    const around = (days) => new Date(from.getTime() + days * DAY_MS).toISOString()
    const dues = store.wordDuesBetween(row.user_id, row.learner, around(next.scheduled_days - reach - 1), around(next.scheduled_days + reach + 1), row.id)
    return spreadDue(next, { cardId: row.id, from, loadAround: loadCounter(dues), maximumDays: SCHEDULER_PARAMS.maximum_interval })
  }

  /** 这一处的词性和释义。没接词典时（测试）用收词记录里存的。 */
  const glossAt = (word, place, viewer) => (glossOf ? glossOf(word, place, viewer) : null) ?? { pos: null, text: place.gloss_zh || null }

  /** 生词本里一个词义一张卡（几处原句轮着当例句）：缺的补上，词义整个没了的删掉。 */
  function syncNotebook(store, db, userId, prefs, nowIso, viewer) {
    if (!prefs.autoFromNotebook) return { added: 0, removed: 0, unread: null }
    // 词典还没加载好时读不出释义，不算没有：收着的照旧收着，没收的这一次先不出、也不算进「今天 N 张」。
    const unread = new Set()
    const cards = store.notebookCards(userId, 'self').map((card) => ({ ...card, shown: shownOnCard(card) }))
    const cardOfPlace = new Map(cards.flatMap((card) => card.placeIds.map((id) => [id, card])))
    const senses = notebookSenses(db, userId, viewer, cardOfPlace)
    let added = 0
    let removed = 0
    db.exec('BEGIN')
    try {
      // 换了词义编号的卡先认到现在的词义上，进度和作答记录跟过去；同一个词义只留一张。
      const claims = claimCards(cards, senses)
      const places = [...senses.values()].flat()
      const courses = coursesBySense(store, userId)
      const unreadHeadwords = new Set(places.filter(({ unsure }) => unsure).map(({ word }) => word.headword))
      for (const card of cards) {
        if (claims.has(card.id)) continue
        // 这个词还在，只是词典没加载好、认不出该归哪个词义：先留着，等认得出再说。
        if (unreadHeadwords.has(card.headword)) unread.add(card.source_id)
        else if (!keepAsCourse(store, courses, card, prefs, nowIso)) removed += store.deleteCard(userId, card.id)
      }
      const claimedBy = new Map()
      for (const card of cards) {
        const key = claims.get(card.id)
        if (key) claimedBy.set(key, [...(claimedBy.get(key) ?? []), card])
      }
      const kept = new Map()
      for (const [key, rivals] of claimedBy) {
        const [best, ...rest] = rivals.sort((a, b) => furtherAlong(a, b) || Number(b.senseOf === key) - Number(a.senseOf === key))
        for (const other of rest) store.mergeCard(userId, other.id, best.id)
        kept.set(key, { ...best, mergedIds: [...new Set(rivals.flatMap((card) => [card.id, ...card.mergedIds]))].filter((id) => id !== best.id) })
      }
      // 词书里已经在学这个意思：不另出一张，记到那张卡上。学得多的那份进度留下。
      const placesOfCourse = new Map()
      for (const [key, places] of [...senses]) {
        const shown = key.startsWith('word:') ? places.find((place) => place.shown)?.shown : null
        const course = courses.get(currentSenseKey(key)) ?? (shown && courses.get(currentSenseKey(shown)))
        if (!course) continue
        const known = kept.get(key)
        if (known) absorb(store, known, course, nowIso)
        placesOfCourse.set(course, [...(placesOfCourse.get(course) ?? []), ...places.map((place) => place.row.id)])
        kept.delete(key)
        senses.delete(key)
      }
      for (const course of courses.values()) {
        const placeIds = placesOfCourse.get(course)
        // 生词本里没有它、以前也没记过，刚才也没动过：不用看。
        if (!placeIds && !course.anchor && !course.anchor_json.includes('"placeIds"')) continue
        const { placeIds: _old, ...anchor } = anchorOf(course)
        store.setAnchor(userId, course.id, placeIds ? { ...anchor, placeIds } : anchor, nowIso, course.anchor_json)
      }
      // 来源键（source_id）仍是其中一处原句的编号，和一处原句一张卡的旧版一样：退回旧版时旧代码认得，不会当成多出来的卡删掉。
      const sourceOf = new Map([...senses].map(([key, group]) => {
        const now = kept.get(key)?.source_id
        return [key, group.some(({ row }) => row.id === now) ? now : group[0].row.id]
      }))
      store.rekeyCards(userId, [...kept].filter(([key, card]) => card.source_id !== sourceOf.get(key)).map(([key, card]) => [card.id, sourceOf.get(key)]))
      for (const [key, places] of senses) {
        const known = kept.get(key)
        const sourceId = sourceOf.get(key)
        // 两本词典都没有释义的词不进复习：卡背是空的，没法判断记没记住。补了词条下次自动进来；已有的卡先收起，进度留着。
        const withGloss = places.filter(({ gloss }) => gloss.text)
        const waiting = withGloss.length === 0 && places.some(({ gloss }) => gloss.unread)
        if (waiting) unread.add(sourceId)
        else if (known) store.setSuspended(userId, 'self', 'notebook', sourceId, withGloss.length === 0, nowIso)
        // 位置算不出来的原句不当例句；一句都没有时，已有的卡原样留着。
        const usable = (withGloss.length ? withGloss : waiting ? places : []).filter(({ range }) => range)
        // 归哪个词义、背面是哪一义、有哪几处原句；并进来的旧卡编号留着，离线答的还能认出来。
        const ids = {
          sense: key,
          placeIds: places.map((place) => place.row.id),
          shown: places.find(({ shown }) => shown)?.shown ?? known?.shown ?? null,
          ...(known?.mergedIds.length ? { mergedIds: known.mergedIds } : {}),
        }
        if (!usable.length) {
          if (known) store.setAnchor(userId, known.id, { ...known.anchor, placeId: known.placeIds[0], ...ids }, nowIso)
          continue
        }
        // 每答一次换一句。
        const { row, word, range } = usable[(known?.reps ?? 0) % usable.length]
        const card = {
          id: randomUUID(),
          userId,
          learner: 'self',
          sourceKind: 'notebook',
          sourceId,
          lexicalKey: word.word_key,
          entryId: word.entry_id ?? null,
          senseId: row.sense_id ?? null,
          headword: word.headword,
          sentenceText: row.sentence_text,
          targetStart: range.start,
          targetEnd: range.end,
          anchor: {
            paperId: row.paper_id,
            versionName: row.version_name ?? null,
            sourceRevision: row.source_revision ?? null,
            groupId: row.group_id,
            blockId: row.block_id ?? null,
            paragraphId: row.paragraph_id ?? null,
            questionId: row.question_id ?? null,
            sentence: row.sentence ?? null,
            start: row.start_cp ?? null,
            end: row.end_cp ?? null,
            blockHash: row.block_hash ?? null,
            sentenceDigest: row.sentence_digest,
            placeId: row.id,
            ...ids,
          },
          sourceLabel: '',
          glossZh: row.gloss_zh,
          // 这一处的意思怎么读就给哪个（record 名词、动词）。
          ipa: firstIpa(pronunciationsOf?.(word, [row]) ?? word.pronunciation_json),
        }
        // 已有的卡跟着生词本更新内容（释义晚到、词头改了、原句改版），排程状态不动。
        if (known) store.refreshCardContent(card, nowIso)
        else added += store.insertCard(card, nowIso)
      }
      db.exec('COMMIT')
      return { added, removed, unread }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  const anchorOf = (course) => course.anchor ?? JSON.parse(course.anchor_json)

  /** 把生词本的卡并进词书的卡。course.anchor 跟着改，调用方最后统一写回。 */
  function absorb(store, card, course, nowIso) {
    if (furtherAlong(card, course) < 0) {
      store.copySchedule(card.user_id, card, course.id, nowIso)
      Object.assign(course, { reps: card.reps, stability: card.stability })
    }
    store.mergeCard(card.user_id, card.id, course.id)
    course.anchor = { ...anchorOf(course), mergedIds: [...new Set([...(anchorOf(course).mergedIds ?? []), card.id, ...card.mergedIds])] }
  }

  /** 词书的卡，一个意思一张：词典把两个意思并成一个后，学得多的那张留下，另一张并进去。 */
  function coursesBySense(store, userId) {
    const courses = new Map()
    for (const card of store.courseCards(userId, 'self')) {
      const key = courseSenseKey(card)
      const other = courses.get(key)
      if (!other) {
        courses.set(key, card)
        continue
      }
      const [best, rest] = [other, card].sort(furtherAlong)
      store.mergeCard(userId, rest.id, best.id)
      best.anchor = { ...anchorOf(best), mergedIds: [...new Set([...(anchorOf(best).mergedIds ?? []), rest.id, ...(anchorOf(rest).mergedIds ?? [])])] }
      courses.set(key, best)
    }
    return courses
  }

  /** 从生词本里删掉、但学过、词书里也有的意思：改成词书的卡接着复习，不清进度。 */
  function keepAsCourse(store, courses, card, prefs, nowIso) {
    if (card.reps === 0) return false
    const key = senseKeysOf(card).find((item) => wordBooks.has(item, prefs.books))
    if (!key) return false
    const existing = courses.get(key)
    if (existing) {
      absorb(store, card, existing, nowIso)
      return true
    }
    const content = courseCard(wordBooks.read([key]).get(key))
    if (card.mergedIds.length) content.anchor.mergedIds = card.mergedIds
    store.becomeCourseCard(card.user_id, card.id, content, nowIso)
    courses.set(key, { ...card, source_kind: 'course', anchor: content.anchor, anchor_json: null })
    return true
  }

  /** 生词本现在的词义：词义编号 → 它的几处原句（按收的先后）。 */
  function notebookSenses(db, userId, viewer, cardOfPlace) {
    const words = new Map(db.prepare('SELECT * FROM vocabulary_notebook_words WHERE user_id = ? AND deleted_at IS NULL').all(userId).map((word) => [word.id, word]))
    const places = db.prepare('SELECT * FROM vocabulary_notebook_occurrences WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at, id').all(userId)
      .flatMap((row) => {
        const word = words.get(row.word_id)
        if (!word) return []
        const gloss = glossAt(word, row, viewer)
        const judged = judgedSenseKey(word, row, gloss)
        // shown：背面是哪一义。还没判义的原句，背面是词条的第一义。
        // unsure：词典没加载好，还看不出是哪一义（有的词这时会先给早先存的释义）。
        const unsure = Boolean(gloss.unread || (glossOf && word.entry_id && !judged && !gloss.senseId && !glossesReady()))
        return [{ row, word, gloss, judged, unsure, shown: judged ?? (gloss.senseId ? senseKey(word, gloss.senseId) : null), range: targetInSentence(row) }]
      })
    const senses = new Map()
    const add = (key, place) => senses.set(key, [...(senses.get(key) ?? []), place])
    const unjudged = []
    for (const place of places) {
      if (place.judged) add(place.judged, place)
      else unjudged.push(place)
    }
    const judged = new Set(senses.keys())
    const judgedWords = new Set([...senses.values()].flat().map(({ word }) => word.id))
    for (const place of unjudged) {
      const { row, word, unsure, shown } = place
      // 还没判义、背面和判过的那一义一样：归它，不另出一张背面一样的。
      const held = cardOfPlace.get(row.id)
      const wordKey = `word:${word.entry_id ? entryRedirects().entry(word.entry_id) : word.word_key}`
      if (judged.has(shown)) add(shown, place)
      else if (!unsure || !judgedWords.has(word.id)) add(wordKey, place)
      // 词典没加载好，看不出背面是哪一义：留在原来那张卡上，没有卡就等下次。
      else if (judged.has(held?.senseOf)) add(held.senseOf, place)
      else if (held) add(wordKey, place)
    }
    return senses
  }

  function glossOfCard(db, row, viewer) {
    if (row.source_kind === 'notebook') {
      const place = db.prepare('SELECT * FROM vocabulary_notebook_occurrences WHERE user_id = ? AND id = ?').get(row.user_id, placeOfCard(row))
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
      const place = places.get(placeOfCard(row))
      const word = place && words.get(place.word_id)
      return Boolean(word && glossAt(word, place, viewer).unread)
    })
  }

  /** 排「今天的一份」要的东西，背词页和首页共用。 */
  function wordsToday(store, db, userId, { learner, at, timeZone, prefs, unread, viewer }) {
    // 读不出释义的先不出。多看两天，算明天的数也用得上。
    const waiting = new Set(waitingOnDictionary(store, db, userId, learner, new Date(at.getTime() + 2 * DAY_MS).toISOString(), WORD_SOURCE_KINDS, unread, viewer)
      .map((row) => row.id))
    return {
      at, timeZone, prefs, wordBooks, scheduler, senseKeysOf,
      entryOf: (entryId) => entryRedirects().entry(entryId),
      cards: store.openWordCards(userId, learner).filter((row) => !waiting.has(row.id)),
      answersSince: (iso) => store.wordAnswersSince(userId, learner, iso),
      answersBefore: (iso, limit) => store.wordAnswersBefore(userId, learner, iso, limit),
      glossOf: (row) => glossOfCard(db, row, viewer),
      fullCards: (ids) => store.wordCards(userId, ids),
    }
  }

  function cardDto(row, at, gloss) {
    const card = cardStateFromRow(row)
    const scheduler = schedulerFor(row)
    const labels = (preview) => ({
      again: intervalLabel(at, preview[Rating.Again].card.due),
      good: intervalLabel(at, preview[Rating.Good].card.due),
    })
    const preview = scheduler.repeat(card, at)
    // 只给复习侧自己用的编号不发给页面。
    const { sense: _sense, placeId: _place, placeIds: _places, mergedIds: _merged, shown: _shown, ...anchor } = JSON.parse(row.anchor_json)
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
      next: labels(preview),
      // 「忘了」的卡这一轮末尾再出一次，那时两个键上的间隔。
      nextAfterAgain: labels(scheduler.repeat(preview[Rating.Again].card, at)),
    }
  }

  /** 每个意思现在是哪张卡（没收起的）：词义编号 → 卡编号。一次请求建一份，一批里几百条也只读一遍库。 */
  function cardsBySense(store, userId) {
    const found = new Map()
    // 词书的卡在前；几张都有时用学得多的。
    const cards = store.openWordCards(userId, 'self').sort((a, b) => Number(b.source_kind === 'course') - Number(a.source_kind === 'course') || furtherAlong(a, b))
    for (const card of cards) for (const key of senseKeysOf(card)) if (!found.has(key)) found.set(key, card.id)
    return found
  }

  /** 词书里的新词第一次作答：这时才建卡。 */
  function startCourseCard(store, userId, senseKey, nowIso) {
    const key = currentSenseKey(senseKey)
    const content = wordBooks.has(key) ? wordBooks.read([key]).get(key) : null
    if (!content) return null
    const id = randomUUID()
    store.insertCard({ ...courseCard(content), id, userId, learner: 'self' }, nowIso)
    return store.getCard(userId, id)
  }

  function undoLast(store, userId, learner, clientMutationId) {
    const log = store.answerByClientId(userId, clientMutationId)
    if (!log) return { status: 'missing' }
    if (store.lastWordAnswer(userId, learner)?.id !== log.id) throw fail('WORD_REVIEW_UNDO_NOT_LATEST', '只能撤销最近一次', 409)
    if (!log.before_json) throw fail('WORD_REVIEW_UNDO_UNAVAILABLE', '这一次撤销不了', 409)
    const before = JSON.parse(log.before_json)
    // 退回旧版的那几天里并过卡：旧版不清 before_json，卡已经不是这次作答留下的样子，撤了会盖掉别的进度。
    if (store.getCard(userId, log.card_id).reps !== before.reps + 1) throw fail('WORD_REVIEW_UNDO_UNAVAILABLE', '这一次撤销不了', 409)
    store.undoAnswer(userId, log, before, clock().toISOString())
    return { status: 'undone', cardId: before.created ? null : log.card_id }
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
        const quotaKinds = quotaKindsOf(kinds)
        // 上限按复习对象一天算，单词和听写共用；取卡时按页面筛来源。
        // 读不出释义的不占名额：多取这么多张，去掉以后再按上限截。
        const waiting = new Set(waitingOnDictionary(store, db, userId, learner, nowIso, kinds, unread, viewer).map((row) => row.id))
        const readable = (take, limit) => take(limit + waiting.size).filter((row) => !waiting.has(row.id)).slice(0, limit)
        const due = readable((limit) => store.dueCards(userId, learner, nowIso, limit, kinds),
          Math.max(0, prefs.dailyReviewMax - store.reviewsSince(userId, learner, dayStart, quotaKinds)))
        const startedToday = store.newCardsStartedSince(userId, learner, dayStart, quotaKinds)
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
        const cards = createWordReviewStore(db).openWordCards(userId, learner)
        // 一张卡可能管着几个词的原句（found 的「找到」归 find），所以按原句找词，不只看卡上那一个。
        const wordOfPlace = new Map(db.prepare(`SELECT o.id, w.word_key, w.entry_id FROM vocabulary_notebook_occurrences o
          JOIN vocabulary_notebook_words w ON w.id = o.word_id AND w.user_id = o.user_id
          WHERE o.user_id = ? AND o.deleted_at IS NULL`).all(userId).map((row) => [row.id, row]))
        const cardsOf = new Map()
        for (const card of cards) {
          const words = card.placeIds.map((id) => wordOfPlace.get(id)).filter(Boolean)
          const keys = new Set([card.entry_id, card.lexical_key, ...words.flatMap((word) => [word.entry_id, word.word_key])])
          for (const key of keys) if (result.has(key)) cardsOf.set(key, [...(cardsOf.get(key) ?? []), card])
        }
        for (const [key, own] of cardsOf) {
          if (own.every((card) => card.state === 2 && card.stability >= CLOZE_STABILITY_DAYS)) result.set(key, 'known')
          else if (own.some((card) => card.reps > 0 || card.state !== 0)) result.set(key, 'learning')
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
        const quotaKinds = quotaKindsOf(kinds)
        const dayStart = startOfLocalDay(at, timeZone)
        const counts = store.counts(userId, learner, at.toISOString(), kinds)
        const startedToday = store.newCardsStartedSince(userId, learner, dayStart, quotaKinds)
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
          // 背词页今天给几个。上面几个数是旧页面用的，按旧的每日上限算。
          // started：背过没有（答过任何一次单词）。没背过的首页不显示当天的数。
          ...(sources === 'listening' ? {} : { started: Boolean(store.lastWordAnswer(userId, learner)), plan: planOf(wordsToday(store, db, userId, { learner, at, timeZone, prefs, unread, viewer })) }),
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
        let bySense = null
        db.exec('BEGIN')
        try {
          for (const item of answers) {
            const clientMutationId = typeof item?.clientMutationId === 'string' && item.clientMutationId.length <= 80 ? item.clientMutationId : ''
            const rating = RATINGS[item?.rating]
            const cardId = typeof item?.cardId === 'string' && item.cardId ? item.cardId : null
            const senseKey = typeof item?.senseKey === 'string' && item.senseKey.length <= 200 ? item.senseKey : null
            if (!clientMutationId || !rating || !(cardId || senseKey) || (item.answerMode != null && !ANSWER_MODES.has(item.answerMode))) {
              // 一条坏的不连累同一批的别的：点名退回，前端跳过它。
              results.push({ clientMutationId: item?.clientMutationId ?? null, status: 'invalid' })
              continue
            }
            if (store.hasLog(userId, clientMutationId)) {
              results.push({ clientMutationId, status: 'duplicate' })
              continue
            }
            const held = (cardId && (store.getCard(userId, cardId) ?? store.cardMergedFrom(userId, cardId)))
              || (senseKey && (bySense ??= cardsBySense(store, userId)).has(currentSenseKey(senseKey)) && store.getCard(userId, bySense.get(currentSenseKey(senseKey))))
            const row = held || (senseKey && startCourseCard(store, userId, senseKey, nowIso))
            if (row && !held) bySense.set(currentSenseKey(senseKey), row.id)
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
            const next = spread(store, row, schedulerFor(row).next(card, reviewedAt, rating).card, reviewedAt)
            const cardKind = row.card_kind === 'recognize' && rating !== Rating.Again && next.stability >= CLOZE_STABILITY_DAYS
              ? 'cloze' : row.card_kind
            const durationMs = Number.isFinite(item.durationMs) ? Math.max(0, Math.min(600000, Math.round(item.durationMs))) : null
            store.saveAnswer({
              userId, cardId: row.id, clientMutationId, rating, stateBefore: row.state, reviewedAt: reviewedAt.toISOString(),
              next, cardKind, durationMs, logId: randomUUID(), nowIso,
              answerMode: item.answerMode ?? null, before: snapshotOf(row, { created: !held }),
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

    /** 今天的一份：先复习，剩下的时间学新词。more：再学一组。 */
    session(userId, { learner: rawLearner, timeZone, more = false, viewer = null } = {}) {
      const learner = parseLearner(rawLearner)
      const at = clock()
      return withStore((store, db) => {
        const prefs = readPrefs(store, userId, learner)
        const { unread } = syncNotebook(store, db, userId, prefs, at.toISOString(), viewer)
        return buildSession({ ...wordsToday(store, db, userId, { learner, at, timeZone, prefs, unread, viewer }), more, sourceNames, maximumDays: SCHEDULER_PARAMS.maximum_interval })
      })
    },

    /** 撤销最近一次单词作答（听写不算在内）。没有这一条就当撤过了，重复点不出错。 */
    undo(userId, body) {
      const learner = parseLearner(body?.learner)
      const clientMutationId = body?.clientMutationId
      if (typeof clientMutationId !== 'string' || !clientMutationId || clientMutationId.length > 80) throw fail('WORD_REVIEW_REQUEST_INVALID', '要撤销的作答不正确')
      return withStore((store, db) => {
        db.exec('BEGIN IMMEDIATE')
        try {
          const result = undoLast(store, userId, learner, clientMutationId)
          db.exec('COMMIT')
          return result
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      })
    },

    /** 只改带来的那几项，没带的保留原值：旧页面不知道新设置，存一次不能把它们打回默认。 */
    savePrefs(userId, body) {
      const learner = parseLearner(body?.learner)
      const given = Object.fromEntries(Object.keys(DEFAULT_PREFS).filter((key) => body?.[key] != null).map((key) => [key, body[key]]))
      if (Array.isArray(given.glossLangs)) given.glossLangs = [...new Set(given.glossLangs.map(String))]
      if (Array.isArray(given.books)) given.books = [...new Set(given.books.map(String))]
      const whole = (low, high) => (value) => Number.isInteger(value) && value >= low && value <= high
      const valid = {
        glossLangs: (value) => Array.isArray(value) && value.length > 0 && value.length <= 2 && value.every((lang) => GLOSS_LANGS.has(lang)),
        dailyNew: whole(0, 100),
        dailyReviewMax: whole(10, 500),
        autoFromNotebook: (value) => typeof value === 'boolean',
        dailyMinutes: (value) => DAILY_MINUTES.includes(value),
        checkMode: (value) => CHECK_MODES.includes(value),
        accent: (value) => ACCENTS.includes(value),
        books: (value) => Array.isArray(value) && value.every((id) => wordBooks.ids.includes(id)),
      }
      if (!Object.entries(given).every(([key, value]) => valid[key](value))) throw fail('WORD_REVIEW_PREFS_INVALID', '复习设置不正确')
      return withStore((store) => {
        const prefs = { ...readPrefs(store, userId, learner), ...given }
        store.savePrefs(userId, learner, prefs, clock().toISOString())
        return prefs
      })
    },
  }
}
