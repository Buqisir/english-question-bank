// BUB-376 第 4、5 步：左边的页轨（72px）和「目录」浮层（Owner 2026-12-06 定稿，规格「改动三」「改动四」）。
//
// 页轨：顶上一个「目录」键；下面一面一张缩略图（A3 两页一对，标「1 正」「1 反」；A4 一页一张；卷面一张长条），
// 图上用灰块画每一组的位置和长短，下半截空着就是还能放东西。正在看的那一面描墨边、标签加粗；
// 选中那一组的灰块是雾蓝 42%，卷面上悬停的组 24%，正在删的 30% 透明。整面缩略图都能点：点到哪个高度，
// 选中那里最近的一组并滚过去；点标签滚到那一面。悬停或键盘焦点到一面上，出一个只有字的提示（Tooltip）。
//
// 目录：点「目录」或按 /（工作台挂在整个文档上），以不锁页面的浮层（Popover）盖在卷面上，宽 312。
// 顶上是筛选框（打开时焦点就在里面）：打字按组名、来源篇筛；回车跳到第一条并关上；↓ 进列表；Esc 先清空再关。
// 列表按面分段（「第 1 张 · 正面  p1–2」），每行：组名、来源篇、页码；选中的行字重 600、垫选中灰。
// 行上：点或回车跳过去；↑↓ 换行；Alt+↑↓ 挪一格；空格拎起（Sortable，键盘不带动效）；Delete / Backspace 移除；
// 「…」里有上移、下移、移除。筛选时不能拖，写一行「清空筛选后可拖动」。
//
// 借鉴：PDF.js 缩略图侧栏、VS Code minimap（页轨只画块不画字）；Notion / Obsidian 浮动目录的筛选框；
// dnd-kit sortable（让位式拖拽）。没用：刻度目录（表达不了哪两页印在一起、哪页底下空着）。
import { useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref, type RefObject } from 'react'
import { ArrowDown, ArrowUp, Ellipsis, List, Trash } from '../../icons'
import { Menu } from '../../shared-ui/Menu.tsx'
import { Popover } from '../../shared-ui/Popover.tsx'
import { SearchField } from '../../shared-ui/SearchField.tsx'
import { SortableList, type SortableVia } from '../../shared-ui/Sortable.tsx'
import { Tooltip } from '../../shared-ui/Tooltip.tsx'
import { readingLetter } from '../../domain/groupDisplayName'
import { groupTypeLabel, type DraftPaperItem } from '../../domain/questionBank'
import { draftItemLabel } from './draftItemLabel.ts'
import { groupFaceIndex, groupPageRange, nearestGroupOnFace, type RailFace } from './draftPaperFaces.ts'

// 单页缩略图 28 × 40（A4 比例）；卷面长条宽 56，高照比例、最多 480。
const THUMB_PAGE_WIDTH = 28
const SHEET_THUMB_WIDTH = 56
const SHEET_THUMB_MAX_HEIGHT = 480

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
  /** 跨页 / 跨面的组：目录行后面写一个小字签，页轨提示里也写。只是提示（Owner 2026-12-06）。 */
  crossing?: ReadonlyMap<string, { label: string; reason: string }>
  /** 目录标题下面一行：「共 6 页 · A3 3 面 · 2 张纸」。 */
  statsText?: string
  blankHalf?: boolean
  tocOpen: boolean
  /** 键盘（/）打开的：直接出现，不带动效。 */
  tocInstant: boolean
  onTocOpenChange: (open: boolean, instant?: boolean) => void
  tocButtonRef: RefObject<HTMLButtonElement | null>
  /** 选中这一组并把卷面滚过去。 */
  onPickGroup: (groupId: string) => void
  onJumpFace: (face: RailFace) => void
  onMoveItem: (itemId: string, direction: -1 | 1, animate?: boolean) => boolean
  onMoveTo: (itemId: string, toIndex: number, via: SortableVia) => void
  /** trigger：被按的那一行的主按钮，删之前用它定删完焦点落到哪。 */
  onDeleteItem: (item: DraftPaperItem, trigger: HTMLElement) => void
  /** 目录列表的 ref，给 useFlipRows：「…」里上移下移时行走过去。 */
  listRef?: Ref<HTMLElement>
}

