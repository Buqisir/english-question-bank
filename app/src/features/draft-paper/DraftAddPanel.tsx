// 草稿卷右栏「加题」（第二轮线程 3，BUB-467）：在草稿卷里直接找题、加进这份卷，不用回首页。
//
// 复用首页的找题、结果行和加入键，不另写一套（Fable 12-10 说明第二节、第一轮验收 a）：
// - 搜：首页同一个本地检索 runConciergeSearch（关键词、篇名、话题、年份、地区），框是共用 SearchField（compact）。
// - 行：首页同一种结果行 ConciergePaperRow（卷名一行，展开后每篇一行：篇名 + 开头几个词 + 话题），按卷归组
//   （aggregatePaperResults）。一次只展开一套卷，默认展开第一套；「相似篇章」照首页在行下就地展开。
// - 加：行里的共用 DraftAddButton（紧凑档；加入后是「已加入 · 撤回」那块纸，和首页一致）。它从 DraftAddContext
//   拿「加入 / 撤回」，这里由工作台给一份「加进眼前这份卷」的实现（加在最后，记一步撤销）。
// - 题库：草稿卷页 App 不加载题库，右栏打开时自己拉一次（只一次）；拉的时候和拉失败各有一句（第一轮验收 5）。
// 搜之前不放说明小字（Owner 2026-12-08 嫌全站小字多）；没搜到给一句空态。
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { fetchQuestionGroups } from '../../services/questionGroups.ts'
import { fetchSimilarPassages } from '../../services/similarQuestions.ts'
import { SearchField } from '../../shared-ui/SearchField.tsx'
import { RowList } from '../../shared-ui/Row.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { DraftAddContext, type DraftAddActions } from '../../shared-ui/draftAddContext.ts'
import { EmptyState } from '../../shared-ui/EmptyState.tsx'
import { runConciergeSearch, type ConciergeSearchHit } from '../../concierge/conciergeSearch.ts'
import { aggregatePaperResults } from '../../concierge/aggregatePaperResults.ts'
import { ConciergePaperRow } from '../../concierge/ConciergePaperRow.tsx'
import type { SimilarPassagesRequestState } from '../similar-passages/SimilarPassagesPanel'
import { errorText } from '../shared/errorCopy.ts'
import type { QuestionGroupCard } from '../../domain/questionBank'

const RESULT_LIMIT = 30

export type DraftAddPanelProps = {
  questionGroups: QuestionGroupCard[]
  /** 已经在这份卷里的题组：行上直接是「已加入」。 */
  existingGroupIds: ReadonlySet<string>
  draftPaperId: string
  actions: DraftAddActions
}

type CorpusState = { kind: 'loading' } | { kind: 'ready' } | { kind: 'failed'; detail: string }

