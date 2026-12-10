import { useEffect, useState } from 'react'
import { Card, ChevronRight } from '../../icons'
import { Row, RowList } from '../../shared-ui/Row.tsx'
import { fetchWordReviewSummary, type WordReviewSummary } from '../../services/wordReview.ts'

/**
 * 生词本列表顶上一行「今天复习 N 张」（线程「做学生复习和多语言释义」）。
 * 自己读 /api/word-review/summary；读不到或一张卡都没有就不显示，不挡生词本。
 */
export function WordReviewTodayRow({ onOpen, className }: { onOpen: () => void; className?: string }) {
  const [summary, setSummary] = useState<WordReviewSummary | null>(null)
  useEffect(() => {
    let cancelled = false
    fetchWordReviewSummary().then((result) => { if (!cancelled) setSummary(result) }).catch(() => undefined)
    return () => { cancelled = true }
  }, [])
  if (!summary || summary.total === 0) return null
  const title = summary.today > 0 ? `今天复习 ${summary.today} 张` : '今天复习完了'
  return (
    <section className={className ? `home-section ${className}` : 'home-section'} aria-label="复习">
      <RowList>
        <Row padding="home" className="home-row" action={{ kind: 'button', label: title, onClick: onOpen }}>
          <span className="home-row-icon" aria-hidden="true"><Card size={16} /></span>
          <span className="home-row-text"><span className="home-row-title">{title}</span></span>
          <span className="home-row-aside"><ChevronRight size={14} /></span>
        </Row>
      </RowList>
    </section>
  )
}
