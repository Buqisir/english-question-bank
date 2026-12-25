// 背词「今天的一份」（GET /api/word-review/session，BUB-698）。取数在 runtime.mjs，算法在 plan.mjs，这里拼起来。
// 接口说明：Linear BUB-698。不给任何「积压、逾期、欠几天」的数：学生停几天回来，看到的只是今天这一份。
import { createEmptyCard, Rating, State } from 'ts-fsrs'
import { shortGloss } from '../../shared/word-books/shortGloss.mjs'
import { plainPos } from '../../shared/word-books/pos.mjs'
import { cardStateFromRow } from './store.mjs'
import { quizImageRank } from './wordBook.mjs'
import {
  DAY_MS, dailyCapacity, dayMode, loadCounter, localDayAfter, minutesFor, mixNewWords, orderChoices, PLAN, portion, secondsPerReview, spreadDue, startOfLocalDay,
} from './plan.mjs'

const KNOWN_STABILITY_DAYS = 21
const isKnown = (row) => row.state === State.Review && row.stability >= KNOWN_STABILITY_DAYS

/** 今天给哪几张：复习哪些、新词哪些、几分钟。背词页（buildSession）和首页的「今天几个」（planOf）都从这里来，不会对不上。 */
function pickToday({
  at, timeZone, more = false, prefs, wordBooks, scheduler, senseKeysOf, entryOf, cards, answersSince, answersBefore, glossOf,
}) {
  const dayStart = startOfLocalDay(at, timeZone)
  const tomorrow = localDayAfter(dayStart, 1, timeZone)
  const dayAfterTomorrow = localDayAfter(dayStart, 2, timeZone)
  const nowIso = at.toISOString()

  const keysOf = new Map(cards.map((row) => [row.id, senseKeysOf(row)]))
  /** 同一个词的几个意思一天只出一个，按词条认；没有词条的按词头认。 */
  const wordOfKey = (key) => `entry:${entryOf(key.slice('sense:'.length).split('#')[0])}`
  const wordOf = (row) => {
    const [key] = keysOf.get(row.id)
    if (key.startsWith('sense:')) return wordOfKey(key)
    return row.entry_id ? `entry:${entryOf(row.entry_id)}` : row.lexical_key
  }

  // 今天答过的卡：第一次答时是不是新词，最后一次答对没有。
  const today = new Map()
  for (const { card_id: id, rating, state_before: state } of answersSince(dayStart)) {
    today.set(id, { learned: today.get(id)?.learned ?? state === State.New, remembered: rating !== Rating.Again })
  }
  const learned = [...today.values()].filter((card) => card.learned).length
  const reviewed = today.size - learned

  // 用时和停了几天只看今天以前的，今天重进几次都一样。
  const earlier = answersBefore(dayStart, PLAN.ownPaceWindow * 2)
  const secondsEach = secondsPerReview(earlier.filter((row) => row.state_before !== State.New && row.duration_ms > 0)
    .slice(0, PLAN.ownPaceWindow).map((row) => row.duration_ms))
  const idleDays = earlier.length
    ? Math.round((Date.parse(dayStart) - Date.parse(startOfLocalDay(new Date(earlier[0].reviewed_at), timeZone))) / DAY_MS) - 1 : 0
  const capacity = dailyCapacity(prefs.dailyMinutes, secondsEach)

  const started = cards.filter((row) => row.state !== State.New)
  const waiting = started.filter((row) => !today.has(row.id) && row.due < tomorrow)
  const mode = dayMode({ idleDays, dueToday: waiting.length + reviewed, capacity })

  // 今天答对的不再出；最后一次答错的，到点就回来，不另占时间。
  const missed = started.filter((row) => today.get(row.id)?.remembered === false && row.due <= nowIso)
  const usedWords = new Set(cards.filter((row) => today.has(row.id)).map(wordOf))
  const takeWord = (word) => !usedWords.has(word) && Boolean(usedWords.add(word))
  const recall = new Map([...missed, ...waiting].map((row) => [row.id, scheduler.get_retrievability(cardStateFromRow(row), at, false)]))
  const byRecall = (a, b) => recall.get(b.id) - recall.get(a.id) || (a.id < b.id ? -1 : 1)
  const oneEach = [...waiting].sort(byRecall).filter((row) => takeWord(wordOf(row)))

  const shared = { minutes: prefs.dailyMinutes, secondsEach }
  const plan = portion({ ...shared, reviewed, learned, due: oneEach.length, mode })
  const reviews = more ? [] : [...missed, ...oneEach.slice(0, plan.reviews)].sort(byRecall).flatMap((row) => {
    if (row.source_kind !== 'notebook' || !glossOf) return [{ row, gloss: null }]
    const gloss = glossOf(row)
    return gloss.text ? [{ row, gloss }] : []
  })
  // 今天排不下的词，新词里也不出它的别的意思：usedWords 里留着。

  const owned = new Set([...keysOf.values()].flat())
  const fresh = cards.filter((row) => row.state === State.New && !today.has(row.id))
    .sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? -1 : 1) : a.created_at < b.created_at ? -1 : 1))
    .filter((row) => takeWord(wordOf(row)))
  const bookWords = wordBooks.list(prefs.books)
  const unseen = bookWords.filter(({ senseKey }) => !owned.has(senseKey) && takeWord(wordOfKey(senseKey)))
  // 释义只读可能用上的那几张：生词本里可能收了上千个。
  const readable = []
  for (const row of fresh) {
    if (readable.length === PLAN.newWordsPerDay) break
    const gloss = glossOf?.(row) ?? null
    if (!glossOf || gloss.text) readable.push({ row, gloss })
  }
  const newWords = mixNewWords(readable, unseen, mode === 'back' ? 0 : more ? PLAN.groupSize : plan.newWords)

  return {
    dayStart, tomorrow, dayAfterTomorrow, keysOf, mode, secondsEach, capacity, shared, started, reviews, newWords, bookWords,
    freshLeft: fresh.length + unseen.length - newWords.length,
    doneToday: { reviewed, learned },
    estimateMinutes: minutesFor({ reviews: reviews.length, newWords: newWords.length, secondsEach }),
  }
}

