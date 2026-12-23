/** 一格一段：没练过是空格，练过是实格，上次有错是半格。只是画面，数字由旁边的字说。 */
export type UnitMark = 'new' | 'wrong' | 'right'

export function UnitTrack({ marks, current }: { marks: readonly UnitMark[]; current?: number }) {
  return <span className="unit-track" aria-hidden="true">
    {marks.map((mark, index) => <i key={index} data-mark={mark} data-current={index === current || undefined} />)}
  </span>
}
