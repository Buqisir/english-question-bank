// 讲义台用的「站里已发布的卷」：题组卡片按卷归拢（站内资源面板、一键成稿讲评都用）。
import { useEffect, useMemo, useState } from 'react'
import type { QuestionGroupCard } from '../../domain/questionBank'
import { fetchQuestionGroups } from '../../services/questionGroups'

export type HandoutPaperRef = { paperId: string; title: string; groups: QuestionGroupCard[] }

export function groupName(card: QuestionGroupCard) {
  return card.passageTitle || card.title || card.section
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

