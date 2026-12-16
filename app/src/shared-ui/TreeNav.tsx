/**
 * 树形导航（共享组件，Owner 2026-12-10 13:09 PT 在决策卡上同意新建；规划线程「头脑风暴最该做的新板块和新功能」验收）。
 * 第一个用处：找题页「语法考点」左栏（有提示词 / 无提示词 → 大类 → 考点 → 成分 → 路线）；以后单元学习、题本按题型分类也用它。
 *
 * 参考（调研记在线程里）：
 * - WAI-ARIA APG Tree View：role=tree / treeitem，aria-level / setsize / posinset / expanded / selected；键盘照它的规范。
 * - GitHub Primer TreeView：展开箭头和行本身分开；按层缩进；尾部放计数。
 * - Algolia HierarchicalMenu：点上层 = 选它下面全部，选中项的上级自动展开（这条由调用方给 expandedKeys 做到）。
 * - React Aria Tree / Ark UI TreeView：「选中」和「展开」是两个独立的受控状态。
 *
 * 规矩：
 * - 受控：selectedKey、expandedKeys 由调用方管；点整行 = onSelect，点箭头 = onToggle。组件不管业务（0 道的节点由调用方去掉）。
 * - 平铺渲染（只渲染展开了的那些行），层级靠 aria-level / setsize / posinset 交给读屏（APG 允许的写法），
 *   这样整列能用 FluidHoverList 的悬停滑块，和全站的行一样。
 * - 每行：箭头（叶子留空位对齐）、名字（太长省略，悬停或键盘焦点时用共享 Tooltip 给全名）、右侧计数（等宽数字、弱色）。
 * - 行高 40，每层缩进 16px；选中行垫选中底、字加粗；选中项的上级行字加粗，表示「在这条路径上」。
 * - 键盘（roving tabindex，整棵树只有一个 Tab 停点）：↑↓ 上下一行；→ 收着就展开、开着就到第一个子项；
 *   ← 开着就收起、收着就回父项；Home / End 首行 / 末行；Enter / 空格 选中。
 */

