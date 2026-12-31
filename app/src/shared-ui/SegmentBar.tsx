/**
 * 分段色条（词汇报告 BUB-634，Owner 2026-12-23 同意新建）。
 *
 * 一条 = 一个整体分成几份，各占多少。几份加起来就是整条，不拿来比大小、不表示进度（进度用 SkillBar）。
 *
 * - 一个色系由浅到深，只有要人看见的那一份用危险色；描边的一份留给「不归上面几类」的（有注释）。
 * - 再小的一份也有 2px 宽，看得见；零的不画。
 * - 整条是一张图，读屏念「初中 79.3%，高中 14%……」；调用处把要紧的几个数写成字放在旁边，不只靠颜色。
 * - 数还没算出来时传空的 segments，画成斜纹底，旁边写原因。
 */
import './segmentBar.css'

export type SegmentTone = 'soft' | 'mid' | 'strong' | 'outline' | 'danger' | 'waiting'
export type BarSegment = { key: string; label: string; tone: SegmentTone; /** 占整条的百分比。 */ value: number }

export function SegmentBar({ label, segments, className }: { label: string; segments: readonly BarSegment[]; className?: string }) {
  const shown = segments.filter(segment => segment.value > 0)
  return (
    <span className={`eqb-segment-bar${className ? ` ${className}` : ''}`} data-empty={shown.length ? undefined : ''} role="img"
      aria-label={shown.length ? `${label}：${shown.map(segment => `${segment.label} ${segment.value}%`).join('，')}` : `${label}：还没有`}>
      {shown.map(segment => <i key={segment.key} data-tone={segment.tone} style={{ flexGrow: segment.value }} />)}
    </span>
  )
}

export function SegmentBarLegend({ segments }: { segments: readonly Omit<BarSegment, 'value'>[] }) {
  return (
    <ul className="eqb-segment-legend">
      {segments.map(segment => <li key={segment.key}><i data-tone={segment.tone} aria-hidden="true" />{segment.label}</li>)}
    </ul>
  )
}
