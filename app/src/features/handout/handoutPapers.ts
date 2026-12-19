// 讲义台用的「站里已发布的卷」：题组卡片按卷归拢（站内资源面板、一键成稿讲评都用）。
import { useEffect, useMemo, useState } from 'react'
import type { QuestionGroupCard } from '../../domain/questionBank'
import { fetchQuestionGroups } from '../../services/questionGroups'
import { apiFetch, apiPath } from '../../services/httpClient'

export type HandoutPaperRef = { paperId: string; title: string; groups: QuestionGroupCard[] }

// 有的卷导题时题组标题只写了内部键（如 listening.long-form、grammar-fill），或「卷名 + 内部键」，不能印到纸上：
// 认得的键换成纸上的叫法，认不得的跳过，退到题型名。
const SLUG_TITLE = /^[a-z0-9]+(?:[.\-_][a-z0-9]+)+$/
const SLUG_TAIL = /\s+([a-z0-9]+(?:[.\-_][a-z0-9]+)*)$/
const SLUG_NAMES: Record<string, string> = {
  'listening.short-dialogue': '短对话', 'listening.long-form': '长对话和独白', 'seven-choices': '七选五', cloze: '完形填空',
  'grammar-fill': '语法填空', 'writing.application': '应用文写作', 'writing.continuation': '读后续写',
}
export function printableTitle(text: string | null | undefined): string {
  const raw = String(text ?? '').trim()
  if (!raw) return ''
  const tail = SLUG_TAIL.exec(raw)?.[1]
  const key = SLUG_TITLE.test(raw) || SLUG_NAMES[raw] ? raw : tail && /试题|试卷|考试/u.test(raw) ? tail : null
  if (!key) return raw
  const reading = /^reading[.\-_]([a-z])$/.exec(key)
  return reading ? `Reading ${reading[1].toUpperCase()}` : SLUG_NAMES[key] ?? ''
}

/** 资源面板里的题组名：内部键换成纸上的叫法（只改讲义台的显示，全站卡片数据不动）。 */
export function groupName(card: QuestionGroupCard) {
  return [card.passageTitle, card.title].map(printableTitle).find(Boolean) || printableTitle(card.section) || card.section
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
    return [...byPaper.values()]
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
