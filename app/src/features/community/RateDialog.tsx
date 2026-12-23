import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Dialog } from '../../shared-ui/Dialog'
import { ChipToggle } from '../../shared-ui/Chip'
import { Notice } from '../../shared-ui/Notice'
import { ThanksMoment } from '../../shared-ui/ThanksMoment'
import { describeError } from '../shared/errorCopy'
import { forgetCommunitySummary } from './communityUsage'
import {
  RATING_DIFFICULTY_OPTIONS,
  RATING_QUALITY_OPTIONS,
  RATING_REASON_LABEL,
  readRating,
  submitRating,
  type RatingDifficulty,
  type RatingQuality,
  type RatingReason,
  type RatingView,
} from './ratingsApi'
import { ScrollRow } from '../../shared-ui/ScrollRow.tsx'
import './rateDialog.css'

/**
 * 评价这份卷 / 这篇（社区共建 C2，T2，2026-12-15；规划文档「C2 卷子两维评价」）。
 *
 * 三下完成：质量一行三档、难度一行五档（以近三年全国卷为参照），原因可选，没有自由文字。
 * 用过才能评（服务器查 community_usage）；没用过时只说怎么才算用过。
 * 提交以后面板原地换成致谢时刻（小花），演完再在下面展开「大家怎么看」：评完才看得到别人怎么评，减少跟风。
 * 不到 5 人只写「已有 N 人评，满 5 人显示」，不出 0 也不出分数。
 *
 * 调研和依据在规划文档里（BGG 贝叶斯假票、Reddit 80% 下界、Lichess / Steam「做过才能评」、Ravelry 难度票不足）。
 * 和规划的一处偏离：规划写的是 DockedSheet，这里和「报告问题」一样用共享 Dialog（手机上同一个面板；整卷页手机上
 * 讲评已经占着一个 DockedSheet，同一页不叠两层）。
 */

export type RateTarget = {
  kind: 'paper' | 'group'
  id: string
  paperId: string
  /** 卷名（短写），拼进致谢第二行和小海湾清单。 */
  paperTitle: string
  /** 「阅读 B 篇」这类；评整卷时给空。 */
  label: string
  /** 听力才有「录音不清」。 */
  listening?: boolean
  trigger: HTMLElement | null
}

type Phase = 'loading' | 'form' | 'thanks' | 'result' | 'error' | 'unavailable'

/** 服务器只给已公开的卷评价；软发布（只有管理账号看得到）的卷回 404 + 这个码，不算出错。 */
function isNotPublicYet(reason: unknown) {
  return (reason as { code?: unknown } | null)?.code === 'COMMUNITY_RATING_UNAVAILABLE'
}

