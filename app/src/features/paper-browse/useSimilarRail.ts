// 整卷页「配相似 / 相似篇章」：取结果、勾选、加入草稿卷（useSimilarRail）；地址带 similar=1 时自动打开（useSimilarDeepLink）。
// 分成两个是为了让深链接的 effect 仍排在讲评预选那条之后。
import { useEffect, useRef, useState, type RefObject } from 'react'
import type { AuthLease } from '../../auth/session.ts'
import { capturePaperBrowseDraftRead, type PaperBrowseDraftClock, type PaperBrowseDraftRead } from '../../auth/paperBrowseBoot.ts'
import type { PaperAssetV1 } from '../../domain/paperAsset.ts'
import type { QuestionGroupCard } from '../../domain/questionBank'
import { fetchSimilarPassages, fetchSimilarQuestions } from '../../services/similarQuestions.ts'
import { errorText } from '../shared/errorCopy'
import type { LectureSelection } from './lectureSelection.ts'
import type { SimilarRailRequestState, SimilarToast } from './SimilarQuestionsRailView'

// similar-rail (E2): the four groupTypes E1's engine supports (program.md
// Q5 — writing excluded, no facet). Keys are the paper-asset (camelCase)
// groupType — the value the CTA gate already has on hand, decoupling
// display text from the API response's DB-style (snake_case) groupType.
export const SIMILAR_SUPPORTED_GROUP_TYPES = new Set(['reading', 'cloze', 'sevenChoices', 'grammarFill'])

export const SIMILAR_GROUP_TYPE_LABEL: Record<string, string> = {
  reading: '阅读理解',
  cloze: '完形填空',
  sevenChoices: '七选五',
  grammarFill: '语法填空',
}

// similar-passages-entry (E6): program.md §配方 v2 表——one-line summary
// per groupType, purely presentational (real ordering/scoring lives
// server-side in similarQuestions.mjs). cloze/sevenChoices now describe the
// 篇章相似 recipe (their small-question recipe retired to passages-only,
// v2); reading/grammarFill describe the v2 小题相似 recipe (density scoring
// removed entirely).
export const SIMILAR_RECIPE_SUMMARY: Record<string, string> = {
  reading: '同小题题型命中 → 同话题优先',
  cloze: '同话题硬门槛 → 真题优先 → 年份新优先',
  sevenChoices: '同话题硬门槛 → 真题优先 → 年份新优先',
  grammarFill: '同语法考点命中（谓语相似/非谓语角色/其它考点）→ 同话题优先',
}

// similar-passages-entry (E6): cloze/sevenChoices retired their
// small-question recipe entirely (program.md §配方 v2) — the讲评态「配相似」
// CTA now calls POST /api/similar-passages (seed = the whole group) for
// these two groupTypes instead of POST /api/similar-questions.
export const SIMILAR_PASSAGES_MODE_GROUP_TYPES = new Set(['cloze', 'sevenChoices'])


// similar-rail (E2/E6): a snapshot of the seed that a fetch was made for,
// captured at CTA-click time — kept separate from the live `lectureSelection`
// so the result view (and its retry button) stay put until the user returns
// or clicks another question.
//
// `mode` (E6): cloze/sevenChoices now seed POST /api/similar-passages by
// `groupId` (篇章相似); reading/grammarFill still seed POST
// /api/similar-questions by `questionId` (小题相似, unchanged).
type SimilarSeedSnapshot = {
  mode: 'questions' | 'passages'
  questionId: string
  groupId: string
  groupTitle: string
  questionNo: number | null
  groupTypeLabel: string
  recipeSummary: string
}

/** App.addGroupsToBasket 的结果。 */
export type AddGroupsOutcome =
  | { kind: 'added'; addedIds: string[] }
  | { kind: 'failed'; addedIds: string[]; failedIds: string[]; unknownIds?: string[]; message: string }
  | { kind: 'blocked'; reason: string }
  | { kind: 'opened' }
  | { kind: 'none' }

