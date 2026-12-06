/**
 * 可排序列表（BUB-376 草稿卷工作台改版，2026-12-06；规格「规范补充：构件」五）。
 *
 * 替换原生 draggable：原生拖拽拿起来是一张半透明截图，别的行不动，松手才跳，Owner 说「手感不好」。
 * 这里用 dnd-kit（@dnd-kit/core + sortable）：拖的时候别的行实时让位，空位就是落点。
 *
 * - 鼠标和笔：按住拖 4px 才算拖（点一下照常是点）；拖起的那一行用 e2；只上下走。
 * - 手指：按住 250ms、期间晃动不超过 5px 才拎起；没到 250ms 就划开，算滚动页面（手势消歧，
 *   UI 名词调研 2026-12-06，照 dnd-kit 触屏建议）。原来手指也是拖 4px 就算拖，列表行就是把手，
 *   手指在列表上划着滚页面会被当成拖动。
 * - 键盘（焦点在把手上，把手通常就是行的主按钮）：空格拎起，↑↓ 挪，空格或回车放下，Esc 取消并回到原位；
 *   Alt+↑↓ 不用拎起，直接移一格。键盘操作不带动效（DESIGN §5「有用才动」），别的行直接到位。
 * - disabled：比如列表正在按筛选显示一部分时，不能拖；调用处同时藏起把手并说一句「清空筛选后可拖动」。
 * - 读屏：拎起、挪动、放下、取消都用中文播报（dnd-kit 自带的 live region）。
 *
 * 只管「顺序怎么变」；变了以后怎么存、卷面怎么重排由 onMove 的调用处管。
 */

