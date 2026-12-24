/**
 * useConciergeDesk — owns AI 取题台 V1.1 state.
 *
 * V1.1 IA:
 *   - User searches in natural language (existing runConciergeSearch).
 *   - The hits are aggregated client-side into "来源卷 / 试卷" rows
 *     (see aggregatePaperResults).
 *   - The desk expands ONE paper at a time (`expandedPaperKey`).
 *   - Expanding a paper does NOT fetch question-group detail. We render the
 *     groups inside the paper card from the cards we already have.
 *
 * Public surface:
 *   - retrieval: a stable view object with the current 取题流 state.
 *   - actions:   a stable action object with the 取题流 commands.
 *
 * App.tsx wires `retrieval` + `actions` straight through to ConciergeDesk and
 * never reads the internal flat fields. This keeps the Retrieval Module's
 * internals (paper buckets, expansion key) opaque to App. (similar-entrypoints
 * E3 retired the old text-search-fill 找类似 flow that used to live here —
 * 配相似 is now a plain deep-link owned by ConciergeGroupCard, not a hook
 * action.)
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { QuestionGroupCard } from '../domain/questionBank.ts'
import {
  runConciergeSearch,
  type ConciergeSearchHit,
  type ConciergeSearchHints,
  type ConciergeSearchOutcome,
} from './conciergeSearch.ts'
import { fetchGroupSearch } from '../services/groupSearch.ts'
import { aggregatePaperResults, type PaperResult } from './aggregatePaperResults.ts'
import { errorCopy, errorText } from '../features/shared/errorCopy.ts'
import { isPassageLocateQuery } from '../../../shared/passage-locate/fingerprint.mjs'
import { locatePassage } from '../services/passageLocate.ts'
import { passageLocateHits, shouldUsePassageLocate } from './passageLocateHits.ts'
import { PASSAGE_PAGE_SIZE, type ResultsView } from './resultsView.ts'
import { createSearchTrail } from './searchTrail.ts'
import { sendSearchLog } from '../services/searchLog.ts'

// 每次搜索记一条，之后点开、加入草稿卷接着记在同一次搜索上（BUB-631）。放在模块里：页面每次打开一个随机 visit。
const searchTrail = createSearchTrail({ send: sendSearchLog })

export type ConciergeDeskState =
  | { kind: 'empty' }
  | { kind: 'loading'; query: string; mode?: 'locate' }
  | { kind: 'results'; hits: ConciergeSearchHit[]; assistantMessage: string; query: string; usedFallback: boolean; fallbackReason?: string; hints?: ConciergeSearchHints; mode?: 'locate' }
  | { kind: 'clarification'; question: string; assistantMessage: string; pendingQuery: string }
  | { kind: 'error'; message: string; query: string }

export type UseConciergeDeskInput = {
  enabled?: boolean
  questionGroups: QuestionGroupCard[]
  /** Test seam — replace network call. */
  searchOverride?: typeof runConciergeSearch
  /** Test seam — replace the 找原卷 network call. */
  locateOverride?: typeof locatePassage
}

/** View slice of the 取题流: read-only render input for ConciergeDesk. */
export type ConciergeRetrievalView = {
  intent: string
  state: ConciergeDeskState
  liveHits: ConciergeSearchHit[]
  paperResults: PaperResult[]
  expandedPaperKey: string | null
  /** 老师自己按过「按卷看 / 按篇章看」；没按过是 null，按默认来（resultsView.ts）。换一次搜索就清掉。 */
  pickedView: ResultsView | null
  /** 按篇章看时摊开了多少篇。加入草稿卷、进详情再回来都不变，换一次搜索才回到第一批。 */
  passageLimit: number
}

/** Action slice of the 取题流: every command ConciergeDesk can fire. */
export type ConciergeRetrievalActions = {
  setIntent: (value: string) => void
  submit: (intentOverride?: string) => Promise<void>
  togglePaper: (paperKey: string) => void
  pickView: (view: ResultsView) => void
  showMorePassages: () => void
  reset: () => void
  /** 从这次搜索的结果里点开了一个题组 / 一份整卷，或者把它加入了草稿卷：只记录，不改界面（BUB-631）。 */
  noteOpened: (groupId: string, paperId?: string | null) => void
  notePaperOpened: (paperId: string) => void
  startAddNote: () => (groupId: string, paperId?: string | null) => void
}