export function DraftAddPanel({ questionGroups, existingGroupIds, draftPaperId, actions }: DraftAddPanelProps): ReactNode {
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<ConciergeSearchHit[] | null>(null)
  const [searchedFor, setSearchedFor] = useState('')
  const [searching, setSearching] = useState(false)
  const [expandedPaperKey, setExpandedPaperKey] = useState<string | null>(null)
  const [corpus, setCorpus] = useState<QuestionGroupCard[]>(questionGroups)
  const [corpusState, setCorpusState] = useState<CorpusState>(questionGroups.length ? { kind: 'ready' } : { kind: 'loading' })
  const [similarGroupId, setSimilarGroupId] = useState<string | null>(null)
  const [similarRequest, setSimilarRequest] = useState<SimilarPassagesRequestState | null>(null)
  const requestRef = useRef(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const corpusRef = useRef<Promise<QuestionGroupCard[]> | null>(questionGroups.length ? Promise.resolve(questionGroups) : null)

  function loadCorpus(): Promise<QuestionGroupCard[]> {
    if (!corpusRef.current) {
      setCorpusState({ kind: 'loading' })
      corpusRef.current = fetchQuestionGroups().then((groups) => {
        setCorpus(groups)
        setCorpusState({ kind: 'ready' })
        return groups
      }, (error: unknown) => {
        corpusRef.current = null
        setCorpusState({ kind: 'failed', detail: errorText(error) })
        throw error
      })
    }
    return corpusRef.current
  }
  useEffect(() => {
    void loadCorpus().catch(() => {})
    // 只在右栏打开时拉一次。
  }, [])

  async function search(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault()
    const intent = query.trim()
    if (!intent) return
    const request = ++requestRef.current
    setSearching(true)
    try {
      let groups: QuestionGroupCard[]
      try {
        groups = await loadCorpus()
      } catch {
        return
      }
      if (request !== requestRef.current) return
      const outcome = await runConciergeSearch({ intent, questionGroups: groups })
      if (request !== requestRef.current) return
      const next = outcome.kind === 'results' ? outcome.hits.slice(0, RESULT_LIMIT) : []
      setHits(next)
      setSearchedFor(intent)
      setSimilarGroupId(null)
      setExpandedPaperKey(aggregatePaperResults(next)[0]?.key ?? null)
    } finally {
      if (request === requestRef.current) setSearching(false)
    }
  }

  // 行里的加入键读卡片上的 draftPaperButtonState / canAddToDraftPaper：题库是在别的卷当前时拉的，这两项按眼前这份卷重算
  // （第一轮验收 b：原来只改了前一项，别的卷里有的题在这里成了「暂不可组卷」）。只有排不出 PDF 的题才不能加。
  const project = useMemo(() => (group: QuestionGroupCard): QuestionGroupCard => {
    const state = existingGroupIds.has(group.id) ? 'in_current_draft' as const : group.printUnavailableReason ? 'disabled' as const : 'add' as const
    return { ...group, currentDraftPaperId: draftPaperId, draftPaperButtonState: state, canAddToDraftPaper: state === 'add' }
  }, [existingGroupIds, draftPaperId])
  const papers = useMemo(() => aggregatePaperResults((hits ?? []).map((hit) => ({ ...hit, group: project(hit.group) }))), [hits, project])
  const groupById = useMemo(() => new Map(corpus.map((group) => [group.id, project(group)])), [corpus, project])
  const highlightTerms = useMemo(() => searchedFor.split(/\s+/).filter(Boolean), [searchedFor])

  async function loadSimilar(groupId: string) {
    setSimilarRequest({ status: 'loading' })
    try {
      const data = await fetchSimilarPassages(groupId)
      setSimilarRequest({ status: 'ready', data })
    } catch (error) {
      setSimilarRequest({ status: 'error', message: `相似篇章没加载出来：${errorText(error)}` })
    }
  }
  function toggleSimilar(groupId: string) {
    if (similarGroupId === groupId) {
      setSimilarGroupId(null)
      return
    }
    setSimilarGroupId(groupId)
    void loadSimilar(groupId)
  }

  return (
    <DraftAddContext.Provider value={actions}>
      <div className="draft-add-panel">
        <SearchField
          tier="compact"
          label="找题"
          placeholder="篇名、话题、年份、地区"
          value={query}
          onValueChange={setQuery}
          onSubmit={(event) => void search(event)}
          submitLabel="找题"
          submitDisabled={!query.trim()}
          submitBusy={searching}
          loading={searching}
          inputRef={inputRef}
          onClear={() => {
            setQuery('')
            setHits(null)
            inputRef.current?.focus()
          }}
          clearLabel="清空"
          autoFocus
        />
        {corpusState.kind === 'loading' && hits === null && (
          <Notice kind="waiting" className="draft-add-status">正在载入题库</Notice>
        )}
        {corpusState.kind === 'failed' && (
          <Notice
            kind="error"
            className="draft-add-status"
            detail={corpusState.detail}
            action={{ label: '重试', onClick: () => void loadCorpus().catch(() => {}) }}
          >
            题库没载入
          </Notice>
        )}
        {corpusState.kind !== 'failed' && hits && hits.length === 0 && (
          <EmptyState illustration="board-list">{`没有找到「${searchedFor}」相关的题组，换个词试试。`}</EmptyState>
        )}
        {papers.length > 0 && (
          <RowList className="draft-add-results" aria-label={`「${searchedFor}」的结果`}>
            {papers.map((paper) => (
              <li key={paper.key}>
                <ConciergePaperRow
                  paper={paper}
                  expanded={expandedPaperKey === paper.key}
                  onTogglePaper={(key) => setExpandedPaperKey((current) => current === key ? null : key)}
                  highlightTerms={highlightTerms}
                  questionGroupById={groupById}
                  expandedSimilarGroupId={similarGroupId}
                  similarPassagesRequest={similarRequest}
                  onToggleSimilar={toggleSimilar}
                  onRetrySimilar={() => similarGroupId && void loadSimilar(similarGroupId)}
                />
              </li>
            ))}
          </RowList>
        )}
      </div>
    </DraftAddContext.Provider>
  )
}
