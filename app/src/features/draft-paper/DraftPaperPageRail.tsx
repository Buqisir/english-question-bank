// 左边的页轨（72px）和「结构」栏（草稿卷第二轮，Owner 2026-12-10 定；12-06 的页轨仍按 BUB-376 第 4 步）。
//
// 页轨：顶上一个「结构」键；下面一面一张缩略图（A3 两页一对，标「1 正」「1 反」；A4 一页一张），
// 图上用灰块画每一组的位置和长短，下半截空着就是还能放东西。正在看的那一面描墨边、标签加粗；
// 选中那一组的灰块是雾蓝 42%，卷面上悬停的组 24%，正在删的 30% 透明。整面缩略图都能点：点到哪个高度，
// 选中那里最近的一组并滚过去；点标签滚到那一面。悬停或键盘焦点到一面上，出一个只有字的提示（Tooltip）。
//
// 结构栏（DraftPaperStructure，放进共享侧栏 SidePanel，宽 248，可钉住，记在本机）：替换 12-06 的「目录」浮层。
// 浮层盖卷面、开合频繁；做排卷的工具都把结构和纸分成两块看（Word 导航窗格、PDF.js 侧栏、Reactive Resume 左栏）。
// 一条平的列表：每行组名、一小段不随位置变的辨认信息（话题，没有话题用正文开头几个词）、行尾页码（「2–3 页」）。
// 去掉了 12-06 每行前的「第 n 页」小标题和「跨页」标签（一组常常一页多，于是每行一个小标题、几乎每行都跨页，等于没说）。
// 顶上筛选框：打字按组名、来源篇、辨认信息筛；回车跳到第一条；↓ 进列表；Esc 先清空。
// 行上：点或回车跳过去；↑↓ 换行；Alt+↑↓ 挪一格；空格拎起（Sortable，键盘不带动效）；Delete / Backspace 移除；
// 「…」里有上移、下移、移除。筛选时不能拖，写一行「清空筛选后可拖动」。
//
// 借鉴：PDF.js 缩略图侧栏、VS Code minimap（页轨只画块不画字）；Word 导航窗格（排结构在结构栏里拖）；
// dnd-kit sortable（让位式拖拽）。没用：刻度目录（表达不了哪两页印在一起、哪页底下空着）。
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref, type RefObject } from 'react'
import { ArrowDown, ArrowUp, Ellipsis, List, Trash } from '../../icons'
import { Menu } from '../../shared-ui/Menu.tsx'
import { SearchField } from '../../shared-ui/SearchField.tsx'
import { SortableList, type SortableVia } from '../../shared-ui/Sortable.tsx'
import { Tooltip } from '../../shared-ui/Tooltip.tsx'
import { readingLetter } from '../../domain/groupDisplayName'
import { groupTypeLabel, type DraftPaperItem } from '../../domain/questionBank'
import { draftItemLabel, draftItemQuestionCount } from './draftItemLabel.ts'
import { groupPageRange, nearestGroupOnFace, type RailFace } from './draftPaperFaces.ts'

// 单页缩略图 28 × 40（A4 比例）。
const THUMB_PAGE_WIDTH = 28

export type DraftPaperPageRailProps = {
  /** 左栏顺序（挪动、删除马上反映在这里，服务器回话以后再定）。 */
  items: DraftPaperItem[]
  faces: RailFace[]
  /** 正在看的那一面。 */
  currentFaceIndex: number | null
  selectedGroupId: string | null
  hoverGroupId: string | null
  /** 已经从左栏拿掉、旧卷面上还在的组（删除中）：页轨上 30% 透明。 */
  removingGroupIds: ReadonlySet<string>
  /** 结构栏开着没有（「结构」键的 aria-expanded）。 */
  structureOpen: boolean
  onToggleStructure: () => void
  structureButtonRef?: RefObject<HTMLButtonElement | null>
  /** 选中这一组并把卷面滚过去。 */
  onPickGroup: (groupId: string) => void
  onJumpFace: (face: RailFace) => void
}