export type UseConciergeDeskResult = {
  retrieval: ConciergeRetrievalView
  actions: ConciergeRetrievalActions
}

export function useConciergeDesk(input: UseConciergeDeskInput): UseConciergeDeskResult {
  const [intent, setIntent] = useState('')
  const [state, setState] = useState<ConciergeDeskState>({ kind: 'empty' })
  const [expandedPaperKey, setExpandedPaperKey] = useState<string | null>(null)
  const [pickedView, setPickedView] = useState<ResultsView | null>(null)
  const [passageLimit, setPassageLimit] = useState(PASSAGE_PAGE_SIZE)
  // Reset/new submissions revoke older requests, including their error paths.
  // Keep this synchronous: clearing the input must win before a response settles.
  const searchRequestRef = useRef(0)
  useEffect(() => () => {
    searchRequestRef.current += 1
  }, [])
  // Single-paper auto-expand: when a fresh result set resolves to exactly one
  // bucket, open it ONCE. After that, the user's explicit collapse (set to
  // null via togglePaper) wins — do not snap it back open. We track which
  // result set we already auto-expanded for via a ref keyed on the lone bucket.
  const lastAutoExpandKeyRef = useRef<string | null>(null)

  const clearExpansion = useCallback(() => {
    setExpandedPaperKey(null)
    setPickedView(null)
    setPassageLimit(PASSAGE_PAGE_SIZE)
    lastAutoExpandKeyRef.current = null
  }, [])

  const latestGroupById = useMemo(
    () => new Map(input.questionGroups.map((group) => [group.id, group])),
    [input.questionGroups],
  )

  // Aggregate hits → paper buckets. Hits keep the query/reason context, but
  // the card data itself must stay live so add-to-draft state can update in
  // the existing result list without forcing the teacher to search again.
  const liveHits = useMemo<ConciergeSearchHit[]>(() => {
    if (state.kind !== 'results') return []
    return state.hits.map(hit => ({
      ...hit,
      group: latestGroupById.get(hit.group.id) ?? {
        ...hit.group,
        currentDraftPaperId: null,
        draftPaperButtonState: 'disabled',
        canAddToDraftPaper: false,
        printUnavailableReason: null,
      },
    }))
  }, [latestGroupById, state])
  const paperResults = useMemo(() => aggregatePaperResults(liveHits), [liveHits])

  // 找原卷（F1）不自动展开：收着的卷行才显示命中的原文句子，展开后换成整卷篇章列表。
  const locateResults = state.kind === 'results' && state.mode === 'locate'
  useEffect(() => {
    if (paperResults.length === 1 && !locateResults) {
      const onlyKey = paperResults[0].key
      if (lastAutoExpandKeyRef.current !== onlyKey) {
        lastAutoExpandKeyRef.current = onlyKey
        setExpandedPaperKey(onlyKey)
      }
      return
    }
    // Multi-bucket / empty → forget the auto-expand sentinel so a future
    // single-bucket search can auto-open again.
    lastAutoExpandKeyRef.current = null
  }, [paperResults, locateResults])

  const togglePaper = useCallback((paperKey: string) => {
    // Toggle: if already expanded, collapse; otherwise switch to this one.
    // The expanded paper renders directly from the cards we already have.
    setExpandedPaperKey((current) => (current === paperKey ? null : paperKey))
  }, [])

  const showMorePassages = useCallback(() => setPassageLimit(count => count + PASSAGE_PAGE_SIZE), [])

  const runSearch = useCallback(
    async (rawIntent: string, pendingQuery: string | null) => {
      const requestId = ++searchRequestRef.current
      const trimmed = rawIntent.trim()
      searchTrail.clear()
      if (!trimmed) {
        setState({ kind: 'empty' })
        clearExpansion()
        return
      }
      // 贴来一段英文（≥ 8 个英文词）：先按原文找原卷（F1）。侧库没开或还在建时照旧找题。
      const locate = !pendingQuery && isPassageLocateQuery(trimmed)
      setState(locate ? { kind: 'loading', query: trimmed, mode: 'locate' } : { kind: 'loading', query: trimmed })
      clearExpansion()
      try {
        // 找原卷接口出错（限速、侧库打不开）、没建好或 0 命中时都照旧走原来的找题（老师也会用英文长句描述要找的题）；
        // 原找题也没结果，才说「库里没找到这段原文」。
        let locateWasReady = false
        if (locate) {
          const located = await (input.locateOverride || locatePassage)(trimmed).catch(() => null)
          if (requestId !== searchRequestRef.current) return
          const hits = located ? passageLocateHits(located, latestGroupById) : []
          if (located && shouldUsePassageLocate(located, hits)) {
            setState({ kind: 'results', mode: 'locate', hits, assistantMessage: '', query: trimmed, usedFallback: false })
            searchTrail.begin({ query: trimmed, source: 'locate', hits })
            return
          }
          locateWasReady = located?.state === 'ready'
        }
        const search = input.searchOverride || runConciergeSearch
        const outcome: ConciergeSearchOutcome = await search({
          intent: trimmed,
          pendingQuery,
          questionGroups: input.questionGroups,
          // BUB-502: the server's lexical index first; null (warming, offline, rate-limited) → local ranking.
          serverSearch: fetchGroupSearch,
        })
        if (requestId !== searchRequestRef.current) return
        if (outcome.kind === 'clarification') {
          setState({
            kind: 'clarification',
            question: outcome.clarificationQuestion,
            assistantMessage: outcome.assistantMessage,
            pendingQuery: outcome.query,
          })
          return
        }
        searchTrail.begin({
          query: trimmed,
          source: outcome.source === 'server' ? 'server' : 'local',
          hits: outcome.hits,
          relaxed: outcome.source === 'server' ? outcome.hints?.relaxed : undefined,
          weak: outcome.source === 'fallback' && outcome.allWeak,
        })
        if (locateWasReady && outcome.hits.length === 0) {
          setState({ kind: 'results', mode: 'locate', hits: [], assistantMessage: '', query: trimmed, usedFallback: false })
          return
        }
        setState({
          kind: 'results',
          hits: outcome.hits,
          assistantMessage: outcome.assistantMessage,
          query: outcome.query,
          usedFallback: outcome.source === 'fallback',
          // cut m0-5-ai-daily-limit (C5): the notice bar needs the reason to keep
          // the daily-limit explanation visible even when the all-weak honest-degrade
          // line would otherwise replace it (see pickResultsNoticeLine).
          fallbackReason: outcome.source === 'fallback' ? outcome.fallbackReason : undefined,
          hints: outcome.source === 'server' ? outcome.hints : undefined,
        })
      } catch (error) {
        if (requestId !== searchRequestRef.current) return
        const message = error instanceof Error ? error.message : String(error)
        if (typeof console !== 'undefined' && console.warn) {
          console.warn('[concierge] desk submit failed:', message)
        }
        // 前半句已经说「搜索没连上」，暂时没连上时不再接同义的后半句。
        setState({ kind: 'error', message: errorCopy(error).kind === 'temporary' ? '' : errorText(error), query: trimmed })
      }
    },
    [
      clearExpansion,
      input.questionGroups,
      input.searchOverride,
      input.locateOverride,
      latestGroupById,
    ],
  )

  const submit = useCallback(
    async (intentOverride?: string) => {
      const value = intentOverride !== undefined ? intentOverride : intent
      const pendingQuery = state.kind === 'clarification' ? state.pendingQuery : null
      // Cut ⑥: keep the query in the input after submit. Natural-language
      // retrieval is iterative — the teacher edits the same sentence to
      // narrow/refine, so clearing it on every submit threw away the exact
      // text they need to tweak.
      setIntent(value)
      await runSearch(value, pendingQuery)
    },
    [intent, runSearch, state],
  )

  const reset = useCallback(() => {
    searchRequestRef.current += 1
    searchTrail.clear()
    setIntent('')
    setState({ kind: 'empty' })
    clearExpansion()
  }, [clearExpansion])

  const retrieval = useMemo<ConciergeRetrievalView>(
    () => ({
      intent,
      state,
      liveHits,
      paperResults,
      expandedPaperKey,
      pickedView,
      passageLimit,
    }),
    [intent, state, liveHits, paperResults, expandedPaperKey, pickedView, passageLimit],
  )

  const actions = useMemo<ConciergeRetrievalActions>(
    () => ({
      setIntent,
      submit,
      togglePaper,
      pickView: setPickedView,
      showMorePassages,
      reset,
      noteOpened: searchTrail.opened,
      notePaperOpened: searchTrail.paperOpened,
      startAddNote: searchTrail.startAdd,
    }),
    [setIntent, submit, togglePaper, showMorePassages, reset],
  )

  return {
    retrieval,
    actions,
  }
}
