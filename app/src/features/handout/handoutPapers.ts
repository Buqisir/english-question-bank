// 讲义台用的「站里已发布的卷」：题组卡片按卷归拢（站内资源面板、一键成稿讲评都用）。
import { useEffect, useMemo, useState } from 'react'
import type { QuestionGroupCard } from '../../domain/questionBank'
import { groupDisplayName, groupSlot, sortByPaperOrder, type GroupNameInput } from '../../domain/groupDisplayName'
import { fetchQuestionGroups } from '../../services/questionGroups'
import { apiFetch, apiPath } from '../../services/httpClient'

export type HandoutPaperRef = { paperId: string; title: string; groups: QuestionGroupCard[] }

// 题组标题存的是导题的内部键（reading.a、listening.short-dialogue，或「卷名 + 内部键」），是统一写法、不改数据。
// 讲义台和整卷页、题组详情一样用站内的显示名（groupDisplayName），不直接印 title。
const SLUG_TITLE = /^[a-z0-9]+(?:[.\-_][a-z0-9]+)+$/
const SLUG_TAIL = /\s+([a-z0-9]+(?:[.\-_][a-z0-9]+)*)$/

/** 标题里的内部键（整串是键，或「…试题 reading.a」这种卷名后面跟键）；不是键返回 null。 */
function internalKey(text: string | null | undefined): string | null {
  const raw = String(text ?? '').trim()
  if (!raw) return null
  if (SLUG_TITLE.test(raw) || /^(cloze|writing|listening|reading)$/u.test(raw)) return raw
  const tail = SLUG_TAIL.exec(raw)?.[1]
  return tail && /试题|试卷|考试/u.test(raw) ? tail : null
}

type NamedGroup = GroupNameInput & { passage?: { title?: string | null } | null }

/** 真的篇章标题（不是内部键）；没有返回空。 */
// 只是「题位名」（Reading A、应用文写作）、「卷名 + 题位」（…试题卷与参考答案 七选五）的标题也不算篇章标题。
export function realGroupTitle(group: NamedGroup): string {
  const isSlotName = (text: string) => !!groupSlot({ groupType: group.groupType, title: text })
  // 卷面的部分、节标题（「第二部分 阅读 / 第一节 阅读理解」）也不是。
  const isPaperAndSlot = (text: string) => /(试题|试卷|考试)[^\s]*\s+\S+$/u.test(text) || /第[一二三四五六七八九十\d]+(部分|节)/u.test(text)
  return [group.passage?.title, group.passageTitle, group.title].map(text => String(text ?? '').trim())
    .find(text => text && !internalKey(text) && !isSlotName(text) && !isPaperAndSlot(text)) ?? ''
}

/** 认得卷面位置就用站内显示名（「阅读 A」「听力第一节」「应用文写作」），认不得返回空。 */
export function groupSlotLabel(group: NamedGroup): string {
  const input = { ...group, slotId: group.slotId ?? internalKey(group.title) ?? internalKey(group.passageTitle) }
  return groupSlot(input) ? groupDisplayName(input) : ''
}

/** 资源面板里的题组名：站内显示名优先，认不得用篇章标题（只改讲义台的显示，全站卡片数据不动）。 */
export function groupName(card: QuestionGroupCard) {
  return groupSlotLabel(card) || realGroupTitle(card) || card.section
}

export function usePublishedPapers() {
  const [cards, setCards] = useState<QuestionGroupCard[] | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    fetchQuestionGroups().then((list) => { if (live) setCards(list) }).catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [])
  const papers = useMemo(() => {
    const byPaper = new Map<string, HandoutPaperRef>()
    for (const card of cards ?? []) {
      const paperId = card.canonicalPaperId
      if (!paperId) continue
      const paper = byPaper.get(paperId) ?? { paperId, title: card.paperName || card.source, groups: [] }
      paper.groups.push(card)
      byPaper.set(paperId, paper)
    }
    // 每份卷的题组按卷面顺序（听力、阅读 A–D、七选五、完形、语法填空、写作），和整卷页同一排法。
    return [...byPaper.values()].map(paper => ({ ...paper, groups: sortByPaperOrder(paper.groups, card => ({ ...card, slotId: internalKey(card.title) ?? internalKey(card.passageTitle) })) }))
  }, [cards])
  return { papers, loading: cards === null && !failed, failed }
}


// ---------- 有没有解析（规划 12-19：大多数卷没有阅读等题型的解析，Owner 选了不补） ----------
// full：卷里每种题型都有分析；partial：只有部分题型有（多半只有听力）；none：都没有。还没取到时不在表里。
export type AnalysisCoverage = 'full' | 'partial' | 'none'
type CoverageEntry = { has: string[]; needs: string[]; examples?: Record<string, number> }

let coverageRequest: { key: string; promise: Promise<Record<string, CoverageEntry>> } | null = null

function fetchCoverage(paperIds: string[]) {
  const key = [...paperIds].sort().join(',')
  if (coverageRequest?.key !== key) {
    const promise = apiFetch(apiPath('/api/workshop/lecture-coverage'), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paperIds }),
    }).then(response => (response.ok ? response.json() : { papers: {} })).then(body => (body?.papers ?? {}) as Record<string, CoverageEntry>)
      .catch(() => ({}))
    coverageRequest = { key, promise }
  }
  return coverageRequest.promise
}

export function useAnalysisCoverage(papers: HandoutPaperRef[]) {
  return usePaperCoverage(papers).coverage
}

/** 每份卷有没有解析，和阅读、完形题组各有几道能做成例题卡的小题（groupId → 数；没取到时不在表里）。 */
export function usePaperCoverage(papers: HandoutPaperRef[]) {
  const ids = useMemo(() => papers.map(paper => paper.paperId), [papers])
  const [state, setState] = useState<{ coverage: Map<string, AnalysisCoverage>; examples: Map<string, number> }>(() => ({ coverage: new Map(), examples: new Map() }))
  useEffect(() => {
    if (!ids.length) return
    let live = true
    fetchCoverage(ids).then((result) => {
      if (!live) return
      const entries = Object.entries(result)
      setState({
        coverage: new Map(entries.map(([paperId, entry]) => [paperId,
          !entry.has.length ? 'none' : entry.needs.every(name => entry.has.includes(name)) ? 'full' : 'partial'])),
        examples: new Map(entries.flatMap(([, entry]) => Object.entries(entry.examples ?? {}))),
      })
    })
    return () => { live = false }
  }, [ids])
  return state
}

/** 卷名后面的短标：没解析写「无解析」，只有部分题型有写「部分解析」。 */
export function coverageTag(coverage: AnalysisCoverage | undefined) {
  return coverage === 'none' ? '无解析' : coverage === 'partial' ? '部分解析' : ''
}

/** 有解析的卷排前面（全有 → 部分 → 没有），同档保持原顺序。 */
export function byCoverage<T extends { paperId: string }>(list: T[], coverage: Map<string, AnalysisCoverage>) {
  const rank = (id: string) => ({ full: 0, partial: 1, none: 2 } as const)[coverage.get(id) ?? 'full']
  return list.map((item, index) => ({ item, index })).sort((a, b) => rank(a.item.paperId) - rank(b.item.paperId) || a.index - b.index).map(entry => entry.item)
}