import { useMemo, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import {
  closestCenter,
  DndContext,
  KeyboardCode,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type DragStartEvent,
  type Modifier,
} from '@dnd-kit/core'
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import './sortable.css'

export type SortableVia = 'pointer' | 'keyboard'

/** 交给调用处挂在把手（通常是行的主按钮）上的属性和事件。 */
export type SortableHandleProps = Record<string, unknown> & {
  onKeyDown?: (event: KeyboardEvent<HTMLElement>) => void
}

export type SortableItemState = {
  handleProps: SortableHandleProps
  dragging: boolean
  /** 这一行正被键盘拎着。 */
  lifted: boolean
}

export type SortableListProps = {
  items: string[]
  /** 读屏播报里这一行叫什么。 */
  getLabel: (id: string) => string
  /** 把 id 挪到 toIndex（挪完以后它在列表里的位置）。 */
  onMove: (id: string, toIndex: number, via: SortableVia) => void
  disabled?: boolean
  renderItem: (id: string, state: SortableItemState) => ReactNode
  className?: string
  /** 每一行外层的类名（可以按 id 给）。 */
  itemClassName?: string | ((id: string) => string | undefined)
}

// 只上下走。
const verticalOnly: Modifier = ({ transform }) => ({ ...transform, x: 0 })

/** 手指按住多久、期间最多晃多远才算拎起（DESIGN §5 Interaction「手感参数」）。 */
export const TOUCH_LIFT_DELAY_MS = 250
export const TOUCH_LIFT_TOLERANCE_PX = 5

/**
 * 只认鼠标和笔的 PointerSensor：手指交给 TouchSensor（按住才拎起）。
 * 不这样分开，手指按下时 PointerSensor 先接手，4px 就算拖，划着滚页面也会拖起一行。
 */
class MouseAndPenSensor extends PointerSensor {
  static activators: typeof PointerSensor.activators = [{
    eventName: 'onPointerDown',
    handler: ({ nativeEvent: event }, { onActivation }) => {
      if (!event.isPrimary || event.button !== 0 || event.pointerType === 'touch') return false
      onActivation?.({ event })
      return true
    },
  }]
}

const keyboardCodes = {
  start: [KeyboardCode.Space],
  cancel: [KeyboardCode.Esc],
  end: [KeyboardCode.Space, KeyboardCode.Enter],
}

export function SortableList({ items, getLabel, onMove, disabled = false, renderItem, className, itemClassName }: SortableListProps) {
  const [via, setVia] = useState<SortableVia | null>(null)
  const sensors = useSensors(
    useSensor(MouseAndPenSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: TOUCH_LIFT_DELAY_MS, tolerance: TOUCH_LIFT_TOLERANCE_PX } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates, keyboardCodes }),
  )

  const position = (id: string | number, overId?: string | number | null) => {
    const index = items.indexOf(String(overId ?? id))
    return index < 0 ? '' : `第 ${index + 1} 位`
  }
  const announcements: Announcements = useMemo(() => ({
    onDragStart: ({ active }) => `已拎起 ${getLabel(String(active.id))}，在${position(active.id)}。用上下方向键挪，空格放下，Esc 取消。`,
    onDragOver: ({ active, over }) => (over ? `${getLabel(String(active.id))} 挪到${position(active.id, over.id)}` : ''),
    onDragEnd: ({ active, over }) => `${getLabel(String(active.id))} 放在${position(active.id, over?.id)}`,
    onDragCancel: ({ active }) => `已取消，${getLabel(String(active.id))} 回到${position(active.id)}`,
  // position 只读 items：items 变了重算即可。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [items, getLabel])

  const onDragStart = (event: DragStartEvent) => {
    setVia(event.activatorEvent instanceof KeyboardEvent ? 'keyboard' : 'pointer')
  }
  const onDragEnd = (event: DragEndEvent) => {
    const how = via ?? 'pointer'
    setVia(null)
    const { active, over } = event
    if (!over || active.id === over.id) return
    onMove(String(active.id), items.indexOf(String(over.id)), how)
  }

  const altMove = (id: string, event: KeyboardEvent<HTMLElement>) => {
    if (!event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return false
    // 已经拎起（键盘或鼠标拖动中）时不处理：方向键交给 dnd-kit，不然会同时挪两次，Esc 也取消不回去。
    if (via !== null) return false
    event.preventDefault()
    const from = items.indexOf(id)
    const to = from + (event.key === 'ArrowUp' ? -1 : 1)
    if (from >= 0 && to >= 0 && to < items.length) onMove(id, to, 'keyboard')
    return true
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={[verticalOnly]}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragCancel={() => setVia(null)}
      accessibility={{
        announcements,
        screenReaderInstructions: { draggable: '按空格拎起，用上下方向键挪，空格放下，Esc 取消；Alt 加上下方向键直接移一格。' },
      }}
    >
      <SortableContext items={items} strategy={verticalListSortingStrategy} disabled={disabled}>
        <div className={['eqb-sortable', className].filter(Boolean).join(' ')} role="list">
          {items.map((id) => (
            <SortableRow
              key={id}
              id={id}
              keyboard={via === 'keyboard'}
              disabled={disabled}
              className={typeof itemClassName === 'function' ? itemClassName(id) : itemClassName}
              altMove={altMove}
              renderItem={renderItem}
            />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  )
}

function SortableRow({
  id,
  keyboard,
  disabled,
  className,
  altMove,
  renderItem,
}: {
  id: string
  keyboard: boolean
  disabled?: boolean
  className?: string
  altMove: (id: string, event: KeyboardEvent<HTMLElement>) => boolean
  renderItem: SortableListProps['renderItem']
}) {
  // 键盘挪动不带动效：别的行直接到位（有用才动）。
  const { attributes, listeners, setNodeRef, transform, transition, isDragging, isSorting } = useSortable({
    id,
    transition: keyboard ? null : undefined,
  })
  const style: CSSProperties = {
    transform: CSS.Translate.toString(transform),
    transition: keyboard ? undefined : transition,
  }
  const lifted = isDragging && keyboard
  const handleProps: SortableHandleProps = {
    ...attributes,
    ...listeners,
    // 读屏的角色由调用处的按钮决定，不用 dnd-kit 给的 role=button。
    role: undefined,
    // 不能拖（筛选中）时按钮照样能点：别让读屏念成「不可用」，也别念成可排序。
    'aria-disabled': undefined,
    'aria-roledescription': disabled ? undefined : '可排序',
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (altMove(id, event)) return
      ;(listeners?.onKeyDown as ((e: KeyboardEvent<HTMLElement>) => void) | undefined)?.(event)
    },
  }
  return (
    <div
      ref={setNodeRef}
      role="listitem"
      className={['eqb-sortable-item', className].filter(Boolean).join(' ')}
      data-dragging={isDragging ? '' : undefined}
      data-sorting={isSorting ? '' : undefined}
      style={style}
    >
      {renderItem(id, { handleProps, dragging: isDragging, lifted })}
    </div>
  )
}