export function DraftPaperPageRail(props: DraftPaperPageRailProps): ReactNode {
  const { faces, currentFaceIndex, selectedGroupId, hoverGroupId, removingGroupIds, crossing, items, tocButtonRef } = props
  const labelOf = (groupId: string) => {
    const item = items.find((entry) => entry.groupId === groupId)
    return item ? draftItemLabel(items, item) : groupId
  }

  function faceTip(face: RailFace) {
    // 两组可以同名（两篇没有字母的阅读、两道语法填空），key 用 groupId。
    const names = [...new Set(face.blocks.map((block) => block.groupId))].map((groupId) => {
      const pages = face.blocks.filter((block) => block.groupId === groupId).map((block) => face.pageNumbers[block.page]).filter(Boolean)
      const tag = crossing?.get(groupId)
      return { groupId, text: `${labelOf(groupId)}${pages.length ? ` · p${[...new Set(pages)].join('–')}` : ''}${tag ? ` · ${tag.label}` : ''}` }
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
      props.onJumpFace(face)
      const first = face.blocks[0]?.groupId
      if (first) props.onPickGroup(first)
      return
    }
    const box = event.currentTarget.getBoundingClientRect()
    const x = (event.clientX - box.left) / box.width
    const y = (event.clientY - box.top) / box.height
    const page = face.slots === 2 && x >= 0.5 ? 1 : 0
    const groupId = nearestGroupOnFace(face, page, y)
    if (groupId) props.onPickGroup(groupId)
    else props.onJumpFace(face)
  }

  return (
    // data-draft-order / data-draft-item-order：左栏顺序（按组 / 按项），给验证脚本读，不用每次打开目录。
    <nav className="draft-paper-rail draft-page-rail" aria-label="卷面目录" data-draft-order={items.map((item) => item.groupId).join(' ')} data-draft-item-order={items.map((item) => item.id).join(' ')}>
      <button
        ref={tocButtonRef}
        type="button"
        className="draft-page-rail-toc"
        aria-haspopup="dialog"
        aria-expanded={props.tocOpen}
        aria-keyshortcuts="/"
        title="目录（/）"
        onClick={() => props.onTocOpenChange(!props.tocOpen)}
      >
        <List size={18} aria-hidden="true" />
        <span>目录</span>
      </button>
      <ol className="draft-page-rail-faces">
        {faces.map((face) => {
          const sheet = face.pageNumbers.length === 0
          const pageWidth = sheet ? SHEET_THUMB_WIDTH : THUMB_PAGE_WIDTH
          const pageHeight = sheet ? Math.min(SHEET_THUMB_MAX_HEIGHT, Math.round(SHEET_THUMB_WIDTH * face.aspect)) : Math.round(THUMB_PAGE_WIDTH * face.aspect)
          const current = face.index === currentFaceIndex
          return (
            <li key={face.index} className={`draft-page-rail-face${current ? ' is-current' : ''}`} aria-current={current ? 'location' : undefined}>
              {face.label && (
                <button type="button" className="draft-page-rail-label" tabIndex={-1} onClick={() => props.onJumpFace(face)}>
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
                      className={`draft-page-rail-page${slot === 1 && face.pageNumbers.length < 2 && !sheet ? ' is-blank' : ''}`}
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
      <DraftPaperToc
        items={items}
        faces={faces}
        selectedGroupId={selectedGroupId}
        crossing={crossing}
        statsText={props.statsText}
        blankHalf={props.blankHalf}
        tocOpen={props.tocOpen}
        tocInstant={props.tocInstant}
        onTocOpenChange={props.onTocOpenChange}
        tocButtonRef={tocButtonRef}
        onPickGroup={props.onPickGroup}
        onMoveItem={props.onMoveItem}
        onMoveTo={props.onMoveTo}
        onDeleteItem={props.onDeleteItem}
        listRef={props.listRef}
      />
    </nav>
  )
}

type DraftPaperTocProps = Pick<DraftPaperPageRailProps,
  'items' | 'faces' | 'selectedGroupId' | 'crossing' | 'statsText' | 'blankHalf' | 'tocOpen' | 'tocInstant' | 'onTocOpenChange'
  | 'tocButtonRef' | 'onPickGroup' | 'onMoveItem' | 'onMoveTo' | 'onDeleteItem' | 'listRef'>

function DraftPaperToc(props: DraftPaperTocProps): ReactNode {
  const { items, faces, selectedGroupId, crossing, tocOpen, tocButtonRef, listRef } = props
  const [query, setQuery] = useState('')
  const inputRef = useRef<HTMLInputElement | null>(null)
  const listBoxRef = useRef<HTMLDivElement | null>(null)
  const trimmed = query.trim().toLowerCase()

  // 来源篇（原卷第几篇）：阅读写「原卷 B 篇」，筛选也按它找。
  const sourceOf = (item: DraftPaperItem) => {
    const letter = item.questionGroup?.groupType === 'reading' ? readingLetter(item.questionGroup) : null
    return !item.groupMissing && letter ? `原卷 ${letter} 篇` : ''
  }
  const matches = (item: DraftPaperItem) => {
    if (!trimmed) return true
    const hay = [draftItemLabel(items, item), sourceOf(item), item.questionGroup?.title ?? ''].join(' ').toLowerCase()
    return hay.includes(trimmed)
  }
  const shown = items.filter(matches)
  const ids = shown.map((item) => item.id)
  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items])

  // 按面分段：一行是一面里的第一组时，在这一行上面写这一面的叫法。缺题（卷面上看不到）排在一段「卷面上看不到」里。
  const headingFor = (item: DraftPaperItem, index: number) => {
    const faceOf = (entry: DraftPaperItem) => (entry.groupMissing ? -1 : groupFaceIndex(faces, entry.groupId))
    const face = faceOf(item)
    const previous = index > 0 ? faceOf(shown[index - 1]) : undefined
    if (face === previous || face === null) return null
    if (face === -1) return '卷面上看不到'
    const entry = faces[face]
    if (!entry || entry.pageNumbers.length === 0) return null
    const pages = entry.pageNumbers.length > 1 ? `p${entry.pageNumbers[0]}–${entry.pageNumbers.at(-1)}` : `p${entry.pageNumbers[0]}`
    return entry.title.startsWith('第') && entry.title.includes('张') ? `${entry.title}\u3000${pages}` : entry.title
  }

  function rowButtons() {
    return [...(listBoxRef.current?.querySelectorAll<HTMLButtonElement>('.draft-toc-row-main') ?? [])]
  }

  function close(returnFocus = true) {
    props.onTocOpenChange(false)
    setQuery('')
    if (returnFocus) tocButtonRef.current?.focus({ preventScroll: true })
  }

  function jump(item: DraftPaperItem) {
    if (item.groupMissing) return
    close(false)
    props.onPickGroup(item.groupId)
  }

  function handleFilterKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape' && query) {
      // Esc 先清空，再按一次才关（浮层自己听 document 上的 Esc，preventDefault 让它这一次不关）。
      event.preventDefault()
      setQuery('')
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
    <Popover
      open={tocOpen}
      onClose={(reason) => close(reason === 'escape')}
      anchorRef={tocButtonRef}
      label="目录"
      placement="right-start"
      instant={props.tocInstant}
      initialFocusRef={inputRef}
      className="draft-toc"
      style={{ width: '312px' }}
    >
      <div className="draft-toc-body" ref={listBoxRef}>
      <div className="draft-toc-head">
        <h2 className="draft-toc-title">目录</h2>
        {props.statsText && <p className="draft-toc-stats draft-paper-rail-meta">{props.statsText}{props.blankHalf ? ' · 最后一面右半空白' : ''}</p>}
      </div>
      <SearchField
        tier="compact"
        label="筛选题组"
        placeholder="筛选题组（组名、来源篇）"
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
        submitDisabled={!shown.some((item) => !item.groupMissing)}
        onSubmit={(event) => {
          event.preventDefault()
          const first = shown.find((item) => !item.groupMissing)
          if (first) jump(first)
        }}
      />
      {filtering && <p className="draft-toc-hint">清空筛选后可拖动</p>}
      <div className="draft-toc-list draft-paper-rail-list" ref={listRef as Ref<HTMLDivElement> | undefined}>
        {shown.length === 0 && <p className="draft-paper-rail-empty">{items.length === 0 ? '从搜索结果添加题组。' : '没有对得上的题组。'}</p>}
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
            const index = shown.indexOf(item)
            const fullIndex = items.indexOf(item)
            const label = draftItemLabel(items, item)
            const source = sourceOf(item)
            const pages = item.groupMissing ? '' : groupPageRange(faces, item.groupId)
            const heading = headingFor(item, index)
            const selected = item.groupId === selectedGroupId
            const tag = item.groupMissing ? undefined : crossing?.get(item.groupId)
            // 全名 · 题型 · N 题放在悬停提示里，行上只留名字（左栏旧行的做法，搬进目录）；跨面的原因接在后面。
            const groupTypeText = groupTypeLabel[item.questionGroup?.groupType || 'other']
            const questionCount = item.questionGroup?.questionCount || 0
            const rowTitle = item.groupMissing
              ? undefined
              : [`${label}${source ? `（${source}）` : ''} · ${groupTypeText} · ${questionCount} 题`, tag?.reason].filter(Boolean).join('\n')
            return (
              <>
                {heading && <p className="draft-toc-heading" aria-hidden={undefined}>{heading}</p>}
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
                    aria-label={[label, source, pages, tag?.label].filter(Boolean).join('，')}
                    title={rowTitle}
                    onClick={() => jump(item)}
                    onKeyDown={(event) => {
                      state.handleProps.onKeyDown?.(event)
                      if (!event.defaultPrevented) handleRowKey(event, item)
                    }}
                  >
                    <span className="draft-paper-rail-label">{label}</span>
                    {source && <span className="draft-paper-rail-source">{source}</span>}
                    {tag && <span className="draft-paper-rail-tag">{tag.label}</span>}
                    {pages && <span className="draft-toc-pages">{pages}</span>}
                  </button>
                  <Menu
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
                  />
                </div>
              </>
            )
          }}
        />
      </div>
      </div>
    </Popover>
  )
}
