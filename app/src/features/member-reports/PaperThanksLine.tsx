import { useEffect, useState } from 'react'
import { readPaperThanks } from './memberReportsApi'
import './memberReports.css'

/**
 * 卷底一行小字「感谢 N 位成员纠错」（社区共建 C3）：只数报告的问题修好、并且修好的版本已经上线的人，按人去重，不点名。
 * 一个也没有就不显示；读不到也不显示（不为它报错）。
 */
export function PaperThanksLine({ paperId }: { paperId: string }) {
  // 记下是哪份卷的人数：换卷时旧数字不显示，不用在副作用里先清零。
  const [thanks, setThanks] = useState<{ paperId: string; reporters: number } | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    readPaperThanks(paperId, controller.signal)
      .then(result => { if (!controller.signal.aborted) setThanks({ paperId, reporters: result.reporters }) })
      .catch(() => {})
    return () => controller.abort()
  }, [paperId])
  const reporters = thanks?.paperId === paperId ? thanks.reporters : 0
  if (reporters < 1) return null
  return <p className="member-report-thanks-line">感谢 {reporters} 位成员纠错</p>
}
