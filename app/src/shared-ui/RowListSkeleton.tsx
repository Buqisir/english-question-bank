/**
 * 一列行还没读到时的灰块（DESIGN.md §5「Waiting 等待」，BUB-583）：白板加几行，行高和 RowList 的真行一样，
 * 数据到了换成真行，下面的东西不动。每行左边一段标题、右边一小段数字；icon 给行首有图标的列表，detail 给标题下还有一行小字的列表。
 * 门槛由外面的 SkeletonGate 管。
 */

import { Row, RowList, type RowPadding } from './Row.tsx'
import { Skeleton } from './Skeleton.tsx'

const TITLE_WIDTHS = [168, 120, 148, 132, 160]

export function RowListSkeleton({ rows = 3, icon = false, detail = false, padding = 'paper', className }: {
  rows?: number
  icon?: boolean
  detail?: boolean
  padding?: RowPadding
  className?: string
}) {
  return (
    <RowList className={className} aria-hidden="true" itemSelector=".none">
      {Array.from({ length: rows }, (_, index) => (
        <Row key={index} padding={padding} className="eqb-skeleton-row">
          {icon && <Skeleton width={16} height={16} />}
          <span className="eqb-skeleton-row-title">
            <Skeleton width={TITLE_WIDTHS[index % TITLE_WIDTHS.length]} height={12} />
            {detail && <Skeleton width={88} height={10} />}
          </span>
          <Skeleton width={48} height={12} />
        </Row>
      ))}
    </RowList>
  )
}