export function useSimilarRail({ authLease, draftReadClock, onSimilarCards, questionGroupById, onAddGroupsToBasket }: {
  authLease: AuthLease | null
  draftReadClock: PaperBrowseDraftClock | undefined
  onSimilarCards: ((cards: QuestionGroupCard[], read: PaperBrowseDraftRead) => void) | undefined
  questionGroupById: Map<string, QuestionGroupCard>
  onAddGroupsToBasket: (groups: QuestionGroupCard[]) => Promise<AddGroupsOutcome>
}) {
  // similar-rail (E2): 讲评栏 body 的视图态 — 'analysis'(解析)/'similar'
  // (配相似结果列表)。只在 selectLectureQuestion 换题或用户点「返回解析」
  // 时回落到 'analysis'。滚动不改这个态。
  const [similarView, setSimilarView] = useState<'analysis' | 'similar'>('analysis')
  const [similarSeed, setSimilarSeed] = useState<SimilarSeedSnapshot | null>(null)
  const [similarRequest, setSimilarRequest] = useState<SimilarRailRequestState>({ status: 'loading' })
  const similarAbortRef = useRef<AbortController | null>(null)
  useEffect(() => {
    if (similarView === 'analysis') similarAbortRef.current?.abort()
  }, [similarView])
  const [similarSelectedGroupIds, setSimilarSelectedGroupIds] = useState<Set<string>>(new Set())
  const [similarToast, setSimilarToast] = useState<SimilarToast | null>(null)
  const similarAddPendingRef = useRef(false)
  // similar=1 waits for the entry question to become the live selection.
  const similarDeepLinkAppliedRef = useRef(false)

  // similar-rail (E2/E6): loads once per CTA click / retry — 请求纪律 (plan
  // point 6): never on selection, never prefetched. `seed.mode` picks the
  // endpoint: cloze/sevenChoices seed POST /api/similar-passages by groupId
  // (小题相似已下线), reading/grammarFill still seed POST
  // /api/similar-questions by questionId (unchanged v2 recipe).
  async function loadSimilar(seed: SimilarSeedSnapshot): Promise<void> {
    similarAbortRef.current?.abort()
    const controller = new AbortController()
    similarAbortRef.current = controller
    const signal = authLease ? AbortSignal.any([controller.signal, authLease.generation]) : controller.signal
    const read = draftReadClock && capturePaperBrowseDraftRead(draftReadClock)
    setSimilarRequest({ status: 'loading' })
    try {
      const data = seed.mode === 'passages'
        ? { kind: 'passages' as const, response: await fetchSimilarPassages(seed.groupId, undefined, signal) }
        : { kind: 'questions' as const, response: await fetchSimilarQuestions(seed.questionId, undefined, signal) }
      if (signal.aborted) return
      if (read) onSimilarCards?.(data.response.groupCards ?? [], read)
      setSimilarRequest({ status: 'ready', data })
    } catch (error) {
      if (signal.aborted) return
      setSimilarRequest({
        status: 'error',
        message: `${seed.mode === 'passages' ? '相似篇章' : '相似题'}没加载出来：${errorText(error)}`,
      })
    }
  }

  function handleSimilarCtaClick(seed: SimilarSeedSnapshot): void {
    setSimilarSeed(seed)
    setSimilarView('similar')
    setSimilarSelectedGroupIds(new Set())
    void loadSimilar(seed)
  }

  function handleSimilarRetry(): void {
    if (!similarSeed) return
    void loadSimilar(similarSeed)
  }

  function handleSimilarToggleGroup(groupId: string): void {
    setSimilarSelectedGroupIds((prev) => {
      const next = new Set(prev)
      if (next.has(groupId)) next.delete(groupId)
      else next.add(groupId)
      return next
    })
  }

  // 原来不等加入结果就说「已把 N 篇加入草稿卷」，加入失败时另弹一个浏览器警告框（两句互相打架）。
  // 现在等结果：成功说加入了几篇（2.2 秒后收起）；没加入的照登原话、留着勾选、给「重试」，不自动收起。
  async function handleSimilarAddToDraft(ids: Iterable<string>, retry = false): Promise<void> {
    if (similarAddPendingRef.current) return
    const cards = Array.from(ids, groupId => questionGroupById.get(groupId))
      .filter((card): card is QuestionGroupCard => Boolean(card))
      .filter(card => !retry || (card.draftPaperButtonState === 'add' && card.canAddToDraftPaper))
    if (cards.length === 0) {
      if (retry) setSimilarToast(null)
      return
    }
    similarAddPendingRef.current = true
    setSimilarToast(null)
    let outcome
    try {
      outcome = await onAddGroupsToBasket(cards)
    } finally {
      similarAddPendingRef.current = false
    }
    if (outcome.kind === 'failed') {
      setSimilarSelectedGroupIds(new Set(outcome.failedIds))
      setSimilarToast({
        kind: 'error',
        text: outcome.unknownIds?.length
          ? [outcome.addedIds.length && `已加入 ${outcome.addedIds.length} 篇`,
            outcome.failedIds.length && `${outcome.failedIds.length} 篇没加入`,
            `${outcome.unknownIds.length} 篇待核实`].filter(Boolean).join('，')
          : outcome.addedIds.length > 0
            ? `加入了 ${outcome.addedIds.length} 篇，${outcome.failedIds.length} 篇没加入，还勾着`
            : `${outcome.failedIds.length} 篇没加入草稿卷，还勾着`,
        detail: outcome.message,
        retryIds: outcome.failedIds,
      })
      return
    }
    if (outcome.kind === 'blocked') {
      setSimilarToast({ kind: 'error', text: '没加入草稿卷', detail: outcome.reason })
      return
    }
    setSimilarSelectedGroupIds(new Set())
    if (outcome.kind !== 'added') return
    setSimilarToast({ kind: 'success', text: `已把 ${outcome.addedIds.length} 篇加入草稿卷，题目一并带上` })
  }

  return {
    similarView, setSimilarView, similarSeed, similarRequest, similarSelectedGroupIds, similarToast, setSimilarToast,
    similarAbortRef, similarDeepLinkAppliedRef,
    handleSimilarCtaClick, handleSimilarRetry, handleSimilarToggleGroup, handleSimilarAddToDraft,
  }
}