/**
 * 首页的「今天几个」：和 session 同一份，只数个数，不拼卡片内容。done：今天已经背了几个；bookWords：选了的词书一共几个词。
 * firstWord：还没背过的学生，词书第一个词是什么（首页小词卡上写它）；背过的不给。
 * 不读释义：没有释义的生词同步时已经收起，读不出的也已经剔掉。自动收词关着时没人收，才逐张读。
 */
export function planOf(input) {
  const { reviews, newWords, bookWords, started, estimateMinutes, doneToday } = pickToday({ ...input, glossOf: input.prefs.autoFromNotebook ? null : input.glossOf })
  const first = started.length ? null : bookWords[0]?.senseKey
  const firstWord = first ? input.wordBooks.read([first]).get(first)?.headword ?? null : null
  return { reviews: reviews.length, newWords: newWords.length, minutes: estimateMinutes, done: doneToday.reviewed + doneToday.learned, bookWords: bookWords.length, firstWord }
}

export function buildSession(input) {
  const { at, prefs, wordBooks, scheduler, sourceNames, maximumDays, cards } = input
  const {
    dayStart, tomorrow, dayAfterTomorrow, keysOf, mode, secondsEach, capacity, shared, started, reviews, newWords, bookWords, freshLeft, doneToday, estimateMinutes,
  } = pickToday(input)
  const wholeRows = input.fullCards([...reviews, ...newWords].flatMap(({ row }) => row?.id ?? []))
  const contents = wordBooks.read([...reviews.flatMap(({ row }) => keysOf.get(row.id)), ...newWords.flatMap(({ row, senseKey }) => (row ? keysOf.get(row.id) : senseKey))])
  const loadAround = loadCounter(cards.map((row) => Date.parse(row.due)).sort((a, b) => a - b))
  const nextIfGood = (state, cardId) => {
    const next = spreadDue(scheduler.next(state, at, Rating.Good).card, { cardId, from: at, loadAround, maximumDays }).due.toISOString()
    return next > tomorrow ? next : tomorrow
  }

  function sessionCard({ row = null, senseKey, gloss }) {
    const keys = row ? keysOf.get(row.id) : [senseKey]
    const content = keys.map((key) => contents.get(key)).find(Boolean) ?? null
    const full = gloss?.text ?? content?.glossFull ?? row?.gloss_zh ?? ''
    const short = content?.gloss ?? shortGloss(full)
    const choices = content ? orderChoices([
      { text: short, right: true, fromHeadword: null },
      ...content.distractors.map(({ text, fromHeadword }) => ({ text, right: false, fromHeadword })),
    ], keys[0], dayStart) : null
    const settled = row?.state === State.Review && row.scheduled_days >= PLAN.selfFromDays
    const wantsSelf = prefs.checkMode === 'self' || (prefs.checkMode === 'auto' && settled)
    const ranks = (content?.altImages ?? []).map((image) => quizImageRank(image, content.headword))
    const alternatives = (content?.altImages ?? []).filter((_, i) => ranks[i] === Math.min(...ranks))
    return {
      cardId: row?.id ?? null,
      senseKey: keys[0],
      source: row?.source_kind ?? 'course',
      headword: row?.source_kind === 'notebook' ? row.headword : content?.headword ?? row.headword,
      pos: plainPos(gloss?.pos ?? content?.pos),
      ipa: content?.ipa ?? { uk: null, us: row?.ipa ?? null },
      audio: content?.audio ?? null,
      gloss: short,
      glossFull: full,
      ask: wantsSelf || !choices ? 'self' : 'choice',
      choices,
      image: content?.image ?? null,
      altImage: alternatives.length ? alternatives[(row?.reps ?? 0) % alternatives.length] : null,
      example: exampleOf(row, content),
      nextIfGood: nextIfGood(row ? cardStateFromRow(row) : createEmptyCard(at), row?.id ?? senseKey),
      leech: (row?.lapses ?? 0) >= PLAN.leechLapses,
    }
  }

  /** 生词本的词用收词时的原句；词书的词用词书里的。 */
  function exampleOf(row, content) {
    if (content && row?.source_kind !== 'notebook') {
      const { from, ...sentence } = content.example
      return { ...sentence, from: from ? { label: sourceNames.sourceLabel(from), anchor: from } : null }
    }
    const { sense: _sense, placeId: _place, placeIds: _places, mergedIds: _merged, shown: _shown, ...anchor } = row.anchor
    return {
      en: row.sentence_text, zh: null, target: { start: row.target_start, end: row.target_end },
      from: anchor.paperId ? { label: sourceNames.sourceLabel(anchor), anchor } : null,
    }
  }

  const reviewCards = reviews.map(({ row, gloss }) => sessionCard({ row: wholeRows.get(row.id), gloss }))
  const newCards = newWords.map(({ row, gloss, senseKey }) => sessionCard({ row: row && wholeRows.get(row.id), gloss, senseKey }))

  // 明天：没排进今天的，加上今天做完后明天又到的。和今天一样按一天的量封顶。
  const inHand = new Set(reviewCards.map((card) => card.cardId))
  const dueTomorrow = started.filter((row) => !inHand.has(row.id) && row.due < dayAfterTomorrow).length
    + reviewCards.filter((card) => card.nextIfGood < dayAfterTomorrow).length + newCards.length
  const next = portion({ ...shared, reviewed: 0, learned: 0, due: dueTomorrow, mode: dayMode({ idleDays: 0, dueToday: dueTomorrow, capacity }) })
  next.newWords = Math.min(next.newWords, freshLeft)

  const learnedKeys = new Map(cards.filter((row) => row.reps > 0)
    .flatMap((row) => keysOf.get(row.id).map((key) => [key, isKnown(row)])))
  // 生词本：它自己的卡，加上和它共用的词书卡。
  const fromNotebook = cards.filter((row) => row.source_kind === 'notebook' || row.anchor.placeIds?.length)
  const inBook = bookWords.filter(({ senseKey }) => learnedKeys.has(senseKey))
  return {
    asOf: at.toISOString(),
    mode,
    prefs,
    estimateMinutes,
    doneToday,
    tomorrow: { count: next.reviews + next.newWords, minutes: minutesFor({ ...next, secondsEach }) },
    bookProgress: { learned: inBook.length, known: inBook.filter(({ senseKey }) => learnedKeys.get(senseKey)).length, total: bookWords.length },
    notebookProgress: { learned: fromNotebook.filter((row) => row.reps > 0).length, known: fromNotebook.filter(isKnown).length, total: fromNotebook.length },
    reviews: reviewCards,
    newWords: newCards,
  }
}
