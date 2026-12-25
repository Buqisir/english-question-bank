import { useEffect, useState } from 'react'
import { Card } from '../../icons'
import { Row, RowChevron, RowList } from '../../shared-ui/Row.tsx'
import { mySpaceCopy } from '../my-space/mySpaceCopy.ts'
import { fetchWordReviewSummary, type WordReviewSummary } from '../../services/wordReview.ts'

/**
 * 生词本列表顶上一行「今天背 N 个词」（线程「做学生复习和多语言释义」）。
 * 自己读 /api/word-review/summary；读不到、或没有可背的词就不显示，不挡生词本。
 */
export function WordReviewTodayRow({ onOpen, className }: { onOpen: () => void; className?: string }) {
  const [summary, setSummary] = useState<WordReviewSummary | null>(null)
  useEffect(() => {
    let cancelled = false
    fetchWordReviewSummary().then((result) => { if (!cancelled) setSummary(result) }).catch(() => undefined)
    return () => { cancelled = true }
  }, [])
  if (!summary) return null
  const today = summary.plan.reviews + summary.plan.newWords
  const { bookWords } = summary.plan
  const studied = summary.mastery.learning + summary.mastery.known > 0
  // 没有卡、也没选词书：没什么可背的。
  if (summary.total === 0 && today === 0) return null
  // 一个都没背过的不报数，只说有什么可背。
  const title = !studied ? mySpaceCopy.wordIntro : today > 0 ? `今天背 ${today} 个词` : '今天背完了'
  return (
    <section className={className ? `home-section ${className}` : 'home-section'} aria-label="背词">
      <RowList>
        <Row padding="home" className="home-row" action={{ kind: 'button', label: title, onClick: onOpen }}>
          <span className="home-row-icon" aria-hidden="true"><Card size={16} /></span>
          <span className="home-row-text"><span className="home-row-title">{title}</span>
            {!studied && <span className="home-row-meta">{mySpaceCopy.wordIntroMeta(bookWords, summary.mastery.fresh)}</span>}</span>
          <span className="home-row-aside"><RowChevron /></span>
        </Row>
      </RowList>
    </section>
  )
}
