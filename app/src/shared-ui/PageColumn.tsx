/**
 * 版心（DESIGN.md §5「版心」，Owner 2026-12-07 定）：页面正文栏的共用构件。
 *
 * 全站正文栏只有两档：standard 1040（找题、浏览、搜索、题组详情、管理、生词本、过生词、词典）和
 * wide 1200（带侧栏或分两栏：个人空间、听力题本、试卷审核）。左右边距桌面 24、窄于 600 时 16。
 * 顶栏和正文同宽同左边线：页面给 AppTopbar 传同一个 pageWidth。纸面页（整卷、草稿卷）宽度跟 A4 走，不用这个构件，顶栏铺满。
 *
 * 新页面用这个构件，不要在自己的样式里写 max-width / width 定版心（scripts/verify-page-width.mjs 把关）。
 * 阅读长文在版心里靠左限宽 720：给那一块加 className="eqb-measure"。
 *
 * as 选 div（默认）/ main / section。main、section 是地标，要给名字（aria-label 或 aria-labelledby）。
 */

import type { HTMLAttributes, ReactNode } from 'react'
import { pageColumnProps, type PageWidth } from './pageColumnProps.ts'

export type { PageWidth } from './pageColumnProps.ts'

type PageColumnProps = HTMLAttributes<HTMLElement> & {
  as?: 'div' | 'main' | 'section'
  width?: PageWidth
  children?: ReactNode
}

export function PageColumn({ as: Tag = 'div', width = 'standard', className, children, ...rest }: PageColumnProps) {
  return (
    <Tag {...rest} {...pageColumnProps(width, className)}>
      {children}
    </Tag>
  )
}
