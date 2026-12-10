/**
 * 表格（管理台「能力表」线程，2026-12-10 起；新建共享构件，待 Owner 看稿定）。
 *
 * 一张真 <table>，外面包一层能横滚的框。构件只管：
 * - 表头吸顶（stickyHeader）、第一列吸左（stickyFirstColumn），横竖滚时都看得见行名和列名；
 * - 行高两档：md 40（默认）、sm 32；分组行（<tr data-group>）是一条桌色小标题；
 * - 格子里的键（TableCellButton）铺满整格，悬停 / 焦点走全站的灰底和墨焦点环（DESIGN §5）。
 * 行、列、格子里写什么归调用处；表格必须有名字（caption 或 aria-label）。
 */

import type { ButtonHTMLAttributes, ReactNode, Ref, TableHTMLAttributes } from 'react'
import './table.css'

export type TableProps = Omit<TableHTMLAttributes<HTMLTableElement>, 'children'> & {
  /** 看得见的表名；不给就要给 aria-label。 */
  caption?: ReactNode
  /** 表名只给读屏。 */
  hideCaption?: boolean
  stickyHeader?: boolean
  stickyFirstColumn?: boolean
  density?: 'md' | 'sm'
  /** 外层滚动框的类名。 */
  frameClassName?: string
  children: ReactNode
  ref?: Ref<HTMLTableElement>
}

export function Table({ caption, hideCaption = false, stickyHeader = false, stickyFirstColumn = false, density = 'md', frameClassName, className, children, ref, ...rest }: TableProps) {
  return (
    <div className={frameClassName ? `eqb-table-frame ${frameClassName}` : 'eqb-table-frame'}>
      <table
        ref={ref}
        className={className ? `eqb-table ${className}` : 'eqb-table'}
        data-sticky-header={stickyHeader ? '' : undefined}
        data-sticky-first={stickyFirstColumn ? '' : undefined}
        data-density={density}
        {...rest}
      >
        {caption ? <caption className={hideCaption ? 'visually-hidden' : undefined}>{caption}</caption> : null}
        {children}
      </table>
    </div>
  )
}

export type TableCellButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  children: ReactNode
  /** 打开着浮层时给 true，画选中的灰底。 */
  active?: boolean
  ref?: Ref<HTMLButtonElement>
}

/** 格子里铺满整格的键（点格子改值）。 */
export function TableCellButton({ children, active = false, type = 'button', className, ref, ...rest }: TableCellButtonProps) {
  return (
    <button ref={ref} type={type} className={className ? `eqb-table-cell-button ${className}` : 'eqb-table-cell-button'}
      data-active={active ? '' : undefined} {...rest}>
      {children}
    </button>
  )
}