export function useSimilarDeepLink({ similar, lecture, lectureOpen, questionId, focusGroupId, loading, settledTargetKey, productTargetKey, asset, lectureSelection,
  similarDeepLinkAppliedRef, handleSimilarCtaClick }: {
  similar: boolean | undefined
  lecture: boolean | undefined
  lectureOpen: boolean
  questionId: string | null | undefined
  focusGroupId: string | null | undefined
  loading: boolean
  settledTargetKey: string | null
  productTargetKey: string
  asset: PaperAssetV1 | null
  lectureSelection: LectureSelection | null
  similarDeepLinkAppliedRef: RefObject<boolean>
  handleSimilarCtaClick: (seed: SimilarSeedSnapshot) => void
}): void {
  // similar-entrypoints (E3) / similar-passages-entry (E6): 入口带态
  // `similar=1` 自动打开配相似——一次性（ref guard），且必须等
  // PaperBrowsePage.tsx 的预选 effect 把 lectureSelection 真正落到入口预选的题上才触发（种子快照需要
  // lectureSelection.groupId 对应的 group 才能构造，与「换题时讲评栏 body
  // 回落到解析态」的既有联动天然对齐）。走与 CTA 完全相同的路径
  // （handleSimilarCtaClick 本身），不另写一份种子构造。不支持题型 /
  // questionId 查无此题：静默降级——标记一次性已处理但不触发，讲评态照常
  // 打开，URL 的 `similar` 参数会在 PaperBrowsePage.tsx 的 replaceState effect
  // 同步时被清掉（不写 similar=1，因为 similarView 从未变成 'similar'）。
  //
  // legacy 自愈 (E6 verify ⑤): cloze/sevenChoices 的旧 `similar=1` 深链
  // （E3 时代由详情页/搜索卡生成，那两处入口已退役自身的深链生成，但已经
  // 分享/收藏出去的旧链接仍然存在）现在走 passages 模式，而不是命中服务端
  // 已下线的小题相似 400——CTA 本身已经按 groupType 分流，这里复用同一条
  // 分流，深链因此天然自愈，不需要专门判断"这是旧链接"。
  useEffect(() => {
    if (similarDeepLinkAppliedRef.current) return
    if (!similar || !lecture || !lectureOpen || !questionId) return
    if (loading || settledTargetKey !== productTargetKey || !asset) return
    const questionMeta = asset.content.questions[questionId]
    if (!questionMeta) {
      similarDeepLinkAppliedRef.current = true // 查无此题 — 静默降级
      return
    }
    const targetGroupId = focusGroupId || questionMeta.groupId
    const group = targetGroupId ? asset.content.groups[targetGroupId] : undefined
    if (!group || !SIMILAR_SUPPORTED_GROUP_TYPES.has(group.groupType)) {
      similarDeepLinkAppliedRef.current = true // 不支持题型 — 静默降级
      return
    }
    // 等选中真正落到这道题（PaperBrowsePage.tsx 的预选 effect 落地）。
    if (!lectureSelection || lectureSelection.groupId !== targetGroupId || lectureSelection.questionId !== questionId) {
      return
    }
    similarDeepLinkAppliedRef.current = true
    const deepLinkMode = SIMILAR_PASSAGES_MODE_GROUP_TYPES.has(group.groupType) ? 'passages' : 'questions'
    handleSimilarCtaClick({
      mode: deepLinkMode,
      questionId,
      groupId: targetGroupId,
      groupTitle: group.title,
      // 篇章模式种子=整个题组，不带题号（CR SW-2）
      questionNo: deepLinkMode === 'passages' ? null : questionMeta.questionNo ?? null,
      groupTypeLabel: SIMILAR_GROUP_TYPE_LABEL[group.groupType] ?? group.groupType,
      recipeSummary: SIMILAR_RECIPE_SUMMARY[group.groupType] ?? '',
    })
  }, [similar, lecture, lectureOpen, questionId, focusGroupId, loading, settledTargetKey, productTargetKey, asset, lectureSelection])
}
