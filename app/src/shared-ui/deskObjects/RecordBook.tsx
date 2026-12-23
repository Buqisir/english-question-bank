/**
 * 摊开的记录本（共享组件，BUB-571；Owner 2026-12-22 22:42 PT 在三种样子里选了这个）。
 *
 * 一行记一类：荧光笔从行首划过去，划过的长度就是做对的比例，页边写唯一的下一步。
 * 和桌上别的物件同一套规矩（DeskObjects.tsx 文件头）：平涂、真边框、影子一律石板墨、不歪。
 * - 数字永远写出来，荧光笔只是同一件事的图（aria-hidden）。
 * - 做过不满 minAttempts 道不划，写「还没练够」。
 * - 不用红绿分好坏，行的次序由调用处给，不按高低排。
 * - 宽的时候两页，窄的时候一页；读屏听到的始终是一张清单。
 *
 * 只用在个人空间首页。列表页、错题页里要条的地方用 SkillBar。
 */

import type { CSSProperties, ReactNode } from 'react'
import './recordBook.css'

export type RecordBookRow = {
  id: string
  label: string
  correct: number
  attempted: number
  /** 写在页边的下一步，一本里最多一个。 */
  action?: ReactNode
}

export function RecordBook({ title, rows, minAttempts = 5, 'aria-label': label }: {
  title: ReactNode
  rows: RecordBookRow[]
  minAttempts?: number
  'aria-label': string
}) {
  return (
    <div className="eqb-record-book-scope">
      <div className="eqb-record-book">
        <div className="eqb-record-book-title">{title}</div>
        <ul aria-label={label} style={{ '--rows': Math.ceil(rows.length / 2) } as CSSProperties}>
          {rows.map(row => {
            const enough = row.attempted >= minAttempts && row.attempted > 0
            return (
              <li key={row.id}>
                <span className="eqb-record-book-line">
                  {enough && <span className="eqb-record-book-marker" aria-hidden="true"
                    style={{ inlineSize: `${Math.min(1, Math.max(0, row.correct / row.attempted)) * 100}%` }} />}
                  {row.label}
                </span>
                <span className="eqb-record-book-count">
                  <span className="visually-hidden">，</span>
                  {enough ? <>做对 {row.correct}<span aria-hidden="true"> / </span></> : <>还没练够<span aria-hidden="true"> · </span></>}
                  <span className="visually-hidden">，</span>做过 {row.attempted}
                </span>
                {row.action && <span className="eqb-record-book-margin">{row.action}</span>}
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}