export function DraftPaperPageRail(props: DraftPaperPageRailProps): ReactNode {
  const { faces, currentFaceIndex, selectedGroupId, hoverGroupId, removingGroupIds, items, structureOpen, onToggleStructure, structureButtonRef, onPickGroup, onJumpFace } = props
  const labelOf = (groupId: string) => {
    const item = items.find((entry) => entry.groupId === groupId)
    return item ? draftItemLabel(items, item) : groupId
  }

  function faceTip(face: RailFace) {
    // 两组可以同名（两篇没有字母的阅读、两道语法填空），key 用 groupId。
    const names = [...new Set(face.blocks.map((block) => block.groupId))].map((groupId) => {
      const pages = face.blocks.filter((block) => block.groupId === groupId).map((block) => face.pageNumbers[block.page]).filter(Boolean)
      return { groupId, text: `${labelOf(groupId)}${pages.length ? ` · p${[...new Set(pages)].join('–')}` : ''}` }
    })
    return (
      <span className="draft-page-rail-tip">
        <strong>{face.title}</strong>
        {names.length ? names.map((name) => <span key={name.groupId} data-tip-group-id={name.groupId}>{name.text}</span>) : <span>这一面还空着</span>}
      </span>
    )
  }

  function pickAt(face: RailFace, event: MouseEvent<HTMLButtonElement>) {
    // 键盘按下（detail 0）：滚到这一面，选中它的第一组。
    if (event.detail === 0) {
      onJumpFace(face)
      const first = face.blocks[0]?.groupId
      if (first) onPickGroup(first)
      return
    }
    const box = event.currentTarget.getBoundingClientRect()
    const x = (event.clientX - box.left) / box.width
    const y = (event.clientY - box.top) / box.height
    const page = face.slots === 2 && x >= 0.5 ? 1 : 0
    const groupId = nearestGroupOnFace(face, page, y)
    if (groupId) props.onPickGroup(groupId)
    else onJumpFace(face)
  }

  return (
    // data-draft-order / data-draft-item-order：左栏顺序（按组 / 按项），给验证脚本读。
    <nav className="draft-paper-rail draft-page-rail" aria-label="页面缩略图" data-draft-order={items.map((item) => item.groupId).join(' ')} data-draft-item-order={items.map((item) => item.id).join(' ')}>
      <button
        ref={structureButtonRef}
        type="button"
        className="draft-page-rail-toc draft-page-rail-structure"
        aria-expanded={structureOpen}
        aria-controls={structureOpen ? 'draft-structure-panel' : undefined}
        aria-keyshortcuts="/"
        title="结构（/）"
        onClick={onToggleStructure}
      >
        <List size={18} variant={structureOpen ? 'fill' : 'line'} aria-hidden="true" />
        <span>结构</span>
      </button>
      <ol className="draft-page-rail-faces">
        {faces.map((face) => {
          const pageWidth = THUMB_PAGE_WIDTH
          const pageHeight = Math.round(THUMB_PAGE_WIDTH * face.aspect)
          const current = face.index === currentFaceIndex
          return (
            <li key={face.index} className={`draft-page-rail-face${current ? ' is-current' : ''}`} aria-current={current ? 'location' : undefined}>
              {face.label && (
                <button type="button" className="draft-page-rail-label" tabIndex={-1} onClick={() => onJumpFace(face)}>
                  {face.label}
                </button>
              )}
              <Tooltip content={faceTip(face)} placement="right">
                <button
                  type="button"
                  className="draft-page-rail-thumb"
                  aria-label={`${face.title}：${[...new Set(face.blocks.map((block) => labelOf(block.groupId)))].join('、') || '空'}`}
                  style={{ width: `${pageWidth * face.slots + (face.slots - 1) * 2}px`, height: `${pageHeight}px` }}
                  onClick={(event) => pickAt(face, event)}
                >
                  {Array.from({ length: face.slots }, (_, slot) => (
                    <span
                      key={slot}
                      aria-hidden="true"
                      className={`draft-page-rail-page${slot === 1 && face.pageNumbers.length < 2 ? ' is-blank' : ''}`}
                      style={{ width: `${pageWidth}px` }}
                    >
                      {face.blocks.filter((block) => block.page === slot).map((block) => (
                        <span
                          key={`${block.groupId}-${block.top}`}
                          className="draft-page-rail-block"
                          data-rail-group-id={block.groupId}
                          data-state={block.groupId === selectedGroupId ? 'selected' : block.groupId === hoverGroupId ? 'hover' : undefined}
                          data-removing={removingGroupIds.has(block.groupId) ? '' : undefined}
                          style={{ top: `${block.top * 100}%`, height: `max(2px, ${block.height * 100}%)` }}
                        />
                      ))}
                    </span>
                  ))}
                </button>
              </Tooltip>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}

export type DraftPaperStructureProps = {
  items: DraftPaperItem[]
  faces: RailFace[]
  selectedGroupId: string | null
  /** 每一组不随位置变的辨认信息：话题，没有话题用正文开头几个词。 */
  hintOf: (item: DraftPaperItem) => string
  /** 点一行以后收起（抽屉时）。 */
  closeOnPick: boolean
  /** afterPick：点一行跳过去后收起，焦点留给卷面（Delete、Alt+↑↓ 照常管选中的组），不回「结构」键。 */
  onClose: (afterPick?: boolean) => void
  filterRef?: RefObject<HTMLInputElement | null>
  /** 大于 0 时焦点进筛选框：挂上时，以及每次变大时（卷面上按 / 打开或再按 /）。 */
  focusFilterTick?: number
  onPickGroup: (groupId: string) => void
  onMoveItem: (itemId: string, direction: -1 | 1, animate?: boolean) => boolean
  onMoveTo: (itemId: string, toIndex: number, via: SortableVia) => void
  /** trigger：被按的那一行的主按钮，删之前用它定删完焦点落到哪。 */
  onDeleteItem: (item: DraftPaperItem, trigger: HTMLElement) => void
  /** 列表的 ref，给 useFlipRows：「…」里上移下移时行走过去。 */
  listRef?: Ref<HTMLElement>
  /** 手机「结构」标签（2026-12-10）：整屏大行（56 高），点一行选中、操作走底部面板，所以行尾不放「…」
   *  （卷面上看不到的缺题项除外：它选不中，「移除」仍在「…」里）。 */
  phone?: boolean
}

/** 结构栏的内容（外壳是共享侧栏 SidePanel，由工作台放）。 */
export function DraftPaperStructure(props: DraftPaperStructureProps): ReactNode {
  const { items, faces, selectedGroupId, listRef, hintOf } = props
  const [query, setQuery] = useState('')
  const ownInputRef = useRef<HTMLInputElement | null>(null)
  const inputRef = props.filterRef ?? ownInputRef
  const listBoxRef = useRef<HTMLDivElement | null>(null)
  const trimmed = query.trim().toLowerCase()
  const focusFilterTick = props.focusFilterTick ?? 0
  // 按 / 打开时栏可能还没挂上（钉住的栏要等一帧排版），所以由栏自己在挂上后把焦点放进筛选框。
  useEffect(() => {
    if (focusFilterTick > 0) inputRef.current?.focus({ preventScroll: true })
  }, [focusFilterTick, inputRef])

  // 来源篇（原卷第几篇）：阅读写「原卷 B 篇」，筛选也按它找。
  const sourceOf = (item: DraftPaperItem) => {
    const letter = item.questionGroup?.groupType === 'reading' ? readingLetter(item.questionGroup) : null
    return !item.groupMissing && letter ? `原卷 ${letter} 篇` : ''
  }
  const matches = (item: DraftPaperItem) => {
    if (!trimmed) return true
    const hay = [draftItemLabel(items, item), sourceOf(item), hintOf(item), item.questionGroup?.title ?? ''].join(' ').toLowerCase()
    return hay.includes(trimmed)
  }
  const shown = items.filter(matches)
  const ids = shown.map((item) => item.id)
  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items])

  function rowButtons() {
    return [...(listBoxRef.current?.querySelectorAll<HTMLButtonElement>('.draft-toc-row-main') ?? [])]
  }

  function jump(item: DraftPaperItem) {
    if (item.groupMissing) return
    if (props.closeOnPick) props.onClose(true)
    props.onPickGroup(item.groupId)
  }

  function handleFilterKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape' && query) {
      // Esc 先清空（preventDefault 让侧栏这一次不收）；筛选框空着再按一次收起结构栏，钉住的也收（和 / 打开对称）。
      event.preventDefault()
      setQuery('')
    } else if (event.key === 'Escape') {
      event.preventDefault()
      props.onClose()
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      rowButtons()[0]?.focus()
    }
  }

  function handleRowKey(event: KeyboardEvent<HTMLElement>, item: DraftPaperItem) {
    if (event.altKey || event.metaKey || event.ctrlKey) return
    const buttons = rowButtons()
    const at = buttons.indexOf(event.currentTarget as HTMLButtonElement)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next = buttons[at + (event.key === 'ArrowDown' ? 1 : -1)]
      if (next) next.focus()
      else if (event.key === 'ArrowUp') inputRef.current?.focus()
    } else if ((event.key === 'Delete' || event.key === 'Backspace') && !event.repeat) {
      event.preventDefault()
      props.onDeleteItem(item, event.currentTarget)
    }
  }

  const filtering = Boolean(trimmed)
  return (
    <div className={`draft-toc-body draft-structure-body${props.phone ? ' is-phone' : ''}`} ref={listBoxRef}>
      <SearchField
        tier="compact"
        label="筛选题组"
        placeholder="筛选题组"
        value={query}
        onValueChange={setQuery}
        inputRef={inputRef}
        onKeyDown={handleFilterKey}
        onClear={() => {
          setQuery('')
          inputRef.current?.focus()
        }}
        clearLabel="清空筛选"
        submitLabel="跳到第一条"
        submitDisabled={!filtering || !shown.some((item) => !item.groupMissing)}
        onSubmit={(event) => {
          event.preventDefault()
          const first = shown.find((item) => !item.groupMissing)
          if (first) jump(first)
        }}
      />
      {filtering && <p className="draft-toc-hint">清空筛选后可拖动</p>}
      <div className="draft-toc-list draft-paper-rail-list" ref={listRef as Ref<HTMLDivElement> | undefined}>
        {shown.length === 0 && <p className="draft-paper-rail-empty">{items.length === 0 ? '还没有题组，点「加题」找题。' : '没有对得上的题组。'}</p>}
        <SortableList
          items={ids}
          disabled={filtering}
          getLabel={(id) => {
            const item = byId.get(id)
            return item ? draftItemLabel(items, item) : id
          }}
          onMove={(id, toIndex, via) => props.onMoveTo(id, toIndex, via)}
          className="draft-toc-sortable"
          renderItem={(id, state) => {
            const item = byId.get(id)
            if (!item) return null
            const fullIndex = items.indexOf(item)
            const label = draftItemLabel(items, item)
            const source = sourceOf(item)
            const hint = item.groupMissing ? '卷面上看不到' : hintOf(item)
            const pages = item.groupMissing ? '' : groupPageRange(faces, item.groupId)
            const selected = item.groupId === selectedGroupId
            // 全名 · 题型 · N 题放在悬停提示里，行上只留名字、辨认信息、页码。
            const groupTypeText = item.contentBlock ? '内容块' : groupTypeLabel[item.questionGroup?.groupType || 'other']
            const questionCount = draftItemQuestionCount(item)
            const rowTitle = item.groupMissing
              ? undefined
              : `${label}${source ? `（${source}）` : ''} · ${groupTypeText} · ${questionCount} 题`
            return (
              <div
                className={`draft-paper-rail-item draft-toc-row${selected ? ' active is-selected' : ''}${item.groupMissing ? ' is-missing is-off-paper' : ''}${state.dragging ? ' is-dragging' : ''}`}
                data-draft-group-id={item.groupId}
                data-flip-key={item.id}
              >
                <button
                  type="button"
                  {...state.handleProps}
                  className="draft-toc-row-main"
                  aria-current={selected ? 'true' : undefined}
                  aria-label={[label, hint, pages].filter(Boolean).join('，')}
                  title={rowTitle}
                  onClick={() => jump(item)}
                  onKeyDown={(event) => {
                    state.handleProps.onKeyDown?.(event)
                    if (!event.defaultPrevented) handleRowKey(event, item)
                  }}
                >
                  <span className="draft-toc-row-text">
                    <span className="draft-paper-rail-label">{label}</span>
                    {hint && <span className="draft-toc-row-hint">{hint}</span>}
                  </span>
                  {pages && <span className="draft-toc-pages">{pages} 页</span>}
                </button>
                {(!props.phone || item.groupMissing) && <Menu
                  label={`${label}的更多操作`}
                  renderTrigger={(trigger) => (
                    <button {...trigger} type="button" className="draft-toc-row-more" aria-label={`更多：${label}`} title="更多">
                      <Ellipsis size={16} aria-hidden="true" />
                    </button>
                  )}
                  items={[
                    { key: 'up', label: '上移', icon: <ArrowUp size={16} aria-hidden="true" />, disabled: fullIndex <= 0, onSelect: () => props.onMoveItem(item.id, -1) },
                    { key: 'down', label: '下移', icon: <ArrowDown size={16} aria-hidden="true" />, disabled: fullIndex >= items.length - 1, onSelect: () => props.onMoveItem(item.id, 1) },
                    { key: 'sep', separator: true },
                    {
                      key: 'remove',
                      label: '移除',
                      tone: 'danger',
                      icon: <Trash size={16} aria-hidden="true" />,
                      onSelect: () => {
                        const row = listBoxRef.current?.querySelector<HTMLElement>(`[data-flip-key="${CSS.escape(item.id)}"] .draft-toc-row-main`)
                        if (row) props.onDeleteItem(item, row)
                      },
                    },
                  ]}
                />}
              </div>
            )
          }}
        />
      </div>
    </div>
  )
}