export function RateDialog({ target, keptInCoveVisible, onClose }: {
  target: RateTarget
  /** 小海湾入口放开前只有 owner 看得到小海湾，别的成员不提「收进小海湾了」。 */
  keptInCoveVisible: boolean
  onClose: () => void
}) {
  const [phase, setPhase] = useState<Phase>('loading')
  const [view, setView] = useState<RatingView | null>(null)
  const [quality, setQuality] = useState<RatingQuality | null>(null)
  const [difficulty, setDifficulty] = useState<RatingDifficulty | null>(null)
  const [reasons, setReasons] = useState<RatingReason[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [thanks, setThanks] = useState<{ token: string; keptInCove: boolean } | null>(null)
  const active = useRef(false)
  useLayoutEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    readRating(target, controller.signal).then(result => {
      setView(result)
      if (result.mine) {
        setQuality(result.mine.quality)
        setDifficulty(result.mine.difficulty)
        setReasons(result.mine.reasons)
      }
      setPhase(result.mine ? 'result' : 'form')
    }, reason => {
      if (controller.signal.aborted) return
      if (isNotPublicYet(reason)) { setPhase('unavailable'); return }
      setError(describeError('读取评价', reason))
      setPhase('error')
    })
    return () => controller.abort()
  }, [target])

  const what = target.kind === 'paper' ? '这份卷' : '这篇'
  const title = target.kind === 'paper' ? '评价这份卷' : '评价这篇'
  const reasonKeys = (Object.keys(RATING_REASON_LABEL) as RatingReason[])
    .filter(key => key !== 'unclear_audio' || target.listening || target.kind === 'paper')

  async function submit() {
    if (quality === null || difficulty === null || busy) return
    setBusy(true)
    setError('')
    try {
      const result = await submitRating(target, { quality, difficulty, reasons })
      if (!active.current) return
      setView(result)
      // 和上次评的一模一样：没有新贡献，不再演致谢，直接回到结果。
      if (!result.changed) {
        setPhase('result')
        return
      }
      forgetCommunitySummary(target.kind, target.id)
      setThanks({ token: `${target.kind}:${target.id}:${Date.now()}`, keptInCove: Boolean(result.keepsake) && keptInCoveVisible })
      setPhase('thanks')
    } catch (reason) {
      if (active.current) setError(describeError('评价', reason))
    } finally {
      if (active.current) setBusy(false)
    }
  }

  const form = phase === 'form'
  return <Dialog open onClose={onClose} returnFocus={() => target.trigger} title={title} size="md" busy={busy}
    className="rate-dialog"
    description={target.label ? `${target.paperTitle} ${target.label}` : target.paperTitle}
    cancel={{ label: form ? '取消' : '关闭' }}
    confirm={form && view?.eligible ? { label: view?.mine ? '改好了' : '提交', busy, disabled: quality === null || difficulty === null } : undefined}
    onSubmit={form && view?.eligible ? event => { event.preventDefault(); void submit() } : undefined}
  >
    <div className="rate-fields" data-phase={phase}>
      {phase === 'loading' && <p className="rate-status">正在读取…</p>}
      {phase === 'error' && <Notice kind="error" danger>{error}</Notice>}
      {phase === 'unavailable' && <p className="rate-status">
        {target.kind === 'paper' ? '这份卷' : '这篇所在的卷'}还没对外公开，公开以后才能评价。
      </p>}

      {form && view && !view.eligible && <p className="rate-status">
        {target.kind === 'paper'
          ? '用过这份卷才能评：把它的题组进草稿卷、收进题本，或下载过整卷 PDF。'
          : '用过这篇才能评：把它组进草稿卷，或收进题本。'}
      </p>}

      {form && view?.eligible && <>
        <fieldset className="rate-group">
          <legend>{what}值不值得做<span className="rate-hint">考思维、像高考的值得做</span></legend>
          <div className="rate-chips">
            {RATING_QUALITY_OPTIONS.map(option => <ChipToggle key={option.value} pressed={quality === option.value}
              onClick={() => setQuality(option.value)}>{option.label}</ChipToggle>)}
          </div>
        </fieldset>
        <fieldset className="rate-group">
          <legend>难度<span className="rate-hint">和近三年全国卷比</span></legend>
          <ScrollRow className="rate-chips rate-chips--scroll">
            {RATING_DIFFICULTY_OPTIONS.map(option => <ChipToggle key={option.value} pressed={difficulty === option.value}
              onClick={() => setDifficulty(option.value)}>{option.label}</ChipToggle>)}
          </ScrollRow>
        </fieldset>
        <fieldset className="rate-group">
          <legend>原因<span className="rate-hint">可不选，可多选</span></legend>
          <div className="rate-chips">
            {reasonKeys.map(key => <ChipToggle key={key} pressed={reasons.includes(key)}
              onClick={() => setReasons(current => current.includes(key) ? current.filter(entry => entry !== key) : [...current, key])}>
              {RATING_REASON_LABEL[key]}
            </ChipToggle>)}
          </div>
        </fieldset>
        {view.ratedBy > 0 && !view.mine && <p className="rate-status">已有 {view.ratedBy} 人评，评完能看到大家怎么看</p>}
        {error && <Notice kind="error" danger>{error}</Notice>}
      </>}

      {phase === 'thanks' && <ThanksMoment kind="rating" placement="inline" token={thanks?.token}
        detail={target.label ? `${target.paperTitle} ${target.label}` : target.paperTitle}
        keptInCove={thanks?.keptInCove} onPlayed={() => { if (active.current) setPhase('result') }} />}

      {phase === 'result' && view && <RatingResult view={view} onEdit={() => setPhase('form')} />}
    </div>
  </Dialog>
}

function RatingResult({ view, onEdit }: { view: RatingView; onEdit: () => void }) {
  const mine = view.mine
  return <section className="rate-result" aria-label="大家怎么看">
    {mine && <p className="rate-mine">
      你评的：{RATING_QUALITY_OPTIONS.find(option => option.value === mine.quality)?.label}
      {' · '}{RATING_DIFFICULTY_OPTIONS.find(option => option.value === mine.difficulty)?.label}
      <button type="button" className="rate-edit" onClick={onEdit}>改一下</button>
    </p>}
    {view.distribution
      ? <RatingDistribution view={view} />
      : <p className="rate-status">已有 {view.ratedBy} 人评，满 {view.threshold} 人显示大家怎么看</p>}
  </section>
}

// 分布只用文字（规划：先用普通次要文字；要图形化的「两维评价条」得先作为新共享组件提给 Owner）。
function RatingDistribution({ view }: { view: RatingView }) {
  const distribution = view.distribution!
  // 每一项不拆行（「难很多 1」不会断成「难很 / 多 1」），项和项之间可以换行。
  const items = (entries: { key: string; text: string }[]) =>
    entries.map((entry, index) => <Fragment key={entry.key}>{index > 0 && ' · '}<span className="rate-line-item">{entry.text}</span></Fragment>)
  const line = (options: readonly { key: string; label: string }[], counts: Record<string, number>) =>
    items(options.map(option => ({ key: option.key, text: `${option.label} ${counts[option.key] ?? 0}` })))
  return <div className="rate-distribution">
    <h3 className="rate-distribution-title">大家怎么看<span className="rate-hint">{view.ratedBy} 人评</span></h3>
    <dl className="rate-lines">
      <dt>值不值得做</dt><dd>{line(RATING_QUALITY_OPTIONS, distribution.quality)}</dd>
      <dt>难度</dt><dd>{line(RATING_DIFFICULTY_OPTIONS, distribution.difficulty)}</dd>
      {distribution.reasons.length > 0 && <>
        <dt>原因</dt><dd>{items(distribution.reasons.map(({ key, count }) => ({ key, text: `${RATING_REASON_LABEL[key]} ${count}` })))}</dd>
      </>}
    </dl>
  </div>
}
