/**
 * 频次徽章（獭獭词典第 2、3 期提议，待 Owner 敲定后才算定稿）。
 *
 * 词条卡和词条页标题下的一行：「真题 8/37 卷 · 模拟 96 篇」，后面是全部真题年份的逐年竖条
 * （共享的 FrequencyBars xs 档，词频看板线程做的）。口径和词频看板一致（规划线程 2026-12-10 定）：
 * 主数字是「真题卷里有几卷出现过」，逐年次数悬停竖条看（FrequencyBars 自带提示）；没有卷数时退成「真题 N 次」。
 * 模拟写篇数，和词条页下面「在卷子里」的「模拟 N」是同一个数（BUB-523，2026-12-23）；「次」只留在词频看板和没有篇数的地方。
 * 只是告诉老师一件事，按「提议是轻的」做：次要灰字、12px，没有边和底。读屏念一整句。
 * realPapers 明确给 0（读者一份真题卷都看不到，比如学生视角、真题还没公开）时不显示「0/0」和一排空竖条，
 * 真题那半句换成「真题出处整理中」；模拟有次数才接着说（规划线程 2026-12-14 定）。
 */
import { FrequencyBars } from './FrequencyBars'
import './frequencyBadge.css'

export type FrequencyBadgeProps = {
  /** 真题出现次数。 */
  gaokao: number
  /** 模拟题出现次数。 */
  mock: number
  /** 模拟卷里出现过几篇；给了就写篇数，不写次数。 */
  mockGroups?: number | null
  /** 出现过的真题卷数和真题卷总数（看得到的）；不给就只显示次数。 */
  papers?: number | null
  realPapers?: number | null
  /** 真题逐年次数和要画的年份（从早到晚）；不给就不画竖条。 */
  byYear?: Record<string, number> | null
  years?: number[] | null
  className?: string
}

export function FrequencyBadge({ gaokao, mock, mockGroups, papers, realPapers, byYear, years, className }: FrequencyBadgeProps) {
  const classes = className ? `eqb-frequency ${className}` : 'eqb-frequency'
  const mockCount = mockGroups ?? mock
  const mockUnit = mockGroups == null ? '次' : '篇'
  if (realPapers === 0) {
    return (
      <span className={classes}>
        <span className="eqb-frequency-count">真题出处整理中</span>
        {mockCount > 0 && <><span className="eqb-frequency-dot" aria-hidden>·</span><span className="eqb-frequency-count">模拟 <b>{mockCount}</b> {mockUnit}</span></>}
      </span>
    )
  }
  const hasPapers = papers != null && Boolean(realPapers)
  const bars = byYear && years?.length ? years : null
  const spoken = [
    hasPapers ? `${realPapers} 卷真题里有 ${papers} 卷出现，共 ${gaokao} 次` : `真题 ${gaokao} 次`,
    `模拟 ${mockCount} ${mockUnit}`,
    bars ? `逐年：${bars.map(year => `${year} 年 ${byYear?.[year] ?? 0} 次`).join('，')}` : '',
  ].filter(Boolean).join('；')
  return (
    <span className={classes} role="img" aria-label={spoken}>
      {hasPapers
        ? <span className="eqb-frequency-count">真题 <b>{papers}</b>/{realPapers} 卷</span>
        : <span className="eqb-frequency-count">真题 <b>{gaokao}</b> 次</span>}
      <span className="eqb-frequency-dot" aria-hidden>·</span>
      <span className="eqb-frequency-count">模拟 <b>{mockCount}</b> {mockUnit}</span>
      {bars && byYear && <FrequencyBars years={bars} values={byYear} label="真题逐年次数" size="xs" decorative />}
    </span>
  )
}