import { useCallback, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { FluidHoverList } from '../components/FluidHoverList.tsx'
import { Tooltip } from './Tooltip.tsx'
import './treeNav.css'

export type TreeNavNode = {
  key: string
  label: string
  /** 右侧的数（题数等）；不给就不显示。 */
  count?: number
  children?: readonly TreeNavNode[]
}

export type TreeNavProps = {
  nodes: readonly TreeNavNode[]
  selectedKey: string | null
  expandedKeys: ReadonlySet<string>
  onSelect: (key: string) => void
  onToggle: (key: string) => void
  /** 读屏名字。 */
  label: string
  className?: string
}

type FlatRow = {
  node: TreeNavNode
  level: number
  setSize: number
  posInSet: number
  parentKey: string | null
  hasChildren: boolean
  expanded: boolean
}

function flatten(nodes: readonly TreeNavNode[], expanded: ReadonlySet<string>, level = 1, parentKey: string | null = null, out: FlatRow[] = []): FlatRow[] {
  nodes.forEach((node, index) => {
    const hasChildren = Boolean(node.children?.length)
    const isOpen = hasChildren && expanded.has(node.key)
    out.push({ node, level, setSize: nodes.length, posInSet: index + 1, parentKey, hasChildren, expanded: isOpen })
    if (isOpen) flatten(node.children ?? [], expanded, level + 1, node.key, out)
  })
  return out
}

function ancestorsOf(nodes: readonly TreeNavNode[], key: string | null): Set<string> {
  const found = new Set<string>()
  if (!key) return found
  const walk = (list: readonly TreeNavNode[], trail: string[]): boolean => {
    for (const node of list) {
      if (node.key === key) { trail.forEach(item => found.add(item)); return true }
      if (node.children && walk(node.children, [...trail, node.key])) return true
    }
    return false
  }
  walk(nodes, [])
  return found
}

function Chevron() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function TreeNav({ nodes, selectedKey, expandedKeys, onSelect, onToggle, label, className }: TreeNavProps): ReactNode {
  const rows = useMemo(() => flatten(nodes, expandedKeys), [nodes, expandedKeys])
  const onPath = useMemo(() => ancestorsOf(nodes, selectedKey), [nodes, selectedKey])
  const [focusKey, setFocusKey] = useState<string | null>(null)
  const listRef = useRef<HTMLElement | null>(null)
  const [truncated, setTruncated] = useState<ReadonlySet<string>>(() => new Set())

  // Tab 停点：上次键盘停的那行还在就用它，不然用选中行，再不然第一行。
  const tabKey = rows.some(row => row.node.key === focusKey) ? focusKey
    : rows.some(row => row.node.key === selectedKey) ? selectedKey
      : rows[0]?.node.key ?? null

  // 哪些名字被省略了：只给它们挂全名提示。
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const measure = () => {
      const next = new Set<string>()
      list.querySelectorAll<HTMLElement>('.eqb-tree-label').forEach((el) => {
        if (el.scrollWidth > el.clientWidth + 1 && el.dataset.key) next.add(el.dataset.key)
      })
      setTruncated(current => (current.size === next.size && [...next].every(key => current.has(key)) ? current : next))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(list)
    return () => observer.disconnect()
  }, [rows])

  const focusRow = useCallback((key: string) => {
    setFocusKey(key)
    const el = listRef.current?.querySelector<HTMLElement>(`[data-tree-key="${CSS.escape(key)}"]`)
    el?.focus()
  }, [])

  function onKeyDown(event: KeyboardEvent<HTMLElement>, index: number) {
    const row = rows[index]
    const key = row.node.key
    switch (event.key) {
      case 'ArrowDown': if (rows[index + 1]) focusRow(rows[index + 1].node.key); break
      case 'ArrowUp': if (rows[index - 1]) focusRow(rows[index - 1].node.key); break
      case 'Home': if (rows[0]) focusRow(rows[0].node.key); break
      case 'End': if (rows.length) focusRow(rows[rows.length - 1].node.key); break
      case 'ArrowRight':
        if (row.hasChildren && !row.expanded) onToggle(key)
        else if (row.expanded && rows[index + 1]) focusRow(rows[index + 1].node.key)
        break
      case 'ArrowLeft':
        if (row.expanded) onToggle(key)
        else if (row.parentKey) focusRow(row.parentKey)
        break
      case 'Enter':
      case ' ':
        onSelect(key)
        break
      default:
        return
    }
    event.preventDefault()
  }

  return (
    <FluidHoverList as="ul" ref={listRef} role="tree" aria-label={label} itemSelector=".eqb-tree-row"
      className={className ? `eqb-tree ${className}` : 'eqb-tree'}>
      {rows.map((row, index) => {
        const { node } = row
        const selected = node.key === selectedKey
        const name = <span className="eqb-tree-label" data-key={node.key}>{node.label}</span>
        return (
          <li
            key={node.key}
            role="treeitem"
            className="eqb-tree-row"
            data-tree-key={node.key}
            data-on-path={onPath.has(node.key) ? '' : undefined}
            aria-level={row.level}
            aria-setsize={row.setSize}
            aria-posinset={row.posInSet}
            aria-expanded={row.hasChildren ? row.expanded : undefined}
            aria-selected={selected}
            tabIndex={node.key === tabKey ? 0 : -1}
            style={{ '--eqb-tree-level': row.level - 1 } as CSSProperties}
            onClick={() => { setFocusKey(node.key); onSelect(node.key) }}
            onKeyDown={event => onKeyDown(event, index)}
          >
            {row.hasChildren
              ? (
                <button type="button" className="eqb-tree-toggle" tabIndex={-1} aria-hidden="true"
                  data-expanded={row.expanded ? '' : undefined}
                  onClick={(event) => { event.stopPropagation(); onToggle(node.key) }}>
                  <Chevron />
                </button>
              )
              : <span className="eqb-tree-toggle" aria-hidden="true" />}
            {truncated.has(node.key) ? <Tooltip content={node.label}>{name}</Tooltip> : name}
            {node.count !== undefined && <span className="eqb-tree-count">{node.count}</span>}
          </li>
        )
      })}
    </FluidHoverList>
  )
}
