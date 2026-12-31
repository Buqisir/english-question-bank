import './unitTrack.css'

/**
 * 进度格（BUB-648，Owner 2026-12-23 点头新增）：一格一段，没练过是空格，上次全对是实格，上次有错是半格。
 * 超过 20 段时一格只剩几像素，数不清也看不清，改成一条按比例分的长条：全对、有错、没练过。
 * 只是画面，读屏不念；段数由旁边的字说，调用处不能只放这一条。
 */
export type UnitMark = 'new' | 'wrong' | 'right'

const MAX_CELLS = 20
const ORDER: readonly UnitMark[] = ['right', 'wrong', 'new']

export function UnitTrack({ marks, current }: {
  marks: readonly UnitMark[]
  /** 正在练、或接下来要练的那一段。比例条不画位置，由旁边的「12/40」说。 */
  current?: number
}) {
  if (marks.length > MAX_CELLS) return <span className="unit-track" data-form="share" aria-hidden="true">
    {ORDER.map(mark => ({ mark, count: marks.filter(item => item === mark).length })).filter(item => item.count)
      .map(({ mark, count }) => <i key={mark} data-mark={mark} style={{ flexGrow: count }} />)}
  </span>
  return <span className="unit-track" aria-hidden="true">
    {marks.map((mark, index) => <i key={index} data-mark={mark} data-current={index === current || undefined} />)}
  </span>
}
