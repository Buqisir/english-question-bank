import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ButtonHTMLAttributes, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react'
import { Backpack, ChevronDown, Copy, FolderPlus, PaperCheck, PaperStudent, Plus, RotateCcw, Save, X } from '../../icons'
import { SidePanel } from '../../shared-ui/SidePanel.tsx'
import { useSidePanelDocked, useWide } from '../../shared-ui/useSidePanelDocked.ts'
import { DockedSheet } from '../../shared-ui/DockedSheet.tsx'
import { ViewDock } from '../../shared-ui/ViewDock.tsx'
import { easingCurve, lerpRect, placeTransform, playRigidTravel, prefersReducedMotion, readMotionRole, rigidTravelDistance, runFrameTravel, travelTiming, type FrameTravel, type MotionTiming, type Rect } from '../../shared-ui/flip.ts'
import { InfoButton } from '../../shared-ui/InfoButton.tsx'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { Button } from '../../shared-ui/Button.tsx'
import { Dialog } from '../../shared-ui/Dialog.tsx'
import { EmptyState } from '../../shared-ui/EmptyState.tsx'
import { Menu } from '../../shared-ui/Menu.tsx'
import { ObjectToolbar } from '../../shared-ui/ObjectToolbar.tsx'
import '../../shared-ui/selection.css'
import { Field, SelectField, TextField } from '../../shared-ui/Field.tsx'
import { SegmentedField } from '../../shared-ui/OptionField.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { Toast } from '../../shared-ui/Toast.tsx'
import { Tooltip } from '../../shared-ui/Tooltip.tsx'
import { InlineWaitDots } from '../../shared-ui/WaitDots.tsx'
import { useDelayedBusy, useSlowWait } from '../../shared-ui/useDelayedBusy.ts'
import { pageNavigationStartedAt } from '../../components/pageShellMotion.ts'
import { PaperGroupSkeleton, Skeleton, SkeletonOver } from '../../shared-ui/Skeleton.tsx'
import { Surface } from '../../shared-ui/Surface.tsx'
import { planFocusAfterRemoval, programmaticFocusTarget } from '../../shared-ui/focusAfterRemoval.ts'
import type { DraftPaper, DraftPaperItem, DraftPaperSummary, DraftPrintForm, GroupType, MySpaceFolder, QuestionGroupCard } from '../../domain/questionBank'
import {
  addGroupToDraftPaper,
  deleteDraftPaperItem,
  downloadDraftPaperPdf,
  fetchCurrentDraftPaper,
  fetchDraftPaper,
  fetchDraftPaperPagination,
  fetchDraftPapers,
  isUncertainDraftWrite,
  migrateAssemblyBasketToDraftPaper,
  patchDraftPaperItem,
  restoreDraftPaperItem,
  copyDraftPaper,
  createBlankDraftPaper,
  replaceDraftPaperItem,
  type DraftReplacement,
  updateDraftPaper,
} from '../../services/draftPapers'
import {
  createMySpaceFolder,
  fetchMySpace,
  saveDraftPaperToMySpace,
} from '../../services/mySpace'
import { prepareFileSaveTarget, type FileSaveMode } from '../../services/fileDownload.ts'
import {
  ASSEMBLY_BASKET_STORAGE_KEY,
  parseAssemblyBasket,
} from '../../paperAssembly/basketPersistence'
import { fetchSimilarPassages, sendSimilarPassageFeedback, similarFeedbackFields } from '../../services/similarQuestions.ts'
import { describeError, errorCopy, isChineseReason, isDraftItemAlreadyGone, notFoundSubject } from '../shared/errorCopy'
import { ApiError } from '../../services/httpClient.ts'
import { useToastPresence } from '../shared/useToastPresence.ts'
import { SimilarRecipeInfo, similarPassagesRecipeSummary, type SimilarPassagesRequestState } from '../similar-passages/SimilarPassagesPanel'
import { DraftPaperSwapDrawer } from './DraftPaperRail'
import { DraftAddPanel } from './DraftAddPanel'
import type { DraftAddActions, DraftAddReceipt } from '../../shared-ui/draftAddContext.ts'
import { DraftPaperPageRail, DraftPaperStructure } from './DraftPaperPageRail'
import { buildRailFaces, groupFaceIndex, groupPageRange, type MeasuredBlock, type MeasuredPage, type RailFace } from './draftPaperFaces.ts'
import type { SortableVia } from '../../shared-ui/Sortable.tsx'
import { draftItemLabel } from './draftItemLabel.ts'
import { DraftHistory, announce, forward, inverse, layoutOf, sortByTypeOrder, typeRank, type DraftHistoryStep, type DraftIntent, type LayoutEntry } from './draftHistory.ts'
import { useFlipRows } from './useFlipRows.ts'
import { DRAFT_PHONE_MAX_WIDTH, DRAFT_PHONE_PANEL_ID, DraftPhoneGroupSheet, DraftPhonePageBadge, DraftPhoneTabs, useDraftPhoneTab, type DraftPhoneTab } from './DraftPaperMobile.tsx'
import { useMobilePaperZoom } from './useMobilePaperZoom.ts'
import { A3_FACE_NATIVE_WIDTH_PX, PREVIEW_PAGE_SHADOW, applyA3Imposition, buildA4PreviewHtml } from './draftPaperPreviewHtml'
import { DRAFT_PAPER_PRODUCTS, type DraftPaperProduct } from '../../../../shared/draftPaperProducts.mjs'
import { draftEditFingerprint } from '../../../../shared/draftEditFingerprint.mjs'
import './DraftPaperWorkbench.css'

// similar-workbench-swap (E7, plan.md 施工要点 2 "⇄ 入口 gate"): the four v2
// engine groupTypes findSimilarPassages actually scores against
// (docs/cuts/similar-v2-engine/plan.md) — writing (and every other
// groupType) never renders the ⇄ button at all (隐藏式降级, same convention
// similar-passages-entry/E6 already established for its own CTA).
const SWAP_SUPPORTED_GROUP_TYPES = new Set<GroupType>(['reading', 'cloze', 'seven_choices', 'grammar_cloze'])

export type DraftPaperWorkbenchProps = {
  /** 存完 PDF 后提示条上的「查看个人空间」：到个人空间的 PDF 文件柜子页（第一期）；不给时回个人空间首页。 */
  onOpenSavedPdfs?: () => void
  draftPaperId?: string | null
  focusGroupId?: string | null
  onBackToWorkbench: () => void
  /** 顶栏返回键的字：App 按 draftReturnOrigin（校验过账号范围）算好的「返回整卷 / 返回题组 / 返回找题」。草稿卷自己回来处、恢复滚动，所以不交给 history.back()。 */
  backLabel: string
  onDraftChanged?: (draftPaper?: DraftPaper) => void
  runDraftWrite?: (write: () => Promise<void>) => Promise<void>
  waitForDraftWrites?: () => Promise<unknown>
  shellNav: AppTopbarNav
  /* similar-workbench-swap (E7): full corpus lookup, same map App.tsx already
     builds for similar-passages-entry's other two consumers
     (QuestionGroupDetailView, ConciergeGroupCard) — threaded through here so
     the swap drawer can tell a "thin" candidate (paper asset analyzed, DB
     not yet synced) from a real one, SW-3 parity. */
  questionGroupById: Map<string, QuestionGroupCard>
}

type RemovedDraftItem = {
  generation: number
  groupId: string
  orderIndex: number
  pageBreakBefore: boolean
  // 草稿卷提速第 2 步 (BUB-362)：移出的那一项本身，撤销时左栏先把它放回原位，不等服务器回话。
  item: DraftPaperItem
}

// 草稿卷提速第 2 步 (BUB-362)：删的那一组在服务器回话之前先从左栏拿掉；回话之前就点了撤销时，
// 它先回到左栏，删一回来就接着撤销。
type PendingRemoval = {
  generation: number
  item: DraftPaperItem
  undoRequested: boolean
  // 和这次删除同生同灭：切换草稿卷清掉 pendingRemoval 以后，删回来时仍然知道老师点过撤销。
  // restoreAfter：连删几组后一起撤销时，这一次之前移出的那几组，等这一组恢复完再按倒序放回去。
  intent: RemovalIntent
}

type RemovalIntent = { undo: boolean; restoreAfter?: RemovedDraftItem[]; folded?: RemovedDraftItem; toast?: boolean }

// 撤销删除时左栏先显示的位置：服务器把它插回第 orderIndex 个（从 1 数）。
function withRestoredItem(items: DraftPaperItem[], restored: DraftPaperItem | null): DraftPaperItem[] {
  if (!restored || items.some(item => item.groupId === restored.groupId)) return items
  const index = Math.min(Math.max(restored.orderIndex - 1, 0), items.length)
  return [...items.slice(0, index), restored, ...items.slice(index)]
}

// 提示行（shared-ui/Notice）用的出错：自己的话（哪里没成功、东西还在不在）在前，后面是 errorCopy 换好的中文
// （东西不在了、暂时没连上、服务器写给老师的中文原因），认不出来的报错不另写兜底的话（No-Literal-Fallback）。
// 原始报错只给 console，不给老师看（verify-error-copy-mainline）；英文原话和状态码从不登。
// retryable 为假（东西不在了、服务器有理由地拒了）时不给「重试」，再点一次结果一样。
type Failure = { lead: string; detail: string; retryable?: boolean; retry?: () => void }

// 服务器原话：只用来认出没给中文原因的拒绝，不直接给老师看。
function rawReason(error: unknown): string {
  if (error instanceof ApiError) return error.serverMessage
  if (error instanceof Error) return error.message
  return ''
}

// 不在了的是什么：按服务器的话认（题组、原卷、草稿卷），认不出来才默认说草稿卷。
function subjectOf(error: unknown) {
  return { subject: notFoundSubject(error) ?? '这份草稿卷' }
}

function failure(task: string, error: unknown, keep?: string): Failure {
  console.error(task, error)
  const copy = errorCopy(error, subjectOf(error))
  const lead = keep ? `${task}没成功，${keep}` : `${task}没成功`
  // 服务器回了 400 却没给中文原因（多半是排版、数据库这类没分好类的意外）：不说「这一步做不了」，保留「重试」。
  if (copy.kind === 'rejected' && !isChineseReason(rawReason(error))) return { lead, detail: '', retryable: true }
  return { lead, detail: copy.kind === 'unknown' && !isChineseReason(rawReason(error)) ? '' : copy.text, retryable: copy.retryable }
}

// 只在再试有用的时候挂「重试」。
function withRetry(value: Failure, retry: () => void): Failure {
  return value.retryable === false ? value : { ...value, retry }
}

// 排序没存上（BUB-467）：整批退回到上次确认的顺序，提示「没排成，已恢复」+「重试」，不自动消失。
function rolledBackLine(error: unknown): string {
  const { detail } = failure('保存排序', error)
  return detail ? `没排成，已恢复：${detail}` : '没排成，已恢复'
}

// 只放得下一个字符串的地方（保存状态的 title、读屏名字、⋯ 面板那一行）用。
function failureLine(task: string, error: unknown): string {
  const { lead, detail } = failure(task, error)
  return detail ? `${lead}：${detail}` : lead
}

// 顶栏下那行保存出错：再试有用才收尾「再试一次」。东西不在了、服务器有理由地拒了，再试结果一样，不说；
// 原因里已经写了「稍后再试」的，也不重复。
function saveFailureLine(task: string, error: unknown): string {
  const { lead, detail, retryable } = failure(task, error)
  const line = detail ? `${lead}：${detail}` : lead
  return retryable === false || /再试|重试/.test(detail) ? line : `${line}，再试一次`
}

function getLegacyBasketGroupIds() {
  if (typeof window === 'undefined') return []
  const raw = window.localStorage.getItem(ASSEMBLY_BASKET_STORAGE_KEY)
  const items = parseAssemblyBasket(raw) || []
  return items.map((item) => item.id).filter(Boolean)
}

function clearLegacyBasket() {
  if (typeof window === 'undefined') return
  window.localStorage.removeItem(ASSEMBLY_BASKET_STORAGE_KEY)
}

// 一次挪动只发一次分页请求（Owner 2026-11-14，fix-waiting/README.md「为什么要等一两分钟」第 3 条）：
// 服务器保存题组表时把 order_index 按新顺序重编成 1..n（server/draft-paper/draftPaperStore.mjs
// updateDraftPaper + normalizeDraftItemOrder）。乐观更新这边也照样重编，PATCH 回来的题组表和
// 乐观的那份 itemsLayoutKey 一样，就不会因为编号不同再触发一次分页请求。
function renumberItems(items: DraftPaperItem[]): DraftPaperItem[] {
  return items.map((item, index) => (item.orderIndex === index + 1 ? item : { ...item, orderIndex: index + 1 }))
}

function reorderItems(items: DraftPaperItem[], itemId: string, direction: -1 | 1) {
  const index = items.findIndex((item) => item.id === itemId)
  const nextIndex = index + direction
  if (index < 0 || nextIndex < 0 || nextIndex >= items.length) return items
  const next = [...items]
  const [item] = next.splice(index, 1)
  next.splice(nextIndex, 0, item)
  return renumberItems(next)
}

type OrderFailure = {
  desiredIds: string[]
  baseline: string
  attempted: string
  uncertain: boolean
}

function layoutShape(items: readonly DraftPaperItem[]): LayoutShape {
  return items.map((item) => ({ groupId: item.groupId, pageBreakBefore: Boolean(item.pageBreakBefore) }))
}

// 手感（第二轮线程 3，BUB-467）：排序排队时，别的改动（移除、撤销移除、换篇、加题）可能先落库。
// 想要的顺序按 id 套到服务器确认的题组表上：想要的顺序里有的照想要的排，想要的顺序里没有的
// （刚加进来、刚放回来的）留在它在确认表里的位置；想要的顺序里有、确认表里已经没有的（删掉了）跳过。
// 这样连按的每一下都算数，不会因为中间夹了一次移除就整批作废。
function mergeOrder(confirmed: readonly DraftPaperItem[], desiredIds: readonly string[]): DraftPaperItem[] {
  const byId = new Map(confirmed.map((item) => [item.id, item]))
  const wanted = desiredIds.flatMap((id) => {
    const item = byId.get(id)
    return item ? [item] : []
  })
  const wantedIds = new Set(wanted.map((item) => item.id))
  const merged = [...wanted]
  confirmed.forEach((item, index) => {
    if (wantedIds.has(item.id)) return
    merged.splice(Math.min(index, merged.length), 0, item)
  })
  return renumberItems(merged)
}

// 移出题组、撤销移出以后要放的焦点（见下面「删后焦点」那一段）。
type PendingDraftFocus = {
  kind: 'remove' | 'undo'
  generation: number
  /** 每次调用重新查页面：要落的那个键还不在（卷面还在重排）就返回 null。 */
  find: () => HTMLElement | null
  /** 发起时焦点在哪（被移出那一组的「更多题组操作」、提示里的「撤销」）。 */
  from: HTMLElement | null
  /** 等的过程中已经先放过一次的键。 */
  placed: HTMLElement | null
  /** 撤销时被撤回的那一组：它还在卷上（没缺题）就一直等到它的工具条挂上，不提前兜底。 */
  waitForGroupId?: string
  /** 要落的键都在左栏里（左栏缺题项的「移除」）：不随卷面重排卸掉，不用等卷面排好，删完马上落。 */
  railOnly?: boolean
}

// 打开草稿卷的灰块：目录板里几行（宽度错开，像「1 阅读 A」这类短行），纸上一份卷头加两组卷面灰块。
const DRAFT_SKELETON_RAIL_WIDTHS = [104, 88, 112]

/** 一张 A4 的灰块（等待第四轮）：位置、大小照预览里的 .preview-page（794 宽、离纸栏顶 24）。对读屏隐藏。 */
function DraftSheetSkeleton() {
  return (
    <div className="draft-skeleton-sheet" aria-hidden="true">
      <div className="draft-skeleton-sheet-head">
        <Skeleton width={180} height={20} />
        <Skeleton width={240} height={12} />
      </div>
      <PaperGroupSkeleton />
      <PaperGroupSkeleton />
    </div>
  )
}

function createReplacementItemId() {
  if (typeof crypto.randomUUID === 'function') return `draft-item-${crypto.randomUUID()}`
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return `draft-item-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

type PreviewFrame = { id: number; html: string; a3: boolean }

// BUB-376 第 2 步：一组在卷面上的位置，相对 .draft-paper-col。跨页的组有几块；page 是第一块所在那一页（A3 是那半面）。
type PaperBox = { top: number; left: number; width: number; height: number }
// obstacles：和这一组同一页、不属于任何组的字和线（大题标题、「第一节」那一行、分隔线），选中框不压上去。
// startsPage：这一组是它那一页上的第一组（前面没有别的组），这时「前置分页」不会让卷面有任何变化。
type GroupGeometry = { blocks: PaperBox[]; page: { top: number; left: number; width: number }; obstacles?: PaperBox[]; startsPage?: boolean }
// 选中框（Owner 2026-12-06 上手后：原来 1px、离字 3px「小家子气」；第二次又说再大一点、呼吸感再强）：
// 左右离内容 16px；上下离字 10px（框按字算，见 visibleGroupRect），但不越过和上一组 / 下一组之间空白的中线。
const SELECT_OUTSET_X_PX = 16
const SELECT_OUTSET_Y_PX = 10

/**
 * 用户一动（滚轮、触摸、按键）就调 onUser，返回拆掉监听的函数。卷面在 iframe 里：鼠标停在纸上时滚轮事件只发给 iframe 自己的
 * window，父窗口听不到（Owner 2026-12-06 上手：点缩略图以后 5 秒里往下滚，页面一次次被拽回去，「阻尼重、框跟不上」）。
 * 所以每个预览 iframe 也挂一份。
 */
function listenUserScrollIntent(onUser: () => void): () => void {
  const targets: Window[] = [window]
  for (const frame of Array.from(document.querySelectorAll<HTMLIFrameElement>('.draft-a4-sheet iframe'))) {
    try {
      if (frame.contentWindow && frame.contentWindow.document) targets.push(frame.contentWindow)
    } catch {
      // 跨源的不管（预览都是 srcDoc，同源）。
    }
  }
  for (const target of targets) {
    target.addEventListener('wheel', onUser, { passive: true })
    target.addEventListener('touchstart', onUser, { passive: true })
    target.addEventListener('keydown', onUser)
  }
  return () => {
    for (const target of targets) {
      target.removeEventListener('wheel', onUser)
      target.removeEventListener('touchstart', onUser)
      target.removeEventListener('keydown', onUser)
    }
  }
}

/** 选中框的位置：内容盒子往外放，上下不压到同一页上左右重叠的别的组。 */
// 一组在这一页上看得见的那一块：截到它所在页的版心（.pagedjs_area）里。分页时被挤到下一页的内容
// 有时还撑在这一页的元素里（读后续写的分栏溢出，实测元素宽 2436px、版心只有 643px，高度撑到页底），
// 不截的话选中框会把整张 A3 都框进去（Owner 2026-12-06 上手截图）。
function visibleGroupRect(element: Element): DOMRect {
  const box = element.getBoundingClientRect()
  const area = element.closest('.pagedjs_area')
  if (!area) return box
  const clip = area.getBoundingClientRect()
  const left = Math.max(box.left, clip.left)
  let top = Math.max(box.top, clip.top)
  // 卷头大标题和第一组叠在同一处起头（实测两者 top 相同）：框从标题下沿开始，不压在标题字上。
  for (const heading of area.querySelectorAll('h1')) {
    if (heading.closest('[data-group-id]')) continue
    const rect = heading.getBoundingClientRect()
    if (rect.top <= top + 1 && rect.bottom > top) top = rect.bottom
  }
  const right = Math.min(box.right, clip.right)
  const bottom = Math.min(box.bottom, clip.bottom)
  // 上下按这一块里真看得见的字和图算（Owner 2026-12-06 第二次说框要有呼吸感）：组和组的盒子是贴着排的，
  // 两组之间的空白其实落在盒子里面；按字算，这段空白才腾得出来给选中框留白。溢出到版心外的元素（读后续写）
  // 高度一直撑到页底，按字算也顺带截掉。块元素自己的框也是撑开的，不算。
  const ink = inkExtent(element, { left, right, top, bottom })
  return ink
    ? new DOMRect(left, ink.top, Math.max(0, right - left), Math.max(0, ink.bottom - ink.top))
    : new DOMRect(left, top, Math.max(0, right - left), Math.max(0, bottom - top))
}

// 一块里看得见的字（文字节点的行框）和图、表、线在 clip 里的上下沿。什么都没有时返回 null。
function inkExtent(element: Element, clip: { left: number; right: number; top: number; bottom: number }): { top: number; bottom: number } | null {
  const doc = element.ownerDocument
  const range = doc.createRange()
  let top = Infinity
  let bottom = -Infinity
  const take = (rect: DOMRect) => {
    if (rect.width <= 0 || rect.height <= 0 || rect.left >= clip.right || rect.right <= clip.left || rect.top >= clip.bottom || rect.bottom <= clip.top) return
    top = Math.min(top, Math.max(rect.top, clip.top))
    bottom = Math.max(bottom, Math.min(rect.bottom, clip.bottom))
  }
  const walker = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim()) continue
    range.selectNodeContents(node)
    for (const line of range.getClientRects()) take(line)
  }
  for (const figure of element.querySelectorAll('*')) {
    if (drawsInk(figure)) take(figure.getBoundingClientRect())
  }
  return top < bottom ? { top, bottom } : null
}

// 自己画得出东西的元素：图、表、线、输入框，或者带边框 / 底色 / 底图的盒子（作文的答题框没有字，只有框线）。
const drawsInkCache = new WeakMap<Element, boolean>()
function drawsInk(element: Element): boolean {
  const cached = drawsInkCache.get(element)
  if (cached !== undefined) return cached
  let ink = /^(IMG|SVG|CANVAS|TABLE|HR|INPUT|TEXTAREA)$/i.test(element.tagName)
  const style = ink ? null : element.ownerDocument.defaultView?.getComputedStyle(element)
  if (style) {
    const visible = (color: string) => color !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(color)
    ink = (['Top', 'Right', 'Bottom', 'Left'] as const).some((side) => Number.parseFloat(style[`border${side}Width`]) > 0
      && style[`border${side}Style`] !== 'none' && style[`border${side}Style`] !== 'hidden' && visible(style[`border${side}Color`]))
      || visible(style.backgroundColor)
      // 作文答题框的四条边是用渐变底图画的（.writing-answer-box），不是边框。
      || style.backgroundImage !== 'none'
      || (style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0)
  }
  drawsInkCache.set(element, ink)
  return ink
}

// 一页版心里不属于任何组的字和线（卷头标题、大题说明、分隔线），每一行 / 每一条一个框。
function pageObstacles(area: Element): DOMRect[] {
  const doc = area.ownerDocument
  const range = doc.createRange()
  const boxes: DOMRect[] = []
  const walker = doc.createTreeWalker(area, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim() || node.parentElement?.closest('[data-group-id]')) continue
    range.selectNodeContents(node)
    for (const line of range.getClientRects()) if (line.width > 0 && line.height > 0) boxes.push(line)
  }
  for (const element of area.querySelectorAll('*')) {
    if (element.closest('[data-group-id]') || element.querySelector('[data-group-id]') || !drawsInk(element)) continue
    const rect = element.getBoundingClientRect()
    if (rect.width > 0 && rect.height > 0) boxes.push(rect)
  }
  return boxes
}

function selectionRingBox(box: PaperBox, others: PaperBox[]): PaperBox {
  let top = box.top - SELECT_OUTSET_Y_PX
  let bottom = box.top + box.height + SELECT_OUTSET_Y_PX
  for (const other of others) {
    const overlapsX = other.left < box.left + box.width && box.left < other.left + other.width
    if (!overlapsX) continue
    const otherBottom = other.top + other.height
    // 邻组、大题标题、说明在上面 / 下面：框沿最多走到两段字之间空白的中线（选中框和邻组的悬停框不会叠在一起），
    // 而且离那一行字至少 SELECT_CLEAR_PX；空白窄到中线也不够 3px 时宁可贴近本组，最多贴到本组第一行字（Owner 2026-12-11 截图：
    // 框线从上面大题标题的字脚穿过）。
    if (otherBottom <= box.top + 1 && otherBottom + SELECT_CLEAR_PX > top) {
      top = Math.max(top, Math.min(Math.max((otherBottom + box.top) / 2, otherBottom + SELECT_CLEAR_PX), box.top))
    } else if (other.top >= box.top + box.height - 1 && other.top - SELECT_CLEAR_PX < bottom) {
      bottom = Math.min(bottom, Math.max(Math.min((other.top + box.top + box.height) / 2, other.top - SELECT_CLEAR_PX), box.top + box.height))
    }
  }
  return { top, left: box.left - SELECT_OUTSET_X_PX, width: box.width + SELECT_OUTSET_X_PX * 2, height: Math.max(0, bottom - top) }
}

// 框线离上下别的字（邻组、大题标题、说明）至少这么远。
const SELECT_CLEAR_PX = 3
// 纸边投影（0 12px 32px）往外最多约 44px；iframe 会切掉画在自己外面的部分。
const PREVIEW_SHADOW_GUTTER_PX = 48
// 重排超过这么久还没回来，才在操作带上写「正在重排」（BUB-467 方案约 400ms；服务器一般 0.3 秒内回来）。不压暗卷面。
const SLOW_WAIT_MS = 400
// 顶栏撤销 / 重做键的说明里写的快捷键：苹果写 ⌘Z / ⇧⌘Z，别的写 Ctrl+Z / Ctrl+Y（两种重做键都认）。
const IS_APPLE = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
const UNDO_SHORTCUT = IS_APPLE ? '⌘Z' : 'Ctrl+Z'
const REDO_SHORTCUT = IS_APPLE ? '⇧⌘Z' : 'Ctrl+Y'
// 连着改（连删几组、连点上移）只排最后那一次。服务器重排约 0.3 秒（BUB-325 常驻页），等太久反而显慢。
const PAGINATION_DEBOUNCE_MS = 150
// 等待一定有出口（DESIGN §5，Owner 2026-12-06）：排一次卷面平时 0.3–2.5 秒（本地实测冷排 1.8 秒，常驻页 0.3 秒），
// 取约 3 倍，过 8 秒还没回来就当没排成：退回原样、给「重试」，不让工具条一直灰着。
const PAGINATION_TIMEOUT_MS = 8000
// 忙的时候点了工具条上的键：不默默吞掉，组名那里说一句为什么，停这么久。
// 卷名最多留多少字（顶栏、卷面两个改名入口一样）。
const DRAFT_TITLE_MAX_LENGTH = 60

type PaperTitleHandlers = {
  editable: boolean
  title: string
  commit: (title: string) => void
  live: (title: string) => void
  empty: () => void
  /** 卷面标题该出「点击改卷名」提示了（pointer 照悬停时机，focus 立刻），null 收起；target 是标题那段字。 */
  hint: (kind: 'pointer' | 'focus' | null, target?: HTMLElement) => void
}

// 卷面上的大标题原地改名（Owner 2026-12-06：除了顶栏，在卷子上点一点也能改）。
// 做法照 tldraw / Outline：直接编辑那段字本身，不在外面另盖一个输入框（Excalidraw 那派）：
// 卷子的字体只在 iframe 里有，盖在外面的框字体对不上，一点就像换了字。
// 只改屏幕上的预览，打印稿和 PDF 由服务器按存下的名字重新排。
// - 标题的字包进一个行内 span（不改 h1 的排版）；悬停垫一层浅灰（box-shadow 外扩，不占位）、右边一支小铅笔。
// - 点了：span 变成 contenteditable="plaintext-only"，名字全选；每打一个字顶栏跟着变（Excalidraw onChange）。
// - 回车或点别处存；Esc 还原；清空了退回原名并提示「卷名不能空」。切到别的窗口不算点别处，回来接着改（Excalidraw handleBlur）。
// - 粘贴只要纯文字、换行变空格（tldraw handlePaste）；按键不往卷面键盘那边传（Delete、Esc 不会删组、取消选中）。
// 改名改到一半，新卷面换上来（挪了一组、顶栏改名后重排）：旧页卸掉时不发 blur，改了一半的字会丢。
// 换页那一刻把编辑原样搬到新页上接着改（字、原名、光标位置都带过去），不提交也不丢（eqb-reviewer 2026-12-06）。
type PaperTitleEdit = { text: string, original: string, from: number, to: number }
const paperTitleEdits = new WeakMap<Document, { take: () => PaperTitleEdit | null, resume: (edit: PaperTitleEdit) => boolean }>()

function wirePaperTitle(doc: Document, handlers: { current: PaperTitleHandlers }) {
  const heading = doc.querySelector<HTMLElement>('.paper-header h1')
  if (!heading || heading.querySelector('[data-draft-title]')) return
  const span = doc.createElement('span')
  span.dataset.draftTitle = ''
  span.textContent = heading.textContent ?? ''
  heading.replaceChildren(span)
  // 改的时候不画框、不铺底，只有光标（Owner 2026-12-06：框廉价、高亮难看）。照 Excalidraw（编辑框 border 0、
  // outline 0、背景透明）、Outline 文档标题（border 0、outline none，点哪光标就落哪）、tldraw（编辑时不另画框）。
  // 还没点进去时，鼠标移上来照全站悬停：整块垫悬停灰（DESIGN「整块响应」，--motion-state 只变透明度）。灰块按看得见的字算，
  // 上下各让 8px、左右 12px：宋体粗字在行框里偏上，按行框算上下总不匀（Owner 2026-12-06「不太对齐」）。
  // 不挂铅笔：标题居中，铅笔挂在右边会把整体往右拽，看着不正（Owner 2026-12-06）。「点击改卷名」用全站的 Tooltip
  // （画在外面那层，iframe 里只报什么时候出），不用浏览器自带的 title 提示（字号、样子都不归我们管）。
  // 选中文字用浏览器自己的选中色，不另调。
  const root = getComputedStyle(document.documentElement)
  const token = (name: string, fallback: string) => root.getPropertyValue(name).trim() || fallback
  const ink = token('--eqb-select-ink', '31 90 122')
  const style = doc.createElement('style')
  // 卷子的中文字体按卷面上出现过的字切成小块，没出现过的字要现下载那一块；下载前浏览器用后备字体，
  // 默认后备是黑体，一打字就像换了字体。改名时把系统宋体排在后面兜底（Mac 宋体、Windows 宋体、Linux 思源宋体）。
  const serifFallback = `"Songti SC", "STSong", "SimSun", "Noto Serif CJK SC", "Source Han Serif SC", "Noto Serif SC", serif`
  const family = getComputedStyle(heading).fontFamily.replace(/,\s*serif\s*$/, '')
  style.textContent = `[data-draft-title]{position:relative;z-index:0;cursor:text;outline:none;caret-color:rgb(${ink})}`
    + `[data-draft-title][contenteditable]{font-family:${family}, ${serifFallback}}`
    + `[data-draft-title]::before{content:'';position:absolute;pointer-events:none;z-index:-1;border-radius:8px;`
    + `top:calc(var(--ink-top,0px) - 8px);bottom:calc(var(--ink-bottom,0px) - 8px);`
    + `left:-12px;right:-12px;`
    + `background:${token('--eqb-color-state-hover', 'rgba(31, 90, 122, 0.087)')};opacity:0;transition:opacity ${token('--motion-state', '120ms ease')}}`
    + `[data-draft-title][data-ready]:not([contenteditable]):hover::before{opacity:1}`
    + `[data-draft-title]:focus-visible:not([contenteditable])::before{opacity:1;outline:2px solid ${token('--eqb-color-action', '#29424d')};outline-offset:0}`
    // 自己画光标：浏览器的光标按字体的整个上下伸展画，英文大写下面拖出一截、和字对不齐（Owner 2026-12-06）。
    // 照 tldraw / Figma 自绘光标：竖线从看得见的字顶画到字底，1.5px，停着时 1.06 秒一闪，一动就先亮着。
    + `[data-draft-title][contenteditable]{caret-color:transparent}`
    + `.draft-title-caret{position:absolute;width:1.5px;border-radius:1px;background:rgb(${ink});pointer-events:none;z-index:1;`
    + `animation:draft-title-caret 1.06s steps(1) .5s infinite}`
    + `@keyframes draft-title-caret{0%{opacity:0}50%{opacity:1}}`
  doc.head.appendChild(style)
  const caret = doc.createElement('div')
  caret.className = 'draft-title-caret'
  caret.hidden = true
  caret.setAttribute('aria-hidden', 'true')
  doc.body.appendChild(caret)
  let original = ''
  let committing = false
  const sync = () => {
    if (handlers.current.editable) {
      span.dataset.ready = ''
      span.tabIndex = 0
      span.setAttribute('role', 'button')
      span.setAttribute('aria-label', `卷名：${span.textContent}，点击修改`)
    } else {
      delete span.dataset.ready
      span.removeAttribute('tabindex')
      span.removeAttribute('role')
      span.removeAttribute('aria-label')
    }
  }
  sync()
  // 量看得见的字（不是行框）离 span 四边多远，悬停灰块按字四周等距让开。字体块可能还在下载，下好了再量一次。
  // 字墨上下按卷子两种字体的实测比例算（Termes 大写和数字顶 0.70em、底贴基线；思源宋体汉字顶 0.86em、底在基线下 0.09em），
  // 基线从排出来的页面上直接量（放一个 0×0、按基线对齐的小块）。不用画布量字：Owner 的 Mac 上画布拿到的字体和卷面不一样，
  // 量出来光标比字高、底比字低（2026-12-06）。光标底和字底齐平（Owner：「光标不应该是下齐平字体吗」），
  // 小写的下伸（g、y）和括号不算，跟大多数编辑器一样只看字身。
  const measureInk = () => {
    const box = span.getBoundingClientRect()
    if (!box.width && !box.height) return
    const size = parseFloat(getComputedStyle(span).fontSize) || 16
    const probe = doc.createElement('span')
    probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline'
    span.after(probe)
    const baseline = probe.getBoundingClientRect().bottom
    probe.remove()
    const han = /[\u3400-\u9fff\uf900-\ufaff]/.test(span.textContent ?? '')
    const top = baseline - (han ? 0.86 : 0.7) * size - box.top
    const bottom = box.bottom - baseline - (han ? 0.09 : 0) * size
    span.style.setProperty('--ink-top', `${top.toFixed(1)}px`)
    span.style.setProperty('--ink-bottom', `${bottom.toFixed(1)}px`)
  }
  measureInk()
  void doc.fonts?.ready.then(measureInk)
  const px = (name: string) => parseFloat(span.style.getPropertyValue(name)) || 0
  const placeCaret = () => {
    const selection = doc.getSelection()
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null
    if (!span.isContentEditable || !range || !range.collapsed || !span.contains(range.startContainer)) {
      caret.hidden = true
      return
    }
    measureInk()
    const box = span.getBoundingClientRect()
    const at = range.getClientRects()[0] ?? null
    const x = at && (at.width || at.height) ? at.left : (range.startOffset > 0 ? box.right : box.left)
    const view = doc.defaultView
    caret.hidden = false
    caret.style.left = `${x - 0.75 + (view?.scrollX ?? 0)}px`
    caret.style.top = `${box.top + px('--ink-top') + (view?.scrollY ?? 0)}px`
    caret.style.height = `${Math.max(4, box.height - px('--ink-top') - px('--ink-bottom'))}px`
    // 一动就先亮着，停下半秒后再开始闪。
    caret.style.animation = 'none'
    void caret.offsetWidth
    caret.style.animation = ''
  }
  doc.addEventListener('selectionchange', placeCaret)
  const text = () => (span.textContent ?? '').replace(/\s+/g, ' ').trim()
  // 鼠标点进来：光标落在点的那个字旁边（Outline、Excalidraw 都这样）；键盘（Enter / 空格）进来：全选（tldraw 的 select-all-text）。
  const start = (at?: { x: number; y: number }) => {
    if (span.isContentEditable || !handlers.current.editable) return
    original = handlers.current.title || text()
    span.textContent = original
    handlers.current.hint(null)
    span.contentEditable = 'plaintext-only'
    span.setAttribute('role', 'textbox')
    span.setAttribute('aria-label', '卷名')
    span.focus({ preventScroll: true })
    const range = doc.createRange()
    // caretPositionFromPoint 是标准写法；Safari 旧版只有 caretRangeFromPoint。
    const position = at && doc.caretPositionFromPoint?.(at.x, at.y)
    const legacy = at && !position ? doc.caretRangeFromPoint?.(at.x, at.y) : null
    const hit = position ? { node: position.offsetNode, offset: position.offset }
      : legacy ? { node: legacy.startContainer, offset: legacy.startOffset } : null
    if (hit && span.contains(hit.node)) {
      range.setStart(hit.node, hit.offset)
      range.collapse(true)
    } else {
      range.selectNodeContents(span)
    }
    const selection = doc.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    placeCaret()
  }
  let liveTimer = 0
  const finish = (keep: boolean) => {
    if (!span.isContentEditable || committing) return
    committing = true
    window.clearTimeout(liveTimer)
    const next = text()
    span.removeAttribute('contenteditable')
    doc.getSelection()?.removeAllRanges()
    if (!keep || !next) {
      span.textContent = original
      handlers.current.live(original)
      if (keep) handlers.current.empty()
    } else {
      span.textContent = next
      if (next !== original) handlers.current.commit(next)
    }
    sync()
    measureInk()
    caret.hidden = true
    if (doc.activeElement === span) span.blur()
    committing = false
  }
  span.addEventListener('mouseenter', () => {
    sync()
    // 悬停时再量一次：这时字体块都到了，卷名也可能刚被顶栏改过。
    measureInk()
    if (handlers.current.editable && !span.isContentEditable) handlers.current.hint('pointer', span)
  })
  span.addEventListener('mouseleave', () => {
    if (doc.activeElement !== span || !span.matches(':focus-visible')) handlers.current.hint(null)
  })
  span.addEventListener('focus', () => {
    measureInk()
    if (handlers.current.editable && !span.isContentEditable && span.matches(':focus-visible')) handlers.current.hint('focus', span)
  })
  span.addEventListener('click', (event) => {
    if (!handlers.current.editable) return
    event.stopPropagation()
    start({ x: event.clientX, y: event.clientY })
  })
  span.addEventListener('keydown', (event) => {
    if (!span.isContentEditable) {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        event.stopPropagation()
        start()
      }
      return
    }
    event.stopPropagation()
    if (event.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      finish(true)
    } else if (event.key === 'Escape') {
      event.preventDefault()
      finish(false)
    }
  })
  span.addEventListener('beforeinput', (event) => {
    if (!span.isContentEditable || !event.inputType.startsWith('insert') || event.isComposing) return
    const adding = event.data ?? event.dataTransfer?.getData('text/plain') ?? ''
    const selected = doc.getSelection()?.toString().length ?? 0
    if ((span.textContent ?? '').length - selected + adding.length > DRAFT_TITLE_MAX_LENGTH) event.preventDefault()
  })
  // 顶栏跟着变，但不每个键都跟：整个工作台重画一次约 50ms，逐键跟会让打字发涩；
  // 中文输入法拼字时（还没上屏）不跟，停手 150ms 再跟一次。新打的字顺手去拉它所在的字体块。
  const scheduleLive = () => {
    window.clearTimeout(liveTimer)
    liveTimer = window.setTimeout(() => {
      if (span.isContentEditable) handlers.current.live(text() || original)
    }, 150)
    void doc.fonts?.load(`700 1em ${family}`, span.textContent ?? '').catch(() => {})
  }
  span.addEventListener('input', (event) => {
    placeCaret()
    if (span.isContentEditable && !(event as InputEvent).isComposing) scheduleLive()
  })
  span.addEventListener('compositionend', () => {
    if (span.isContentEditable) scheduleLive()
  })
  span.addEventListener('paste', (event) => {
    if (!span.isContentEditable) return
    event.preventDefault()
    const plain = (event.clipboardData?.getData('text/plain') ?? '').replace(/\s+/g, ' ')
    const room = DRAFT_TITLE_MAX_LENGTH - (span.textContent ?? '').length + (doc.getSelection()?.toString().length ?? 0)
    // execCommand('insertText')：插字还能撤销（tldraw 同样做法）。
    if (plain && room > 0) doc.execCommand('insertText', false, plain.slice(0, room))
  })
  span.addEventListener('blur', () => {
    handlers.current.hint(null)
    // 切到别的窗口、标签页：焦点还在这里，回来接着改；点到别处才算改完。
    if (!document.hasFocus()) {
      window.addEventListener('focus', () => {
        if (span.isContentEditable && span.isConnected) span.focus({ preventScroll: true })
      }, { once: true })
      return
    }
    finish(true)
  })
  paperTitleEdits.set(doc, {
    take: () => {
      if (!span.isContentEditable) return null
      const selection = doc.getSelection()
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null
      // 选区两头都记（键盘进来是全选，换页后照样全选，再打字是替换不是追加）。
      const offset = (node: Node, at: number) => {
        const before = doc.createRange()
        before.selectNodeContents(span)
        before.setEnd(node, at)
        return before.toString().length
      }
      const length = (span.textContent ?? '').length
      const inside = range && span.contains(range.startContainer) && span.contains(range.endContainer)
      const edit = { text: span.textContent ?? '', original,
        from: inside ? offset(range.startContainer, range.startOffset) : length,
        to: inside ? offset(range.endContainer, range.endOffset) : length }
      // 悄悄收掉这一页上的编辑：不存、不报，让新页接着改。
      committing = true
      window.clearTimeout(liveTimer)
      span.removeAttribute('contenteditable')
      caret.hidden = true
      committing = false
      return edit
    },
    resume: (edit) => {
      if (!handlers.current.editable) return false
      // 新页的 iframe 先拿到焦点，键盘才进得来（旧页卸掉时焦点落到了外面）。
      ;(doc.defaultView?.frameElement as HTMLElement | null)?.focus({ preventScroll: true })
      start()
      original = edit.original
      span.textContent = edit.text
      const node = span.firstChild
      const range = doc.createRange()
      const clamp = (at: number) => Math.min(at, node?.textContent?.length ?? 0)
      if (node) {
        range.setStart(node, clamp(edit.from))
        range.setEnd(node, clamp(edit.to))
      } else {
        range.setStart(span, 0)
      }
      const selection = doc.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      placeCaret()
      // 换页前还没跟到顶栏的那一下补上。
      scheduleLive()
      return true
    },
  })
}

// 工具条上的键：做了也没变化时不禁死（disabled 的键收不到悬停，没法说为什么），而是 aria-disabled、点了不做，
// 悬停或键盘焦点出 Tooltip 写原因（DESIGN §5「按了一定有回应」，Owner 2026-12-06）。Tooltip 一直包着，原因来去不重挂、焦点不丢。
function ToolButton({ reason, onClick, children, ...rest }: { reason?: string | null } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <Tooltip content={reason ?? ''} placement="bottom" disabled={!reason}>
      <button
        type="button"
        {...rest}
        aria-disabled={reason ? true : undefined}
        onClick={reason ? (event) => event.preventDefault() : onClick}
      >
        {children}
      </button>
    </Tooltip>
  )
}

type PaperTitleHint = (kind: 'pointer' | 'focus' | null, target?: HTMLElement) => void

// 卷面标题的「点击改卷名」提示：用全站 Tooltip，贴着一个和标题字一样大的定位块（画在卷面外面这层、不接鼠标）。
// 状态放在这个小构件里，悬停进出不重画整个工作台（重画一次约 50ms）。
function PaperTitleTip({ register, sheetRef }: { register: (hint: PaperTitleHint | null) => void, sheetRef: { current: HTMLElement | null } }) {
  const [tip, setTip] = useState<{ kind: 'pointer' | 'focus' | null, box: CSSProperties | null }>({ kind: null, box: null })
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  useEffect(() => {
    register((kind, target) => {
      const sheet = sheetRef.current
      const frame = target?.ownerDocument.defaultView?.frameElement
      if (!kind || !target || !sheet || !frame) {
        setTip((prev) => (prev.kind ? { ...prev, kind: null } : prev))
        return
      }
      const r = target.getBoundingClientRect()
      const f = frame.getBoundingClientRect()
      const s = sheet.getBoundingClientRect()
      const scale = f.width && (frame as HTMLElement).offsetWidth ? f.width / (frame as HTMLElement).offsetWidth : 1
      setTip({ kind, box: { left: f.left - s.left + r.left * scale, top: f.top - s.top + r.top * scale, width: r.width * scale, height: r.height * scale } })
    })
    return () => register(null)
  }, [register, sheetRef])
  return (
    <Tooltip content="点击改卷名" placement="bottom" request={tip.kind} anchorElement={anchor}>
      <span ref={setAnchor} className="draft-paper-title-tip-anchor" aria-hidden="true" style={tip.box ?? undefined} />
    </Tooltip>
  )
}

// BUB-376 第 3 步「两拍」（Owner 2026-12-06 定稿）。第一拍（点下去那一下）：删的组原地收拢（见下），挪、换的组压到 60%，
// 工具条淡出。第二拍（新卷面到了）：新旧两页同时交叉淡变（--motion-state 120ms），目标组看不见时滚过去
// （220ms，停在离顶约 120px），位置真变了才闪一下雾蓝底（160 进、停 0.9 秒、220 出；删不闪）。
// 删的那一组不再压到 30% 干等（Owner 2026-12-06 12:12「不是一个连贯的动画」）：在旧页上原地收拢——
// 先淡出（0–200ms），80ms 起高度收成 0（到 360ms），下面的内容跟着滑上来，选中框跟着下一组走；
// 新卷面哪怕更早回来，也等收拢走完才换（Owner：「哪怕能快到极致，也不要太快，要有过渡的感觉」），换时交叉淡变 160ms。
// 键盘删照「有用才动」直接收掉。借鉴 formkit/auto-animate（退场和补位同时）、WinJS 列表删除（中间不停顿）、iOS 列表删行（收高）。
const COLLAPSE_FADE_MS = 200
const COLLAPSE_HEIGHT_DELAY_MS = 80
const COLLAPSE_HEIGHT_MS = 280
const COLLAPSE_TOTAL_MS = COLLAPSE_HEIGHT_DELAY_MS + COLLAPSE_HEIGHT_MS
const RING_FOLLOW_GRACE_MS = 1000
const LANDING_SCROLL_MS = 220
const LANDING_SCROLL_TOP_PX = 120
// 第二拍要等到的那一次改动：哪一组、改之前在哪、落地后要不要滚过去 / 闪。键盘做的不带动效（DESIGN §5「有用才动」）。
type LandingPlan = {
  generation: number
  groupId: string
  before: GroupGeometry | null
  animate: boolean
  sawStale: boolean
}
// 卷面上「排好的」那一版题组（按组认，删后撤销回来的项 id 会变）。排版失败时按它退回（「没排成，已恢复」）。
type LayoutShape = { groupId: string; pageBreakBefore: boolean }[]

// The iframe is the paper's native width plus a shadow gutter on each side, scaled
// to fit, and shifted left so the paper itself stays centered in the box.
// 放大到比纸栏还宽时（视图条 100% / +），纸从纸栏左边起排、纸栏横着滚，左边留一条投影沟的位置。
// widen：A3 换回 A4 的那 220ms 里，A4 的框两边各临时放宽这么多（原生 px），从对折纸两半飞回来的页不被框边切掉。
// 页在框里水平居中，两边一样宽地放，页在屏幕上的位置不变。
function previewFrameGeometry(a3: boolean, scale: number, boxWidth: number, widen = 0): CSSProperties {
  const paperWidth = a3 ? A3_FACE_NATIVE_WIDTH_PX : 794
  const frameWidth = paperWidth + PREVIEW_SHADOW_GUTTER_PX * 2 + widen * 2
  const free = boxWidth ? (boxWidth - paperWidth * scale) / 2 : 0
  const marginLeft = (free >= 0 ? free - PREVIEW_SHADOW_GUTTER_PX * scale : 0) - widen * scale
  return {
    width: `${frameWidth}px`,
    marginLeft: `${marginLeft}px`,
    ...(scale !== 1 ? { transform: `scale(${scale})`, transformOrigin: 'top left' } : null),
  }
}

// ——A4 ⇄ A3「原页归位」（一期反馈第二轮，Owner 2026-12-11 选）——
// 换纸型时每一页的内容不变，只是大小和位置变了：先记下旧框里每一页在屏幕上的位置，换上新框、滚好以后，
// 在新框里把看得见的页摆回旧位置，再用「版面变换」档（--motion-travel-large）走到新位置。只动 transform / opacity。
// 只有前后都看得见的页走位；只在落定后看得见的页原地淡入，只在切换前看得见的页原地淡出，谁都不从屏幕外飞进飞出；对折纸的投影、「第 n 张」标记落定后淡入，中缝在走位里从宽灰缝收成对折线；看不见的页不动。
// 减少动态效果：不走位，看得见的页只淡变（--motion-state）。
type ScreenRect = { left: number; top: number; width: number; height: number }
function framePageRects(iframeEl: HTMLIFrameElement): ScreenRect[] {
  const doc = iframeEl.contentDocument
  if (!doc) return []
  const frame = iframeEl.getBoundingClientRect()
  const scale = iframeEl.offsetWidth ? frame.width / iframeEl.offsetWidth : 1
  return Array.from(doc.querySelectorAll<HTMLElement>('.preview-page')).map((page) => {
    const rect = page.getBoundingClientRect()
    return { left: frame.left + rect.left * scale, top: frame.top + rect.top * scale, width: rect.width * scale, height: rect.height * scale }
  })
}
function rectsOverlap(a: ScreenRect, b: ScreenRect): boolean {
  return Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left) > 1 && Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top) > 1
}
// 换上来的框（备用框或换纸型的载入框）先把每页挂上合成层（will-change: transform），在纸下面照常画好，
// 走位全程只平移缩放这张位图。走位由主线程逐帧写 transform，不用 CSS 过渡或动画：Chromium 的合成层一进入
// 「变换动画中」就按动画里的最大比例重画（cc/layers/picture_layer_impl.cc ShouldAdjustRasterScale），
// Owner 12-12 真机上看到的就是走到一半突然换图、落地扩一下。合成层留到下一次交互才撤（撤时按理想比例重画一次）。
function prepaintPages(doc: Document) {
  for (const page of doc.querySelectorAll<HTMLElement>('.preview-page')) page.style.willChange = 'transform'
}
const FORM_FLIP_CHROME = '.a3-face-paper, .a3-foldtag, .a3-face-label, .a3-seam, .a3-half-blank'
// 返回「立刻跳到终态」。动画中再点、滚动、按键都立刻到终态，不排队、不挡操作。
function playFormFlip(iframeEl: HTMLIFrameElement, from: ScreenRect[], leadIndex: number | null, motion: { travel: MotionTiming; state: string; toA3: boolean }, onLand: () => void, onTidy: () => void): (() => void) | null {
  const doc = iframeEl.contentDocument
  const win = doc?.defaultView
  if (!doc?.body || !win) return null
  const frame = iframeEl.getBoundingClientRect()
  const scale = iframeEl.offsetWidth ? frame.width / iframeEl.offsetWidth : 1
  const to = framePageRects(iframeEl)
  const viewHeight = window.innerHeight
  const onScreen = (rect: ScreenRect) => rect.top + rect.height > 0 && rect.top < viewHeight
  // 起点在屏幕上看得见的那一截要落在新框里（框外的部分会被框边切掉）；屏幕外的部分不管。
  const insideFrame = (rect: ScreenRect) => {
    // 起点在屏幕上看得见的那一截，九成以上落在新框里才走位（框外的部分会被框边切掉）。只看比例：滚动校正让旧页顶边
    // 比新框高出几像素是常事（Owner 12-12 诊断：A3→A4→A3 来回时领头页因此被判成「看不见」，整屏空了 226ms）。
    const left = Math.max(rect.left, 0), right = Math.min(rect.left + rect.width, window.innerWidth)
    const top = Math.max(rect.top, 0), bottom = Math.min(rect.top + rect.height, viewHeight)
    const seen = Math.max(0, right - left) * Math.max(0, bottom - top)
    const kept = Math.max(0, Math.min(right, frame.right) - Math.max(left, frame.left)) * Math.max(0, Math.min(bottom, frame.bottom) - Math.max(top, frame.top))
    return seen > 0 && kept >= seen * 0.9
  }
  // 把版面里在 target 的页先摆到 start，再（加上过渡后）摆到 end；end 是它自己的版面位置时写空（落定时没有变换）。
  const transformFor = (rect: ScreenRect, target: ScreenRect) => placeTransform(rect, target, scale)
  type Plan = { page: HTMLElement; target: ScreenRect; start: ScreenRect; end: ScreenRect | null; role: 'move' | 'in' | 'out' }
  const plans: Plan[] = []
  // Owner 12-11 几轮上手后的口径（Fable 12-12）：
  // 切换前后都看得见的页，不透明地各自走到自己的新位置（原页归位，不做淡变）；领头页（视线定点那页）在最上层。
  // 只在落定后看得见的页，在终点原地淡入（后 60%）。
  // 只在切换前看得见的页，不原地淡出（会和放大的页叠成重影），而是跟着领头页整张纸刚性地动（同定点、同缩放、同曲线），
  // 前 40% 淡出，垫在走位页下面。
  const pages = Array.from(doc.querySelectorAll<HTMLElement>('.preview-page'))
  const shownBefore = pages.map((_, index) => from[index] !== undefined && onScreen(from[index]) && insideFrame(from[index]))
  const shownAfter = pages.map((_, index) => to[index] !== undefined && onScreen(to[index]))
  const leadAt = leadIndex !== null && shownBefore[leadIndex] && shownAfter[leadIndex] ? leadIndex
      : pages.findIndex((_, index) => shownBefore[index] && shownAfter[index])
  pages.forEach((page, index) => {
    const target = to[index]
    const origin = from[index]
    if (!target) return
    if (shownBefore[index] && shownAfter[index]) plans.push({ page, target, start: origin, end: null, role: 'move' })
    else if (shownAfter[index]) plans.push({ page, target, start: target, end: null, role: 'in' })
    else if (shownBefore[index]) plans.push({ page, target, start: origin, end: origin, role: 'out' })
  })
  const lead = leadAt >= 0 ? plans.find((plan) => plan.role === 'move' && plan.page === pages[leadAt]) ?? null : null
  // 保险：找不到领头页（切换前后没有一页都看得见）就不逐页淡入（那样整屏会空一下），返回 null，由调用方整框交叉淡变。
  if (!lead) return null
  // 跟谁刚性地走：同一张对折纸的另一半在走位就跟它（始终贴在它旁边，不会叠），否则跟领头页（Owner 12-12 诊断：
  // 滚到三页同屏时新出现的页起点压在另一张走位页上，等它让开才淡入，结果最后一刻在正读那页上方冒出来）。
  // A3 里第 2n、2n+1 页是同一张对折纸（applyA3Imposition 顺序配对）。新出现的页按新版面找，离开的页按旧版面找。
  const companionOf = (plan: Plan, a3Side: boolean) => {
    const index = pages.indexOf(plan.page)
    const partner = a3Side ? plans.find((other) => other.role === 'move' && other.page === pages[index ^ 1]) : undefined
    return partner ?? lead
  }
  for (const plan of plans) {
    if (plan.role === 'move') continue
    const guide = companionOf(plan, plan.role === 'in' ? motion.toA3 : !motion.toA3)
    const k = guide.target.width / guide.start.width
    // 离开的页：相对同伴的位置按旧版面算，跟着它缩放、平移。
    if (plan.role === 'out') plan.end = { left: guide.target.left + (plan.start.left - guide.start.left) * k, top: guide.target.top + (plan.start.top - guide.start.top) * k, width: plan.start.width * k, height: plan.start.height * k }
    // 新出现的页：起步摆在旧版面里同伴对应的地方（A4→A3 的右半页贴在领头页右边、多半在屏幕外），随纸一起滑进来。
    else plan.start = { left: guide.start.left + (plan.target.left - guide.target.left) / k, top: guide.start.top + (plan.target.top - guide.target.top) / k, width: plan.target.width / k, height: plan.target.height / k }
  }
  const moved: HTMLElement[] = []
  const faded: HTMLElement[] = []
  const leaving: HTMLElement[] = []
  for (const plan of plans) {
    const { page } = plan
    page.style.transformOrigin = '0 0'
    page.style.willChange = 'transform'
    if (plan.start !== plan.target) page.style.transform = transformFor(plan.start, plan.target)
    // 领头页在最上层，走位页其次，正在淡的页垫在下面。
    page.style.zIndex = plan === lead ? '3' : plan.role === 'move' ? '2' : '1'
    if (plan.role === 'in') page.style.opacity = '0'
    ;(plan.role === 'move' ? moved : plan.role === 'in' ? faded : leaving).push(page)
  }
  const chrome = Array.from(doc.querySelectorAll<HTMLElement>(FORM_FLIP_CHROME))
  for (const element of chrome) {
    if (element.classList.contains('a3-face-paper')) {
      element.style.backgroundColor = 'transparent'
      element.style.boxShadow = 'none'
    } else element.style.opacity = '0'
  }
  void doc.body.offsetHeight
  const travelMs = motion.travel.duration
  // A3 版面里不属于页的东西（每张纸的白底和投影、对折线、「第 n 张 · 正面」、翻面/换张、空白半版）走位全程不显，
  // 从换框那一帧起就藏着（Owner 12-12 真机录屏：白底跟着半路淡入，看着像纸左边一下扩到终点）。落定后纸底、投影和标记
  // 一起按 --motion-state 淡入（两半版之间的缝不一下变白）。
  const carriedFaces = new Set<HTMLElement>()
  const shadowed: HTMLElement[] = []
  const showChrome = () => {
    for (const element of chrome) {
      if (element.classList.contains('a3-face-paper')) {
        // 中缝一路由半缝画过来的那张纸：落定时只有投影淡入（外投影不画在纸面里，不碰中缝）；纸面的白底还由半缝垫着，
        // 收尾时（下一次滚动/点击）才换成纸自己的白底和对折线，落定后中缝一个像素都不变。
        if (carriedFaces.has(element)) {
          element.style.transition = `box-shadow ${motion.state}`
          element.style.boxShadow = ''
        } else {
          element.style.transition = ['background-color', 'box-shadow'].map((property) => `${property} ${motion.state}`).join(', ')
          element.style.backgroundColor = ''
          element.style.boxShadow = ''
        }
      } else {
        // 对折线：一路由半缝画过来的那张纸，留到收尾再换上（同上）；其余标记淡入。
        if (element.classList.contains('a3-foldtag') && carriedFaces.has(element.closest<HTMLElement>('.a3-face-paper') ?? element)) continue
        element.style.transition = `opacity ${motion.state}`
        element.style.opacity = ''
      }
    }
  }
  // 淡入淡出跟着走位分段：淡出占前 40%，淡入占后 60%；再按走位页的轨迹收紧，任何一帧看得见的两页不叠在一起：
  // 要淡出的页在走位页碰到它之前淡完。
  const ease = easingCurve(motion.travel.easing)
  const STEPS = 100
  const moverAt = (time: number) => plans.filter((plan) => plan.role === 'move').map((plan) => lerpRect(plan.start, plan.target, ease(time)))
  // 淡出：前 40% 淡完，走位页碰到它之前就淡完。淡入：10% 起、70% 到齐，等走位页和还没淡完的淡出页都离开它才开始
  // （逐帧自查：半透明的页不和任何页叠）。都按时间比算。减少动态效果时不走这里（调用方整框交叉淡变）。
  const pathOf = (plan: Plan, time: number) => lerpRect(plan.start, plan.end ?? plan.target, ease(time))
  const outEnd = new Map<Plan, number>()
  for (const plan of plans) {
    if (plan.role !== 'out') continue
    let hit = 0.4
    for (let step = 0; step <= STEPS; step += 1) {
      const time = step / STEPS
      if (time >= hit) break
      if (moverAt(time).some((rect) => rectsOverlap(rect, pathOf(plan, time)))) hit = Math.max(time - 1 / STEPS, 0.05)
    }
    outEnd.set(plan, hit)
  }
  // 新出现的页一律 10% 起、70% 到齐（Fable 12-12：不再等让位，跟着同伴走就不会叠）。
  const fadeFor = (plan: Plan): string => (plan.role === 'in'
    ? `${Math.round(travelMs * 0.6)}ms linear ${Math.round(travelMs * 0.1)}ms`
    : `${Math.round(travelMs * (outEnd.get(plan) ?? 0.4))}ms linear`)
  const fadeOf = new Map(plans.map((plan) => [plan.page, plan.role === 'move' ? '' : fadeFor(plan)] as const))
  // 中缝（Owner 12-12 对清的口径）：A4 上两张散页之间是一道露桌面的宽灰缝，A3 上是纸中间一道细对折线；切换时宽灰缝在
  // 整段走位里连续收窄成对折线，落定那一帧就是终态，落定后中缝不再有任何变化。做法：一张对折纸的两半都在走（各自走位、
  // 或跟着同伴刚性走都行）时，在每一半的内侧挂一条「半缝」（从页的内沿到缝中线），跟这一半用同一个变换逐帧走、同一条
  // 透明度（淡入的那半，它那一侧的白边跟它一起淡入；淡出的那半一起淡出）。半缝里白边从页的内沿向中线长（灰缝收窄到
  // 折线宽），最后 30% 折线范围里白底和对折线淡影一起渐显（收到折线宽的灰带连续变成淡影）。A3→A4 倒着放。
  // 落定时换成这张纸自己的白底和对折线（同一帧，像素不变），半缝撤掉。没有另一半的纸（单页留白那张）照旧落定后淡入。
  // A3 两半之间的缝（.a3-face-paper gap 24）里，对折线淡影宽 16，居中（A3_IMPOSITION_CSS）
  const SEAM_FOLD = 16
  type Seam = { plan: Plan; box: HTMLElement; margin: HTMLElement; boxWidth: number; line: { element: HTMLElement; left: number; width: number }; centerLocal: number; grownAt: (u: number) => number; partner?: Seam; marginBase: number; marginEnd: number; inner: 'right' | 'left' }
  const seams: Seam[] = []
  const toDoc = (rect: ScreenRect) => ({ left: (rect.left - frame.left) / scale, top: (rect.top - frame.top) / scale, width: rect.width / scale, height: rect.height / scale })
  const a3Rect = (plan: Plan) => (motion.toA3 ? plan.target : plan.start)
  for (let index = 0; index + 1 < pages.length; index += 2) {
    const leftPlan = plans.find((plan) => plan.page === pages[index])
    const rightPlan = plans.find((plan) => plan.page === pages[index + 1])
    if (!leftPlan || !rightPlan) continue
    const leftA3 = a3Rect(leftPlan), rightA3 = a3Rect(rightPlan)
    // A3 版面里两半的缝（屏幕像素）和中线。
    const unit = leftA3.width / 794
    const center = (leftA3.left + leftA3.width + rightA3.left) / 2
    const fold = SEAM_FOLD * unit
    // 对折线淡影：A4→A3 时这张纸的 .a3-foldtag 就在当前框里（透明着），量它落定时的确切位置，半缝里照它原样画一条，
    // 落定那一帧换成它本身时像素一样（不另写渐变，避免两条半缝在中线各画一遍叠深）。
    const face = leftPlan.page.closest<HTMLElement>('.a3-face-paper')
    const foldTag = motion.toA3 ? face?.querySelector<HTMLElement>(':scope > .a3-foldtag') ?? null : null
    const foldRect = foldTag?.getBoundingClientRect()
    const foldImage = foldTag ? win.getComputedStyle(foldTag).backgroundImage : 'none'
    // 右半先建、左半后建：左半盖在右半上面，对折线只画在左半里（它一直伸到折线外沿）。
    for (const [plan, inner] of [[rightPlan, 'left'], [leftPlan, 'right']] as const) {
      const pageA3 = a3Rect(plan)
      // 半缝在 A3 版面里的位置：从页的内沿到中线，再越过中线 1 像素（两条半缝在中线叠一点，落定时不留亚像素的缝）；
      // 左半再伸到折线外沿，好把整条对折线画在它里面。
      // 不透明走位的那一半，半缝再往页底下塞 2 像素（页盖着它）：页边的抗锯齿像素底下就是白的，和收尾换上的纸底一样。
      const over = unit
      const tuck = plan.role === 'move' ? 2 * unit : 0
      const seamA3 = inner === 'right'
        ? { left: pageA3.left + pageA3.width - tuck, top: pageA3.top, width: center - (pageA3.left + pageA3.width) + Math.max(over, fold / 2) + tuck, height: pageA3.height }
        : { left: center - over, top: pageA3.top, width: pageA3.left - center + over + tuck, height: pageA3.height }
      // 换到这一页终点（当前框里的版面）的坐标系：A4→A3 就是 A3 版面本身；A3→A4 按这一页起点到终点的比例换算。
      const k = plan.target.width / pageA3.width
      const seamTarget = { left: plan.target.left + (seamA3.left - pageA3.left) * k, top: plan.target.top + (seamA3.top - pageA3.top) * k, width: seamA3.width * k, height: seamA3.height * k }
      const box = toDoc(seamTarget), origin = toDoc(plan.target)
      const local = k / scale // A3 屏幕像素 → 半缝自己的像素
      const element = doc.createElement('div')
      element.className = 'eqb-flip-seam'
      element.setAttribute('aria-hidden', 'true')
      Object.assign(element.style, {
        position: 'absolute', left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px`,
        // 自成一层：落定后纸投影、标记淡入会让底层重画，渐变重画时会差 1–3 级；半缝在自己层里就一个像素都不变。
        pointerEvents: 'none', zIndex: '0', overflow: 'hidden', willChange: 'transform',
        transformOrigin: `${origin.left - box.left}px ${origin.top - box.top}px`,
        opacity: plan.role === 'in' ? '0' : '1',
      })
      if (plan.start !== plan.target) element.style.transform = transformFor(plan.start, plan.target)
      // 白边：贴着页的内沿。
      const margin = doc.createElement('div')
      Object.assign(margin.style, { position: 'absolute', top: '0', bottom: '0', width: `${tuck * local}px`, background: '#fff', [inner === 'right' ? 'left' : 'right']: '0' })
      // 对折线淡影：两半各放一条（A4→A3 照 .a3-foldtag 的落定位置；A3→A4 照中线算），各自只露在自己的白边已经长到的
      // 地方，灰缝里不画。所以灰缝一直是纯桌面色，白边盖过折线范围时淡影就在白底上出现；灰缝合上以后只留左半那一整条。
      const centerLocal = (center - seamA3.left) * local
      const lineLeft = foldRect ? foldRect.left - box.left : (center - fold / 2 - seamA3.left) * local
      const lineWidth = foldRect ? foldRect.width : fold * local
      const lineElement = doc.createElement('div')
      Object.assign(lineElement.style, {
        position: 'absolute', top: '0', bottom: '0', left: `${lineLeft}px`, width: `${lineWidth}px`,
        backgroundImage: foldTag ? foldImage : 'linear-gradient(90deg, transparent, #00000008 45%, #0000000f 50%, #00000008 55%, transparent)',
      })
      element.append(margin, lineElement)
      doc.body.appendChild(element)
      const reach = inner === 'right' ? center - (pageA3.left + pageA3.width) + over : pageA3.left - center + over
      // 白边长到哪：一般随 u 一路长到中线。新出现的那一半（原地淡入，10%→70% 时间）要等它基本不透明（55% 时间，约 0.75）才开始长、在落定时追上，
      // 这样灰缝只从一边收窄，不会因为半透明的白边变实而让「看得见的缝」一下变窄；A3→A4 新出现的半页不长白边（终点是散页）。
      const opaqueAt = plan.role === 'in' ? (motion.toA3 ? ease(0.55) : 1) : 0
      const grownAt = (u: number) => (opaqueAt >= 1 ? 0 : Math.max(0, Math.min(1, (u - opaqueAt) / (1 - opaqueAt))))
      seams.push({ plan, box: element, boxWidth: box.width, margin, line: { element: lineElement, left: lineLeft, width: lineWidth }, centerLocal, grownAt, marginBase: tuck * local, marginEnd: reach * local, inner })
      if (plan.role !== 'move') {
        void element.offsetHeight
        element.style.transition = `opacity ${fadeOf.get(plan.page)}`
        element.style.opacity = plan.role === 'in' ? '1' : '0'
      }
    }
    const [rightSeam, leftSeam] = seams.slice(-2)
    leftSeam.partner = rightSeam
    if (motion.toA3 && face) carriedFaces.add(face)
    // 散页的投影（缝里看得见）跟缝一起变：A3→A4 从无到有、A4→A3 从有到无，同一段走位同一条曲线，落定后不再变。
    for (const plan of [leftPlan, rightPlan]) {
      shadowed.push(plan.page)
    }
  }
  // u = 1 是 A3 的样子（细折线），0 是 A4 的样子（整缝宽的灰缝）。两条白边从页的内沿一路长到中线，灰缝宽 = 24·(1−u)
  // 连续收到 0；对折线淡影只露在白边上，灰缝收窄到比它还窄时它就接着显出来，看得见的缝宽一路单调变窄、最后停在对折线上。
  // 中缝右侧那截按左半的坐标对称地算（两半各自走位时差不到一像素）。u = 1 时只留一整条（和收尾换上的 .a3-foldtag 一样）。
  // A3→A4 倒着放。
  const drawSeams = (progress: number) => {
    const u = motion.toA3 ? progress : 1 - progress
    const clamp = (value: number, max: number) => Math.max(0, Math.min(max, value))
    for (const seam of seams) seam.margin.style.width = `${seam.marginBase + seam.marginEnd * seam.grownAt(u)}px`
    for (const left of seams) {
      const right = left.partner
      if (left.inner !== 'right' || !right) continue
      // 白边的内沿（各自坐标里）：左半从盒子左边往右长，右半从盒子右边往左长。
      const leftEdge = left.marginBase + left.marginEnd * left.grownAt(u)
      const rightEdge = right.boxWidth - (right.marginBase + right.marginEnd * right.grownAt(u))
      const closed = u >= 1 || (leftEdge >= left.centerLocal && rightEdge <= right.centerLocal)
      // 合上了只留一整条（两截在中线对接会在最深处漏出亚像素白线，逐帧闪）。
      left.line.element.style.clipPath = closed ? '' : `inset(0 ${clamp(left.line.left + left.line.width - leftEdge, left.line.width)}px 0 0)`
      right.line.element.style.display = closed ? 'none' : ''
      if (!closed) right.line.element.style.clipPath = `inset(0 0 0 ${clamp(rightEdge - right.line.left, right.line.width)}px)`
    }
  }
  // 散页投影的深浅按同一个进度逐帧写（不用 CSS 过渡：过渡和逐帧走位不在同一拍上，落定后还会多变一两帧）。
  const shadowAt = (amount: number) => (amount >= 1 ? '' : amount <= 0 ? 'none'
    : PREVIEW_PAGE_SHADOW.replace(/#000000([0-9a-f]{2})/gi, (_, alpha: string) => `rgba(0, 0, 0, ${((parseInt(alpha, 16) / 255) * amount).toFixed(4)})`))
  const drawShadows = (progress: number) => {
    const shadow = shadowAt(motion.toA3 ? 1 - progress : progress)
    for (const page of shadowed) page.style.boxShadow = shadow
  }
  drawSeams(0)
  drawShadows(0)
  const travelling = plans.filter((plan) => plan.start !== (plan.end ?? plan.target))
  for (const page of faded) { page.style.transition = `opacity ${fadeOf.get(page)}`; page.style.opacity = '' }
  for (const page of leaving) { page.style.transition = `opacity ${fadeOf.get(page)}`; page.style.opacity = '0' }
  // 主线程逐帧摆（见 prepaintPages：不让合成层进入「动画中」），共享引擎 runFrameTravel 驱动。半缝和它那一页用同一个变换。
  const transformAt = (plan: Plan, progress: number) => {
    const end = plan.end ?? plan.target
    return progress >= 1 && end === plan.target ? '' : plan.start === end && end === plan.target ? '' : transformFor(lerpRect(plan.start, end, progress), plan.target)
  }
  const fadeEnd = (transition: string) => { const [duration = 0, delay = 0] = Array.from(transition.matchAll(/([\d.]+)(ms|s)\b/g), (m) => Number(m[1]) * (m[2] === 's' ? 1000 : 1)); return duration + delay }
  const total = Math.max(travelMs, ...Array.from(fadeOf.values(), fadeEnd))
  const cleanup = () => {
    for (const seam of seams) seam.box.remove()
    const touched = [...moved, ...faded, ...leaving, ...chrome]
    for (const element of touched) {
      element.style.transition = 'none'
      element.style.transform = ''
      element.style.transformOrigin = ''
      element.style.opacity = ''
      element.style.zIndex = ''
      element.style.backgroundColor = ''
      element.style.boxShadow = ''
    }
    // 合成层（换上来的框预画时挂在每一页上）一起撤。
    for (const page of doc.querySelectorAll<HTMLElement>('.preview-page')) page.style.willChange = ''
    void doc.body?.offsetHeight
    for (const element of touched) element.style.transition = ''
  }
  // 落地什么都不发生（Fable 12-12）：走到终点只算「落地」，预览框里的收尾（撤 transform/transition/z-index/opacity、
  // will-change）留到下一次滚动、点击、按键或触摸开始的那一刻；撤的时候可见结果不变：走位页已在原位、
  // 离开的页透明度 0 且原位在屏幕外。动画中途被打断就当场收尾到终态。
  const travel = runFrameTravel({
    timing: motion.travel,
    frame: (progress) => {
      for (const plan of travelling) plan.page.style.transform = transformAt(plan, progress)
      for (const seam of seams) seam.box.style.transform = transformAt(seam.plan, progress)
      drawSeams(progress)
      drawShadows(progress)
    },
    landAfter: total + 32,
    tidyOnNextInteraction: true,
    windows: [win],
    land: () => {
      // 离开的页此刻透明、挂着终点的变换：放回它在新版面里自己的位置（落定后在屏幕外），落定时重新量的几何才对，
      // 透明的页也不再挡在别处接点击。看得见的结果不变。
      for (const page of leaving) {
        page.style.transition = 'none'
        page.style.transform = ''
        page.style.zIndex = ''
      }
      showChrome()
      onLand()
    },
    tidy: () => {
      cleanup()
      onTidy()
    },
  })
  const finish = travel.finish
  return finish
}

// 结构栏宽屏钉住、窄屏变抽屉的分界（方案：1100 以上左栏可钉，640–1100 结构栏和右栏都是盖在纸上的抽屉）。
const STRUCTURE_DOCK_FROM = 1100
// 右栏（卷面设置 / 换篇 / 加题）宽：1440 宽下 A4 纸右边的留白约 323，296 + 右边距 24 正好放下，不盖纸（一期反馈「纸不动」）。
const SIDE_PANEL_WIDTH = 296
const STRUCTURE_PANEL_WIDTH = 248
// 钉住的结构栏右边离版心（正文）至少留这么多。
const STRUCTURE_TEXT_GAP_PX = 8
// 侧栏钉住时顶在视口哪里：操作带也吸在顶上（0），侧栏顶上留 12。
const DESK_STICKY_TOP = 12
const STRUCTURE_PINNED_KEY = 'eqb.draftPaper.structurePinned'
function readStructurePinned(): boolean {
  try { return window.localStorage.getItem(STRUCTURE_PINNED_KEY) === '1' } catch { return false }
}
function writeStructurePinned(pinned: boolean) {
  try { window.localStorage.setItem(STRUCTURE_PINNED_KEY, pinned ? '1' : '0') } catch { /* 存不上就只管这一次 */ }
}

// 视图条的缩放（2026-12-10）：三档（适合页宽 / 整页 / 100%）加 −、+（每次 10%，40%–200%）。
// 「适合页宽」A4 是一页正好放下、A3 是两版并排正好放下，都不超过 100%；「整页」再按视口高收到一整页放下。
// 纸型切换时回到「适合页宽」，和新纸型同一拍换上（scaleFor 按眼前那一页的纸型算，见下）。
type ZoomSetting = 'fit' | 'page' | number
// 换缩放档那一刻量到的（见 requestZoom）。focus：屏幕上的定点和它在卷面上的原生坐标（没乘缩放，相对预览框左上）；
// opacity：走位到一半又换档时，还在淡入的页（A3 是整张对折纸）眼下的透明度，接着从这里淡。
type ZoomCapture = {
  from: Rect
  // 改之前纸栏横着滚着（.is-wide 把纸裁在纸栏里）时纸栏的左右边：缩回不横滚时，走位期间仍按它裁，原来藏在纸栏外的那截纸不一下露出来。
  clipX: { left: number; right: number } | null
  focus: { x: number; y: number; nativeX: number; nativeY: number }
  instant: boolean
  scrollY: number
  scrollLeft: number
  fromZoom: ZoomSetting
  restore: { y: number; left: number } | null
  opacity: Map<number, number>
  // 纸以外那几样（ZOOM_STILL_CHROME）换档前的纵向位置：滚动纠正以后要和它一样。
  chromeTops: number[]
  // 换档前离文档底还有多远（页面底部换档时用：滚到底的还滚到底）。
  fromBottom: number
}
// 淡入的单位：A4 是每一页，A3 是每一张对折纸（连同面签）。
const ZOOM_FADE_UNIT = '.a3-face, .preview-page:not(.a3-face .preview-page)'
// 新露出来的页淡入的时间段（时间比）：和 A4/A3 新出现的页同一段（10% 起、70% 到齐）。
// 换档时滚动纠正定点不许带动的东西（纸以外 0 位移）：操作带、页轨、视图条、两边钉住的栏。
const ZOOM_STILL_CHROME = '.draft-band, .draft-page-rail, .eqb-view-dock, .draft-structure-panel, .draft-side-panel'
const ZOOM_FADE_IN: [number, number] = [0.1, 0.7]
const ZOOM_PRESETS = [
  { value: 'fit', label: '适合页宽' },
  { value: 'page', label: '整页' },
  { value: '1', label: '100%' },
]
const ZOOM_MIN = 0.4
const ZOOM_MAX = 2
const PAPER_NATIVE_HEIGHT_PX = 1123
// 整页档留出的上下：操作带 44、纸上沿的面签和留白、视图条和底边留白。
const PAGE_FIT_CHROME_PX = 44 + 24 + 64

// 结构栏每行的辨认信息：话题（第一条话题标签），没有话题用正文开头几个词（卷面上量出来的，见 measureGroupLeads）。
function groupTopicHint(item: DraftPaperItem): string {
  const topic = item.questionGroup?.topicLabels?.[0]
  return (topic?.subtopic || topic?.label || '').trim()
}

function leadWords(text: string): string {
  const clean = text.replace(/\s+/g, ' ').replace(/\(\s*[\u4e00-\u9fff]+\s*\)/g, '').trim()
  if (!clean) return ''
  const words = clean.match(/[A-Za-z][A-Za-z'’-]*/g)
  if (words && words.length >= 3 && /^[^\u4e00-\u9fff]{0,4}[A-Za-z]/.test(clean)) return `${words.slice(0, 4).join(' ')}…`
  const han = clean.replace(/^第[一二三四五六七八九十]+[部分节]\S*\s*/, '')
  return han.length > 10 ? `${han.slice(0, 10)}…` : han
}

export function DraftPaperWorkbench(props: DraftPaperWorkbenchProps): ReactNode {
  const { draftPaperId, focusGroupId, onBackToWorkbench, onDraftChanged, runDraftWrite, waitForDraftWrites, shellNav, questionGroupById } = props
  const [draftPaper, setDraftPaper] = useState<DraftPaper | null>(null)
  const confirmedDraftRef = useRef<DraftPaper | null>(null)
  const draftWritesRef = useRef<Promise<unknown>>(Promise.resolve())
  const pendingWriteByDraftRef = useRef(new Map<string, Promise<unknown>>())
  const layoutOwnerRef = useRef<'order' | 'edit' | null>(null)
  const pendingOrderRef = useRef<string[] | null>(null)
  const optimisticOrderRef = useRef<DraftPaperItem[] | null>(null)
  const [optimisticOrder, setOptimisticOrder] = useState<DraftPaperItem[] | null>(null)
  const orderFailureRef = useRef<OrderFailure | null>(null)
  const workbenchShellRef = useRef<HTMLDivElement>(null)
  // 按下的不丢（BUB-467）：上一笔移除 / 分页还在路上时按的移除、分页，记成「组 + 动作」排着，上一笔落定后按顺序接着做。
  const queuedEditsRef = useRef<Array<{ kind: 'remove'; groupId: string } | { kind: 'page-break'; groupId: string; value: boolean }>>([])
  // 同一队列给画面用：结构栏先按排着的移除、分页画（结构先变），写服务器的那一步才排队（Fable 第一轮验收 2）。
  const [queuedEdits, setQueuedEdits] = useState<typeof queuedEditsRef.current>([])
  // 排序没存上时底部那条「没排成，已恢复 · 重试」（BUB-467）：不自己消失；这次失败一被别的动作接过去就收掉。
  const [orderFailToast, setOrderFailToast] = useState<{ at: number; text: string; problem: OrderFailure } | null>(null)
  const [saveAction, setSaveAction] = useState<{ label: string; run: () => void } | null>(null)
  const [writeUncertain, setWriteUncertain] = useState(false)
  const writeUncertainRef = useRef(false)
  const verifyOnFailedSwitchRef = useRef<string | null>(null)
  const draftGenerationRef = useRef(0)
  const hasLoadedDraftRef = useRef(false)
  const [draftGeneration, setDraftGeneration] = useState(0)
  // Each successful load owns a generation, including A → B → A. A switch
  // invalidates handlers immediately, before the destination fetch settles.
  const isCurrentDraft = () => draftGeneration === draftGenerationRef.current
  const [recentDrafts, setRecentDrafts] = useState<DraftPaperSummary[]>([])
  const [titleDraft, setTitleDraft] = useState('')
  // 卷名清空后提交：名字不变，顶栏标题旁写一行「卷名不能空」，几秒后自己消失（顶栏、卷面两个改名入口共用）。
  const [titleHint, setTitleHint] = useState('')
  const titleHintTimerRef = useRef<number | null>(null)
  const showEmptyTitleHint = useCallback(() => {
    setTitleHint('卷名不能空')
    if (titleHintTimerRef.current) window.clearTimeout(titleHintTimerRef.current)
    titleHintTimerRef.current = window.setTimeout(() => setTitleHint(''), 2600)
  }, [])
  const [studentLabelDraft, setStudentLabelDraft] = useState('')
  const studentInputEditedRef = useRef(false)
  const [loadStatus, setLoadStatus] = useState<'loading' | 'loaded' | 'error'>('loading')
  const [loadError, setLoadError] = useState<Failure | null>(null)
  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [saveError, setSaveError] = useState('')
  const [exportStatus, setExportStatus] = useState<'idle' | 'exporting' | 'exported' | 'error'>('idle')
  // 每次导出一个编号；换卷子或又发起一次导出，编号就变，旧的那次回来时不再动提示行。
  const exportRequestIdRef = useRef(0)
  // 上一次渲染看到的内容（contentKey）：已经显示着的「已下载：…，共 N 页」和导出出错，卷子一改就清掉。
  const [exportSeenKey, setExportSeenKey] = useState('')
  // 「重试」总是用最新一次渲染的 exportPdf（卷子在出错前改过也一样）。
  const exportPdfRef = useRef<(product: DraftPaperProduct, mode?: FileSaveMode) => Promise<void>>(async () => {})
  // 生成 PDF 超过 10 秒还没好：那一行多说一句（DESIGN.md §5 Waiting「要等好几秒的事」，2026-11-15 第二轮只做这一处）。
  const exportSlow = useSlowWait(exportStatus === 'exporting')
  const [exportError, setExportError] = useState<Failure | null>(null)
  const [exportSuccessMessage, setExportSuccessMessage] = useState('')
  const [spaceDialogOpen, setSpaceDialogOpen] = useState(false)
  const [spaceFolders, setSpaceFolders] = useState<MySpaceFolder[]>([])
  const [spaceFolderId, setSpaceFolderId] = useState('')
  const [spaceFileName, setSpaceFileName] = useState('')
  const [spaceNewFolderName, setSpaceNewFolderName] = useState('')
  const [spaceStatus, setSpaceStatus] = useState<'idle' | 'loading' | 'saving' | 'saved' | 'error'>('idle')
  const [spaceMessage, setSpaceMessage] = useState('')
  // 对话框里读文件夹（等待第七轮 2026-11-15）：「文件夹」下拉的位置画灰块，走门槛；灰块在的时候出错那行也先不挂，等灰块走了一起换上。
  const spaceFoldersPhase = useDelayedBusy(spaceStatus === 'loading')
  const spaceFoldersWaiting = spaceStatus === 'loading' || spaceFoldersPhase === 'waiting'
  // ui-p1-panels #14: the save dialog used to stay open after a successful
  // save, with the success text squeezed into the form body and "保存"
  // still clickable (repeat-save risk, "取消" reading oddly once already
  // saved). It now closes on success and hands off to this toast — same
  // pattern as `draft-undo-toast` below.
  // 底部提示换成共用 Toast（2026-11-15）：停留计时、一次只显示一条、入退场都在构件里，这里只存「要说的话」和
  // 一个每次都不一样的 at（同一句话连着出两次时重新计时）。原来的四个计时 ref 和 presence 删了。
  const [savedToast, setSavedToast] = useState<{ text: string; at: number } | null>(null)
  const [migrationNotice, setMigrationNotice] = useState('')
  // 「保存到个人空间」对话框存的是哪一样：学生卷或答案（draft-paper-v2 spec 第 2 节）。
  const [spaceProduct, setSpaceProduct] = useState<DraftPaperProduct>('student')
  const [removedItem, setRemovedItem] = useState<RemovedDraftItem | null>(null)
  // 连着移出几组（提示还开着）：前面几次也留着，「撤销」一次全部放回（BUB-376，Owner 2026-12-06）。
  const [removedEarlier, setRemovedEarlier] = useState<RemovedDraftItem[]>([])
  const pendingRemovalRef = useRef<PendingRemoval | null>(null)
  const [pendingRemoval, setPendingRemovalState] = useState<PendingRemoval | null>(null)
  const [optimisticRestore, setOptimisticRestoreState] = useState<DraftPaperItem | null>(null)
  const optimisticRestoreRef = useRef<DraftPaperItem | null>(null)
  const setOptimisticRestore = useCallback((next: DraftPaperItem | null | ((current: DraftPaperItem | null) => DraftPaperItem | null)) => {
    const value = typeof next === 'function' ? next(optimisticRestoreRef.current) : next
    optimisticRestoreRef.current = value
    setOptimisticRestoreState(value)
  }, [])
  // 撤销重做（第二轮线程 3，BUB-467）：结构类改动一步一步记，栈深 50，只在本会话内存里，换草稿卷清空。
  // 撤销 / 重做时走和老师亲手点同一条路（乐观更新、排队），只是不再记步（replayingHistoryRef）。
  const historyRef = useRef<DraftHistory | null>(null)
  if (!historyRef.current) historyRef.current = new DraftHistory()
  const history = historyRef.current
  const historyState = useSyncExternalStore(history.subscribe, history.getState)
  const replayingHistoryRef = useRef(false)
  // 撤销 / 重做之后底部一句「已撤销：下移 阅读 B」（共用 Toast，读屏也念）。
  const [historyNote, setHistoryNote] = useState<{ text: string; at: number } | null>(null)
  const [stepToast, setStepToast] = useState<{ text: string; at: number } | null>(null)
  const setPendingRemoval = useCallback((next: PendingRemoval | null) => {
    pendingRemovalRef.current = next
    setPendingRemovalState(next)
  }, [])
  // 构件厂第 4 步（2026-11-13）：「导出」菜单和题组「⋯」菜单换成 shared-ui/Menu，
  // 开关、点外面关、Esc 关并还焦点都由构件自己管，这里不再存它们的开关状态。
  // 左栏目录的行在老师改顺序时走过去（Owner 2026-11-20）：改之前 railFlip.arm()，新顺序画出来以后演 FLIP。
  // 只在老师的动作前面 arm（上移 / 下移、拖、删、撤销删）；首次读、重新读不 arm，不演。
  // 当前格的白底板跟着它那一行一起走。
  // 左栏显示的顺序：排序的乐观顺序，再减去正在删的那一组、加上正在撤销回来的那一组。
  const railItems = useMemo(() => {
    const confirmedItems = draftPaper?.items
    if (!confirmedItems) return confirmedItems
    const base = optimisticOrder ? mergeOrder(confirmedItems, optimisticOrder.map((item) => item.id)) : confirmedItems
    const hidden = pendingRemoval && !pendingRemoval.undoRequested ? pendingRemoval.item.id : null
    const shown = withRestoredItem(hidden ? base.filter(item => item.id !== hidden) : base, optimisticRestore)
    if (!queuedEdits.length || !shown) return shown
    const removed = new Set(queuedEdits.flatMap((edit) => edit.kind === 'remove' ? [edit.groupId] : []))
    const breaks = new Map(queuedEdits.flatMap((edit) => edit.kind === 'page-break' ? [[edit.groupId, edit.value] as const] : []))
    return shown.filter((item) => !removed.has(item.groupId))
      .map((item) => breaks.has(item.groupId) ? { ...item, pageBreakBefore: breaks.get(item.groupId)! } : item)
  }, [optimisticOrder, draftPaper, pendingRemoval, optimisticRestore, queuedEdits])
  const railFlip = useFlipRows<HTMLElement>(railItems, {
    itemSelector: '.draft-paper-rail-item',
    keyAttribute: 'data-flip-key',
    leaderSelector: '[aria-current="location"]',
    followerSelector: '.draft-paper-rail-current',
  })
  const titleSaveTimerRef = useRef<number | null>(null)
  const focusedOnceRef = useRef(false)
  const a4SheetRef = useRef<HTMLDivElement | null>(null)
  const [previewBoxWidth, setPreviewBoxWidth] = useState(0)
  // draft-desk-a: iframe now grows to its full rendered height (read from
  // contentDocument after load) instead of a fixed 1188px single-page guess
  // — the desk's own scroll carries multi-page drafts (plan.md technical
  // constraint). 1200 is a placeholder for the first paint before the first
  // onLoad tick; it snaps to the real value almost immediately since srcDoc
  // content has no network round-trip.
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  // 预览 iframe 的键盘焦点环：Chromium 里 Tab 进 iframe 时，iframe 元素既不算 :focus 也不算 :focus-visible，
  // 也不收 focus 事件，父页面只收到一次 window blur、activeElement 变成这个 iframe（2026-11-20 实测）。
  // 所以自己认「是按键进来的」：父页面刚有过按键、紧接着焦点进了 iframe，就画环；鼠标点进卷面（父页面没有按键）不画。
  // 焦点回到父页面（window focus）就收。
  const [previewKeyFocus, setPreviewKeyFocus] = useState(false)
  useEffect(() => {
    let lastKeydownAt = -Infinity
    const onKeydown = () => { lastKeydownAt = performance.now() }
    const onWindowBlur = () => {
      if (iframeRef.current && document.activeElement === iframeRef.current) setPreviewKeyFocus(performance.now() - lastKeydownAt < 500)
    }
    const onWindowFocus = () => setPreviewKeyFocus(false)
    window.addEventListener('keydown', onKeydown, true)
    window.addEventListener('blur', onWindowBlur)
    window.addEventListener('focus', onWindowFocus)
    return () => {
      window.removeEventListener('keydown', onKeydown, true)
      window.removeEventListener('blur', onWindowBlur)
      window.removeEventListener('focus', onWindowFocus)
    }
  }, [])
  const paperColRef = useRef<HTMLDivElement | null>(null)
  const scrollSettleCancelRef = useRef<(() => void) | null>(null)
  const [nativeContentHeight, setNativeContentHeight] = useState(1200)
  // 卷面上真数出来的页数。还没排出来、正在重排、排没成功时没有数，左栏不写「共 1 页」这种猜的数。
  const [pageCount, setPageCount] = useState<number | null>(null)
  const [previewReady, setPreviewReady] = useState(false)
  // 草稿卷只在 A4 / A3 的打印排版上编辑（Owner 2026-12-06 去掉「卷面」：排版提速到零点几秒后，
  // 所见即所印更要紧；选中框、页轨、原地收拢、前置分页都按分页后的纸做）。
  // Bumped when the paged print changes size under the same frame (a group
  // collapsing in place), so the group tools and the rail measure it again.
  const [measureVersion, setMeasureVersion] = useState(0)
  const surfaceReady = previewReady
  const [activeRailGroupId, setActiveRailGroupId] = useState<string | null>(null)
  // draft-desk-b step3 (MF-3, plan.md "步3"): server-rendered pagination HTML
  // (raw, before buildA4PreviewHtml's thin screen-CSS wrap) + its fetch status.
  // Only show the response belonging to the current draft content.
  const [paginatedHtml, setPaginatedHtml] = useState('')
  const [renderedPaginationKey, setRenderedPaginationKey] = useState('')
  // 走查卡点 2（Owner 2026-11-14 第四节第 2 条）：同一份草稿里只是排版变了
  // （挪、删、加、分页、改标题），重排期间留着旧卷面、盖一层遮罩；换了草稿才不显示
  // 旧卷面。这里记下当前 paginatedHtml 是哪一份草稿的。
  const [renderedSurfaceKey, setRenderedSurfaceKey] = useState('')
  // paginatedHtml 排的是哪一份卷名和题组表（只在排成功时记）。排卷面没成功时旧卷面留着，
  // 拿它和现在的卷名、题组表比，就知道卷面上是不是改之前的样子（previewOutdated）。
  const [paginatedLayoutKey, setPaginatedLayoutKey] = useState('')
  // 「重试」按钮：数字一变，paginationKey 跟着变，分页请求重新发一次。
  const [paginationRetry, setPaginationRetry] = useState(0)
  // 删、加、换篇、分页这几种改动要等服务器回话才知道新的题组表；等的这一下
  // 也算「正在重排」，卷面先盖上遮罩，不让老师点完看不到任何变化。
  const [layoutSavesPending, setLayoutSavesPending] = useState(0)
  const [paginationStatus, setPaginationStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [paginationError, setPaginationError] = useState<Failure | null>(null)
  const previewAbortRef = useRef<AbortController | null>(null)
  // 分页回话里的跨页建议（pageBreakSuggestions）2026-12-10 起前端不再显示：结构栏去掉了「跨页」标签
  // （一组常常一页多，几乎每行都跨页，等于没说；规划线程「手感和界面测评」）。服务器照旧返回。
  const paginationRequestIdRef = useRef(0)
  const paginationDebounceRef = useRef<number | null>(null)
  // draft-desk-b step3 (MF-5, plan.md "步3"): per-group persistent overlay
  // button anchors — replaces the retired hover-only sticker (裁点1 in
  // draft-desk-a) with one always-visible button per question group. Keyed by
  // groupId, computed for every non-groupMissing item after each preview load
  // (see the effect below) — same computeGroupAnchorTop math the old hover
  // sticker used, just evaluated for every group instead of one at a time.
  const [groupAnchors, setGroupAnchors] = useState<Record<string, number>>({})
  // BUB-376 第 2 步「选中一组」：卷面上最多一组被选中，工具条只跟着它出现（原来每组一条常驻工具条）。
  // 选中的那一组从卷上没了（被删、被换）时自然算没选中（见下面 selectedGroupId）。
  const [selectedGroupIdState, setSelectedGroupId] = useState<string | null>(null)
  const [hoverGroupId, setHoverGroupId] = useState<string | null>(null)
  // 每一组的选中框和工具条的位置，和 groupAnchors 一起量。
  const [groupGeometry, setGroupGeometry] = useState<Record<string, GroupGeometry>>({})
  // 换缩放档落定、按新版面重量过以后（选中框位置已经是新的）才放开 data-zoom-hold（requestZoom 挂上）。
  useLayoutEffect(() => {
    if (zoomTravelRef.current || zoomTravelHandleRef.current) return
    paperColRef.current?.removeAttribute('data-zoom-hold')
  }, [groupGeometry])
  // A4 ⇄ A3「原页归位」：换页那一刻记下旧框里每页的屏幕位置和视线定点（视口上三分之一处那一行在哪一页、页内多高），
  // 新框换上的同一帧滚好、演走位。来回切且中间没滚过，回到出发时的滚动位置（formReturnRef）。
  const formFlipRef = useRef<{ toA3: boolean; rects: ScreenRect[]; focal: { page: number; frac: number; y: number } | null; scrollY: number; restoreScrollY: number | null } | null>(null)
  const formReturnRef = useRef<{ a3: boolean; scrollY: number; landed: number } | null>(null)
  const finishFormFlipRef = useRef<(() => void) | null>(null)
  const [formFlipping, setFormFlipping] = useState(false)
  // 换缩放档（BUB-508）：点下那一刻记下纸在屏幕上看得见的位置和定点（视口上三分之一处、纸栏看得见部分的中线下面那一点），
  // 新档排好的同一帧把定点滚回原处，再让整张纸从旧位置刚性缩放走到新位置。来回一次且中间没滚过，回到出发时的滚动位置。
  const zoomTravelRef = useRef<ZoomCapture | null>(null)
  const zoomWidthHoldRef = useRef<HTMLDivElement | null>(null)
  const zoomReturnRef = useRef<{ back: ZoomSetting; scrollY: number; scrollLeft: number; landedY: number; landedLeft: number } | null>(null)
  const zoomTravelHandleRef = useRef<{ travel: FrameTravel } | null>(null)
  const [zoomTravelling, setZoomTravelling] = useState(false)
  // 走位的时长和曲线（「550ms cubic-bezier(...)」）：操作带里的条跟着纸的中线同一段走（A3 对中缝，见 paperCenterShift）。
  const [zoomTravelMotion, setZoomTravelMotion] = useState('')
  useEffect(() => () => zoomTravelHandleRef.current?.travel.finish(), [])
  // 走位当中离开工作台：当场收尾，撤掉计时器、rAF 和挂在 window 上的监听。
  useEffect(() => () => finishFormFlipRef.current?.(), [])
  // 换完纸型后先不备下一张备用框：走位落定后、页面一空闲就备（垫在纸下面不碍眼），别在走位当中插一个整卷框进来。
  const [spareRest, setSpareRest] = useState(false)
  useEffect(() => {
    if (!spareRest || formFlipping) return
    const ready = () => setSpareRest(false)
    if (typeof window.requestIdleCallback !== 'function') { ready(); return }
    const idle = window.requestIdleCallback(ready, { timeout: 1000 })
    return () => window.cancelIdleCallback(idle)
  }, [spareRest, formFlipping])
  const [formFlipWiden, setFormFlipWiden] = useState(0)
  // 纸型乐观更新：点下就按新纸型拼版，保存在后台排队；没存上换回去并用底部提示说。
  const [pendingPrintForm, setPendingPrintFormState] = useState<DraftPrintForm | null>(null)
  const pendingPrintFormRef = useRef<DraftPrintForm | null>(null)
  const setPendingPrintForm = (next: DraftPrintForm | null) => { pendingPrintFormRef.current = next; setPendingPrintFormState(next) }
  const [formFailToast, setFormFailToast] = useState<{ text: string; at: number } | null>(null)
  // 第 3 步「两拍」：第二拍要落到哪一组（见 planLanding）；落地后闪一下的那一组；第一拍压到 60% 的组（挪、换）。
  // 第 4 步：页轨的一面一面（和选中框一起量），目录浮层开没开、是不是键盘（/）开的。
  const [railFaces, setRailFaces] = useState<RailFace[]>([])
  // 卷面中线离纸栏中线差多少（px）：选中工具条对着纸的中线放，A3 对中缝、A4 对页面中线（Owner 2026-12-06）。
  const [paperCenterShift, setPaperCenterShift] = useState(0)
  const [groupLeads, setGroupLeads] = useState<Record<string, string>>({})
  // 结构栏（2026-12-10，替换「目录」浮层）：宽屏钉在左边（记在本机），窄屏是盖在纸上的抽屉（不记）。
  // 一期反馈（Owner 2026-12-11 选「分两类，纸不动」）：结构栏是常驻栏，只在纸左边的留白放得下它（可以压到页边白边，不压字）时
  // 才能钉住；放不下（窄窗口、A3 铺满）就是抽屉，钉住的偏好记着，等放得下再恢复。纸的位置和缩放从来不因为它变。
  const wideEnough = useSidePanelDocked(STRUCTURE_DOCK_FROM)
  const [structureFits, setStructureFits] = useState(false)
  const structureDocked = wideEnough && structureFits
  const [structurePinned, setStructurePinned] = useState(() => readStructurePinned())
  const [structureDrawer, setStructureDrawer] = useState(false)
  const [structureInstant, setStructureInstant] = useState(false)
  const structureOpen = structureDocked ? structurePinned : structureDrawer
  const structureButtonRef = useRef<HTMLButtonElement | null>(null)
  const structureFilterRef = useRef<HTMLInputElement | null>(null)
  const [filterFocusTick, setFilterFocusTick] = useState(0)
  // 窗口跨过 1100（钉住 ⇄ 抽屉）时清掉，免得之后用鼠标开抽屉也被拉进筛选框。
  useEffect(() => { setFilterFocusTick(0) }, [structureDocked])
  // 右侧栏（2026-12-10）：卷面设置和换篇轮流用同一栏；换篇开着由 swapSeedItemId 说了算。
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [makingDraft, setMakingDraft] = useState(false)
  // 右栏「加题」（BUB-467）：和卷面设置、换篇轮流用右栏。
  const [addPanelOpen, setAddPanelOpen] = useState(false)
  // 视图条（2026-12-10）：缩放档位（适合页宽 / 整页 / 100%，或 −、+ 调到的比例）和正在看的页。
  const [zoom, setZoom] = useState<ZoomSetting>('fit')
  const [viewPage, setViewPage] = useState(1)
  // 手机（宽 ≤ 640，草稿卷手机端 2026-12-10）：底部三个标签 结构 / 卷面 / 设置，一次只看一样（DraftPaperMobile.tsx）。
  // 卷面在别的标签下仍排着版（只是藏起来），页码、选中框照常量，切回来不用等。每个标签各记各的滚动位置。
  const phone = !useWide(DRAFT_PHONE_MAX_WIDTH + 1)
  const [phoneTab, setPhoneTab] = useDraftPhoneTab()
  const phoneScrollRef = useRef<Record<DraftPhoneTab, number>>({ structure: 0, paper: 0, settings: 0 })
  const phoneTabRef = useRef(phoneTab)
  const [phoneSwapSnap, setPhoneSwapSnap] = useState<'half' | 'full'>('full')
  // 手机卷面上单击刚选中、还没确认不是双击（300ms）：选中框先出，操作面板先不升。
  const [phoneSheetHeld, setPhoneSheetHeld] = useState(false)
  // 换了标签（等确认的定时器随卷面缩放一起停了）或选中没了：不再压着面板。
  useEffect(() => { setPhoneSheetHeld(false) }, [phoneTab, phone])
  function switchPhoneTab(next: DraftPhoneTab) {
    if (next === phoneTabRef.current) return
    phoneScrollRef.current[phoneTabRef.current] = window.scrollY
    phoneTabRef.current = next
    setPhoneTab(next)
  }
  useLayoutEffect(() => {
    if (!phone) return
    window.scrollTo({ top: phoneScrollRef.current[phoneTab], behavior: 'instant' })
  }, [phone, phoneTab])
  const deskCenterRef = useRef<HTMLDivElement | null>(null)
  const [viewportHeight, setViewportHeight] = useState(() => (typeof window === 'undefined' ? 900 : window.innerHeight))
  const landingRef = useRef<LandingPlan | null>(null)
  const [landingTick, setLandingTick] = useState(0)
  // 删后「下一组钉在原处」：删之前它在纸栏里的位置；新卷面换上那一下把窗口滚回去，旧页反着挪同样多，看着不跳。
  const removalAnchorRef = useRef<{ groupId: string; top: number } | null>(null)
  // 原地收拢：哪一页（文档）上收了哪几组；收拢走到哪一刻（换新页要等到它）；下一次删是不是键盘做的（不动）；
  // 收过以后换页那一下的交叉淡变放软到 160ms。
  const collapsedRef = useRef<{ doc: Document | null; ids: Set<string> }>({ doc: null, ids: new Set() })
  const collapseUntilRef = useRef(0)
  // 选中框位置最近一次量的时间（performance.now()），收拢收尾时判断量到的是不是收完以后的位置。
  const geometryMeasuredAtRef = useRef(0)
  // 非 0 时：收拢动画在走或刚走完，每次重画后都照现在的位置重摆选中框，到这个时间以后量过一次为止。
  const ringFollowUntilRef = useRef(0)
  const instantRemovalRef = useRef(false)
  const softLeaveRef = useRef(false)
  // 排版没成功时退回去：上一次排好的题组表，和「没排成，已恢复 · 重试」提示。
  const renderedShapeRef = useRef<{ surface: string; shape: LayoutShape } | null>(null)
  const rollbackSeenRef = useRef<string | null>(null)
  // goal：退回的目标（排好的那一版）；reverted：已经退回去了（这时才给「重试」）。
  const [rollbackToast, setRollbackToast] = useState<{ at: number; attempted: LayoutShape; goal: string; reverted: boolean } | null>(null)
  const rollbackSawSaveRef = useRef(false)

  // similar-workbench-swap (E7, plan.md "抽屉"): `swapSeedItemId` is null in
  // 目录态, a DraftPaperItem.id in 抽屉态 — never a groupId, since 替换 needs
  // the ITEM (position + pageBreakBefore), not just which group seeded the
  // search. `swapRequest` mirrors similar-passages-entry's own
  // SimilarPassagesRequestState (fetchSimilarPassages is the exact same
  // client call E6 already makes) and is always set together with opening a
  // seed (never null while swapSeedItemId is non-null).
  const [swapSeedItemId, setSwapSeedItemId] = useState<string | null>(null)
  const [swapRequest, setSwapRequest] = useState<SimilarPassagesRequestState | null>(null)
  const [swapAddToast, setSwapAddToast] = useState<{ text: string; at: number } | null>(null)
  // 替换 undo snapshot (plan.md 施工要点 4/5, DP-2 script ⑥): any OTHER item
  // mutation clears this first — see clearReplaceUndo below.
  const [replaceUndoSnapshot, setReplaceUndoSnapshot] = useState<{
    addedItemId: string
    originalGroupId: string
    fingerprint: string
  } | null>(null)
  const swapCandidateRequestRef = useRef(0)

  // Bug 4263fb71: both switch surfaces leave the workbench mounted, so a
  // snapshot captured on the previous draft stays live on the new one and
  // undoDelete/undoSwapReplace fire restore/update
  // against the wrong draftPaper.id. Clear every transient undo/swap
  // snapshot (and its dismiss timer) whenever the on-screen draft changes.
  // Stable (only refs + setState setters) so the [] deps are exact.
  const resetTransientStateForDraftSwitch = useCallback(() => {
    draftGenerationRef.current += 1
    // 换草稿卷：撤销栈清空（栈里的步只对原来那份卷有意义）。
    historyRef.current?.clear()
    queuedEditsRef.current = []
    setQueuedEdits([])
    studentInputEditedRef.current = false
    if (titleSaveTimerRef.current) window.clearTimeout(titleSaveTimerRef.current)
    setSaveStatus('idle')
    setSaveError('')
    setSaveAction(null)
    // 换纸型还没存回来就换卷：那次写入会被跳过、不会清掉待定纸型，这里清；正在走位的直接到终态。
    pendingPrintFormRef.current = null
    setPendingPrintFormState(null)
    finishFormFlipRef.current?.()
    formFlipRef.current = null
    formReturnRef.current = null
    zoomTravelHandleRef.current?.travel.finish()
    zoomTravelRef.current = null
    zoomReturnRef.current = null
    confirmedDraftRef.current = null
    pendingOrderRef.current = null
    optimisticOrderRef.current = null
    setOptimisticOrder(null)
    layoutOwnerRef.current = null
    setLayoutSavesPending(0)
    orderFailureRef.current = null
    setOrderFailToast(null)
    writeUncertainRef.current = false
    setWriteUncertain(false)
    swapCandidateRequestRef.current += 1
    setRemovedItem(null)
    setRemovedEarlier([])
    pendingRemovalRef.current = null
    setPendingRemovalState(null)
    setOptimisticRestore(null)
    setReplaceUndoSnapshot(null)
    setSwapSeedItemId(null)
    setSwapRequest(null)
    // 上一份卷子的「已下载：…，共 N 页」不能留在换过来的卷子上；它还在导出的那次回来时也丢掉。
    exportRequestIdRef.current += 1
    setExportStatus('idle')
    setExportError(null)
    setExportSuccessMessage('')
    setSpaceDialogOpen(false)
    setSpaceStatus('idle')
    setSpaceMessage('')
    paginationRequestIdRef.current += 1
    previewAbortRef.current?.abort()
  }, [setOptimisticRestore])

  const loadRecentDrafts = useCallback(() => {
    fetchDraftPapers().then(setRecentDrafts).catch(() => setRecentDrafts([]))
  }, [])

  const loadDraft = useCallback(async () => {
    setLoadStatus('loading')
    setLoadError(null)
    setMigrationNotice('')
    // popstate switch path (parent-prop change re-runs loadDraft): the
    // [loadDraft] effect cleanup clears the undo TIMERS but not the undo
    // STATE — clear it before the await so a stale snapshot can't fire
    // against the new draft even when the fetch fails.
    resetTransientStateForDraftSwitch()
    const generation = draftGenerationRef.current
    try {
      if (!hasLoadedDraftRef.current) {
        await waitForDraftWrites?.()
        if (generation !== draftGenerationRef.current) return
      }
      let next: DraftPaper
      if (draftPaperId) {
        await pendingWriteByDraftRef.current.get(draftPaperId)
        if (generation !== draftGenerationRef.current) return
        next = await fetchDraftPaper(draftPaperId)
      } else {
        try {
          next = await fetchCurrentDraftPaper(false)
        } catch {
          if (generation !== draftGenerationRef.current) return
          const groupIds = getLegacyBasketGroupIds()
          if (groupIds.length > 0) {
            const migration = await migrateAssemblyBasketToDraftPaper(groupIds)
            clearLegacyBasket()
            next = migration.draftPaper
            if (migration.skippedCount > 0) {
              setMigrationNotice(`已迁移 ${migration.migratedCount} 个题组到草稿卷；${migration.skippedCount} 个题组因不可打印被跳过。`)
            }
          } else {
            next = await fetchCurrentDraftPaper(true)
          }
        }
      }
      if (generation !== draftGenerationRef.current) return
      hasLoadedDraftRef.current = true
      verifyOnFailedSwitchRef.current = null
      setDraftGeneration(generation)
      confirmedDraftRef.current = next
      setDraftPaper(next)
      setTitleDraft(next.title)
      setStudentLabelDraft(next.studentLabel || '')
      setLoadStatus('loaded')
      loadRecentDrafts()
    } catch (error) {
      if (generation !== draftGenerationRef.current) return
      setLoadStatus('error')
      setLoadError(failure('打开草稿卷', error, '卷里的题组没动'))
    }
  }, [draftPaperId, loadRecentDrafts, resetTransientStateForDraftSwitch, waitForDraftWrites])

  useLayoutEffect(() => {
    void loadDraft()
    return () => {
      draftGenerationRef.current += 1
      if (titleSaveTimerRef.current) window.clearTimeout(titleSaveTimerRef.current)
    }
  }, [loadDraft])

  useEffect(() => {
    focusedOnceRef.current = false
  }, [draftPaperId, focusGroupId])

  // draft-desk-a: previously scrolled the retired outline panel's own row
  // into view (`[data-draft-group-id]` lived only there). The rail keeps
  // that same attribute (so existing deep-link selectors still resolve),
  // but the scroll target is now the actual paper block via
  // scrollToGroupInPaper — a more useful "focus" now that the paper itself
  // is directly reachable, and it needs the preview iframe to have finished
  // loading + tagging its groups first (previewReady), not just draftPaper.
  useEffect(() => {
    if (!draftPaper || !focusGroupId || !surfaceReady || focusedOnceRef.current) return
    const timer = window.setTimeout(() => {
      scrollToGroupInPaper(focusGroupId)
      focusedOnceRef.current = true
    }, 180)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftPaper, focusGroupId, surfaceReady])

  // draft-desk-a: only non-groupMissing items ever reach a `.question-group`
  // section in the printed/paginated output (server/draft-paper/
  // draftPaperStore.mjs's buildDraftPaperBlocks skips groupMissing entirely)
  // — the same filtered, ordered list server/draft-paper/
  // paginationDomContract.mjs positionally tags `data-group-id` with.
  const nonMissingItems = useMemo(() => draftPaper?.items.filter((item) => !item.groupMissing) ?? [], [draftPaper])
  const selectedItem = selectedGroupIdState ? nonMissingItems.find((item) => item.groupId === selectedGroupIdState) ?? null : null
  const selectedGroupId = selectedItem?.groupId ?? null
  useEffect(() => { if (!selectedGroupId) setPhoneSheetHeld(false) }, [selectedGroupId])

  // similar-workbench-swap (E7): the seed item behind the currently-open
  // drawer, if any — re-derived from draftPaper on every render rather than
  // cached, so a 替换 that lands mid-flight (updating draftPaper) never
  // leaves this pointing at a stale item.
  const swapSeedItem = useMemo(
    () => (swapSeedItemId ? draftPaper?.items.find((entry) => entry.id === swapSeedItemId) ?? null : null),
    [draftPaper, swapSeedItemId],
  )
  // similar-workbench-swap (E7, plan.md "候选已在本草稿卷：动作禁用"): every
  // groupId already occupying a slot in this draft paper, seed included —
  // findSimilarPassages already excludes the seed's own group from its pool
  // server-side, so this is really about a DIFFERENT candidate that's
  // already elsewhere in the same volume.
  const draftGroupIds = useMemo(() => new Set((draftPaper?.items ?? []).map((entry) => entry.groupId)), [draftPaper])
  const allQuestionGroups = useMemo(() => [...questionGroupById.values()], [questionGroupById])

  // draft-desk-b step3 (MF-3): the exact fields draftPaperPaginationSignature
  // (server/draft-paper/draftPaperStore.mjs) treats as layout — item identity/
  // order/page-break-before. Memoized to a stable string so the pagination-fetch
  // effect below only re-triggers when this actually changes content-wise, not
  // merely because `draftPaper` got a new object identity from an unrelated
  // field (e.g. studentLabel, itemCount) — mirrors the server's own signature
  // field set so client fetch-triggering and server cache-invalidation agree on
  // "what counts as a layout edit".
  const itemsLayoutKey = useMemo(
    () => JSON.stringify((draftPaper?.items ?? []).map((item) => [item.id, item.groupId, item.orderIndex, item.pageBreakBefore])),
    [draftPaper?.items],
  )
  const surfaceKey = JSON.stringify([draftGeneration, draftPaper?.id])
  const previewLayoutKey = JSON.stringify([draftPaper?.title, itemsLayoutKey])

  // printForm is not part of the key: A4 and A3 show the same render (A3 is
  // imposed client-side) and the response carries both forms' suggestions.
  const paginationKey = JSON.stringify([draftGeneration, draftPaper?.id, draftPaper?.title, itemsLayoutKey, paginationRetry])
  // 一次挪动只发一次分页请求（fix-waiting/README.md「为什么要等一两分钟」第 3 条）：题组表的保存
  // （persistItems、withLayoutSave 包着的那几处）还没回来时不发分页请求，等服务器回了题组表再按它发一次。
  const layoutSaveInFlight = layoutSavesPending > 0
  // 卷面和导出的学生卷是同一次排版（服务器按内容缓存）：同一份内容只发一次请求，导出前等它排完。
  const contentKey = JSON.stringify([draftGeneration, draftPaper?.id, draftPaper?.title, itemsLayoutKey, draftPaper?.printForm])
  // 内容一变，已经显示着的导出结果和出错就清掉（渲染时按上一次看到的内容调整 state，React 文档里「props 变了就
  // 调整 state」的写法），改回原样也不再出现。正在导出的不清：同一份卷子导出时改了卷子，导出回来照常说
  // 存下的文件或出错（文件是按发起时的卷子生成的，出错也不能吞掉）。
  if (exportSeenKey !== contentKey) {
    setExportSeenKey(contentKey)
    if (exportStatus === 'exported' || exportStatus === 'error') {
      setExportStatus('idle')
      setExportError(null)
      setExportSuccessMessage('')
    }
  }
  // Debounce layout edits, invalidating in-flight results before the delay.
  useEffect(() => {
    if (paginationDebounceRef.current) window.clearTimeout(paginationDebounceRef.current)
    const requestId = (paginationRequestIdRef.current += 1)
    const generation = draftGenerationRef.current
    if (draftGeneration !== generation) return
    // Named inner function (not a bare top-level setState call) so this reset
    // reads as the same "callback reacting to an external condition" shape
    // eslint-plugin-react-hooks's set-state-in-effect rule already accepts
    // elsewhere in this file (see the scrollspy effect's updateActive below).
    function resetPagination() {
      paginationRequestIdRef.current += 1
      setPaginatedHtml('')
      setPaginationStatus('idle')
      setPaginationError(null)
      }
    if (!draftPaper || draftPaper.items.length === 0) {
      resetPagination()
      return
    }
    if (layoutSaveInFlight) return
    // 保存回来、题组表和已经排好的那份一样（比如保存失败退回原样）：不用再排一次。
    if (renderedPaginationKey === paginationKey && paginationStatus === 'ready') return
    // The debounce only batches edits. Opening a draft (nothing shown yet
    // for it) and recovering from a failed render (重试) start at once.
    const delay = renderedSurfaceKey !== surfaceKey || paginationStatus === 'error' ? 0 : PAGINATION_DEBOUNCE_MS
    paginationDebounceRef.current = window.setTimeout(() => {
      if (generation !== draftGenerationRef.current) return
      setPaginationStatus('loading')
      previewAbortRef.current?.abort()
      const controller = new AbortController()
      previewAbortRef.current = controller
      let timedOut = false
      const timeout = window.setTimeout(() => {
        timedOut = true
        controller.abort()
      }, PAGINATION_TIMEOUT_MS)
      fetchDraftPaperPagination(draftPaper.id, controller.signal)
        .then((result) => {
          if (paginationRequestIdRef.current !== requestId || generation !== draftGenerationRef.current) return
          setPaginatedHtml(result.paginatedHtml)
          setPaginatedLayoutKey(previewLayoutKey)
          setRenderedPaginationKey(paginationKey)
          setRenderedSurfaceKey(surfaceKey)
          setPaginationStatus('ready')
          setPaginationError(null)
          renderedShapeRef.current = { surface: surfaceKey, shape: layoutShape(draftPaper.items) }
        })
        .catch((caught) => {
          const error = timedOut ? new Error(`排版超过 ${PAGINATION_TIMEOUT_MS / 1000} 秒没回来`) : caught
          if (!timedOut && (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError'))) return
          if (paginationRequestIdRef.current !== requestId || generation !== draftGenerationRef.current) return
          // 不清 paginatedHtml：同一份草稿的旧卷面留着，上面写一行没成功
          // （见下面 previewHtml 和卷面状态行）。
          setRenderedPaginationKey(paginationKey)
          setPaginationStatus('error')
          setPaginationError(withRetry(failure('排卷面', error), () => setPaginationRetry((count) => count + 1)))
        })
        .finally(() => {
          window.clearTimeout(timeout)
          if (previewAbortRef.current === controller) previewAbortRef.current = null
        })
    }, delay)
    return () => {
      if (paginationDebounceRef.current) window.clearTimeout(paginationDebounceRef.current)
      paginationRequestIdRef.current += 1
      previewAbortRef.current?.abort()
    }
    // print-form: a print-form toggle changes neither paginatedHtml (printForm
    // is excluded from the render signature, see draftPaperStore.mjs) nor the
    // suggestions (both forms arrive in one response), so it sends nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paginationKey, layoutSaveInFlight])

  // a3-imposition (plan.md Must Do 1, 裁点4): the a4 branch is the exact
  // same call this useMemo made before this cut — applyA3Imposition only
  // ever runs when printForm==='a3', so a4 output is byte-identical to
  // pre-cut (zero-diff hard断言, verify-a3-imposition.mjs asserts this).
  //
  // 走查卡点 2：以前这里要求 renderedPaginationKey === paginationKey 才出卷面，
  // 任何排版改动一发生两者就不等，卷面立刻变成空白，要等新分页回来（本地一两
  // 分钟）。现在只要求是同一份草稿（surfaceKey），排版没跟上时照样
  // 显示旧卷面，由 previewStale 盖遮罩。
  // 眼前按哪种纸型拼：点下纸型就换（乐观），不等保存回来。
  const shownPrintForm = pendingPrintForm ?? draftPaper?.printForm
  const previewBase = useMemo(
    () => (renderedSurfaceKey !== surfaceKey || !paginatedHtml ? '' : buildA4PreviewHtml(paginatedHtml)),
    [paginatedHtml, renderedSurfaceKey, surfaceKey],
  )
  // 同一份分页只拼一次 A3（备用框和换上以后的眼前框用同一份字符串）。
  const a3ImposedRef = useRef({ base: '', html: '' })
  const imposeA3 = (base: string) => {
    if (a3ImposedRef.current.base !== base) a3ImposedRef.current = { base, html: applyA3Imposition(base) }
    return a3ImposedRef.current.html
  }
  const previewHtml = useMemo(
    () => (!previewBase ? '' : shownPrintForm === 'a3' ? imposeA3(previewBase) : previewBase),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [previewBase, shownPrintForm],
  )
  // 新分页先在一个看不见的 iframe 里载好、字体到齐，再换到前面；旧页一直留到那一刻，
  // 不再整页重载闪出空页框和线条（Owner 2026-12-05「删掉题组之后会一闪一些线条」）。
  // Adjusted during render when previewHtml changes (React's "adjusting state
  // when a prop changes" pattern). The first page of a draft shows directly.
  const [previewFrames, setPreviewFrames] = useState<{
    html: string
    seq: number
    shown: PreviewFrame | null
    loading: PreviewFrame | null
    // 第 3 步第二拍：刚被换下来的旧页，盖在新页上面淡走（120ms），淡完卸掉。
    leaving: PreviewFrame | null
    leavingShift: number
    leavingSoft?: boolean
    // 备用框：卷面设置开着时，另一种纸型先在看不见的框里载好；点纸型就直接换上它，不等载入（「原页归位」点下即动）。
    spare?: PreviewFrame | null
  }>({ html: '', seq: 0, shown: null, loading: null, leaving: null, leavingShift: 0 })
  const spareRef = useRef<HTMLIFrameElement | null>(null)
  // 备用框载好、字体到齐以后记下它的 id；点纸型时只换上载好的备用框，没载好就照常走载入框。
  const spareReadyRef = useRef<number | null>(null)
  // 走位演着、纸型还没存好、正在载新分页时不备：载一个整卷框很重，别和动画抢主线程。
  const spareHtml = settingsOpen && !phone && previewBase && !formFlipping && !spareRest && pendingPrintForm === null
    && previewFrames.shown?.html === previewHtml && !previewFrames.loading
    ? (shownPrintForm === 'a3' ? previewBase : imposeA3(previewBase))
    : ''
  if (previewFrames.html !== previewHtml || (previewFrames.spare?.html ?? '') !== spareHtml) {
    let seq = previewFrames.seq
    let nextFrames = previewFrames
    if (previewFrames.html !== previewHtml) {
      seq += 1
      const next: PreviewFrame = { id: seq, html: previewHtml, a3: shownPrintForm === 'a3' }
      const spare = previewFrames.spare
      nextFrames = !previewHtml
        ? { html: '', seq, shown: null, loading: null, leaving: null, leavingShift: 0, spare: null }
        : !previewFrames.shown
          ? { html: previewHtml, seq, shown: next, loading: null, leaving: null, leavingShift: 0, spare: null }
          : spare && spare.html === previewHtml && spareReadyRef.current === spare.id
            // 换纸型时旧框先留着垫在上面：走位开得起来，换框后的布局效果在绘制前就把它卸掉；减少动态效果或找不到领头页时
            // 留它淡走（整框交叉淡变），新页底下一下就在，中间没有空的一刻。
            ? { ...previewFrames, html: previewHtml, seq, shown: spare, loading: null, leaving: previewFrames.shown, leavingShift: 0, leavingSoft: false, spare: null }
            : previewFrames.shown.html === previewHtml
              ? { ...previewFrames, html: previewHtml, seq, loading: null }
              : { ...previewFrames, html: previewHtml, seq, loading: next }
    }
    if ((nextFrames.spare?.html ?? '') !== spareHtml) {
      seq += 1
      nextFrames = { ...nextFrames, seq, spare: spareHtml ? { id: seq, html: spareHtml, a3: shownPrintForm !== 'a3' } : null }
    }
    setPreviewFrames(nextFrames)
  }
  const spareFrame = previewFrames.spare ?? null
  const previewFramesRef = useRef(previewFrames)
  previewFramesRef.current = previewFrames
  const shownFrame = previewFrames.shown
  const loadingFrame = previewFrames.loading
  const leavingFrame = previewFrames.leaving
  // 纸框（is-a3、缩放）跟着眼前这一页走，不跟着刚选的纸型走：A4↔A3 切换时旧页
  // 留在前面直到新页换上，框不能先变（审查 Must Fix：旧 A3 面溢出 A4 框）。
  // Each iframe scales by its own paper type; the frame chrome follows the
  // page that is actually shown.
  const shownA3 = shownFrame ? shownFrame.a3 : shownPrintForm === 'a3'
  const fitScaleFor = (a3: boolean) => previewBoxWidth
    ? Math.min(1, previewBoxWidth / (a3 ? A3_FACE_NATIVE_WIDTH_PX : 794))
    : 1
  // 视图条的档位落在这里（2026-12-10）。纸框跟着眼前这一页的纸型走（见上），所以 A4↔A3 切换时缩放和新纸型同一拍换上。
  const scaleFor = (a3: boolean) => {
    const fit = fitScaleFor(a3)
    if (zoom === 'fit') return fit
    if (zoom === 'page') return Math.min(fit, Math.max(ZOOM_MIN, (viewportHeight - PAGE_FIT_CHROME_PX) / PAPER_NATIVE_HEIGHT_PX))
    return zoom
  }
  const previewScale = scaleFor(shownA3)
  // 钉住的两栏浮在纸两侧的留白里；留白放不下、盖到纸边时换成抽屉那档投影（纸本身不动）。
  const [panelCover, setPanelCover] = useState({ left: false, right: false })
  useLayoutEffect(() => {
    function check() {
      const sheet = paperColRef.current?.querySelector('.draft-a4-sheet')?.getBoundingClientRect()
      const left = document.querySelector('.draft-preview-desk > .draft-structure-panel[data-mode="dock"]')?.getBoundingClientRect()
      const right = document.querySelector('.draft-preview-desk > .draft-side-panel[data-mode="dock"]')?.getBoundingClientRect()
      const next = {
        left: Boolean(sheet && left && left.right > sheet.left + 0.5),
        right: Boolean(sheet && right && right.left < sheet.right - 0.5),
      }
      setPanelCover((prev) => (prev.left === next.left && prev.right === next.right ? prev : next))
    }
    check()
    // 栏是开了以后下一帧才挂上（SidePanel 的出现动效），再量一次。
    let frame = window.requestAnimationFrame(() => { frame = window.requestAnimationFrame(check) })
    window.addEventListener('resize', check)
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('resize', check)
    }
  }, [structureDocked, structureOpen, settingsOpen, addPanelOpen, swapSeedItemId, swapRequest, previewScale, shownA3])
  // 放大到比纸栏宽：纸栏横着滚（.draft-paper-col.is-wide），纸从左边起排。
  const paperOverflows = previewBoxWidth > 0 && (shownA3 ? A3_FACE_NATIVE_WIDTH_PX : 794) * previewScale > previewBoxWidth + 1
  // 操作带里那条工具挪到纸的中线上。换缩放档那一次提交里档已经换了、框宽还没同步重排（zoomTravelRef 还挂着），
  // paperOverflows 按旧框宽算是错的：沿用上一次的偏移，不然那一帧没有过渡地跳过去、再带着过渡走回来（Fable 12-13）。
  const bandShiftRef = useRef(0)
  const bandShift = zoomTravelRef.current ? bandShiftRef.current : (paperCenterShift && !paperOverflows ? paperCenterShift : 0)
  bandShiftRef.current = bandShift

  // 视图条的 −、+：从现在的比例起，每次 10%，落在 40%–200%。
  function stepZoom(dir: -1 | 1, instant = false) {
    const next = Math.round((previewScale + dir * 0.1) * 10) / 10
    requestZoom(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next)), { instant })
  }

  // 换缩放档（BUB-508）：视图条、+ −、手机双击都走这里。点下那一刻量好纸在屏幕上看得见的位置和定点；
  // 走位还没走完又换档：从眼前看得见的位置接着走（不先跳到上一次的终点）。instant：键盘，直接到位（滚动照样同一帧补好）。
  function requestZoom(next: ZoomSetting, options: { instant?: boolean; focus?: { clientX: number; clientY: number } } = {}) {
    if (next === zoom) return
    // 换纸型的走位还在演：先到终态再量。
    finishFormFlipRef.current?.()
    const iframeEl = iframeRef.current
    const col = paperColRef.current
    let capture: ZoomCapture | null = null
    if (iframeEl?.offsetWidth && col) {
      const box = iframeEl.getBoundingClientRect()
      const unit = box.width / iframeEl.offsetWidth
      const colBox = col.getBoundingClientRect()
      const x = options.focus?.clientX ?? (Math.max(colBox.left, 0) + Math.min(colBox.right, window.innerWidth)) / 2
      const y = options.focus?.clientY ?? Math.max(DESK_STICKY_TOP + 44 + 24, Math.round(window.innerHeight / 3))
      const back = zoomReturnRef.current
      const restore = back && back.back === next && Math.abs(window.scrollY - back.landedY) <= 1 && Math.abs(col.scrollLeft - back.landedLeft) <= 1
        ? { y: back.scrollY, left: back.scrollLeft } : null
      const opacity = new Map<number, number>()
      iframeEl.contentDocument?.querySelectorAll<HTMLElement>(ZOOM_FADE_UNIT).forEach((element, index) => {
        if (element.style.opacity !== '') opacity.set(index, Number(element.style.opacity))
      })
      capture = {
        from: { left: box.left, top: box.top, width: box.width, height: box.height },
        clipX: col.classList.contains('is-wide') ? { left: colBox.left, right: colBox.right } : null,
        focus: { x, y, nativeX: (x - box.left) / unit, nativeY: (y - box.top) / unit },
        instant: Boolean(options.instant) || formFlipping,
        scrollY: window.scrollY,
        scrollLeft: col.scrollLeft,
        fromZoom: zoom,
        restore,
        opacity,
        chromeTops: Array.from(document.querySelectorAll<HTMLElement>(ZOOM_STILL_CHROME), (element) => element.getBoundingClientRect().top),
        fromBottom: document.documentElement.scrollHeight - window.innerHeight - window.scrollY,
      }
    }
    // 正在走的停在眼前这一帧（上面已经量好），接下来从这里走向新终点。
    zoomTravelHandleRef.current?.travel.cancel()
    if (col) col.style.clipPath = ''
    if (zoomWidthHoldRef.current) zoomWidthHoldRef.current.style.width = ''
    if (a4SheetRef.current) a4SheetRef.current.style.overflowY = ''
    zoomTravelRef.current = capture
    // 选中框按旧比例量的位置一直挂到落定重量：走位期间（含这次排版、滚动纠正）收成 0 高（CSS），不把文档撑高。
    col?.setAttribute('data-zoom-hold', '')
    setZoom(next)
  }
  // 手机卷面：双指缩放、双击放大（useMobilePaperZoom.ts），落在「适合页宽」到 200% 之间。
  const getShownFrame = useCallback(() => iframeRef.current, [])
  const mobilePaperTap = useMobilePaperZoom({
    enabled: phone && phoneTab === 'paper',
    colRef: paperColRef,
    getFrame: getShownFrame,
    frameKey: `${shownFrame?.id ?? ''}-${previewReady}`,
    scale: previewScale,
    fitScale: fitScaleFor(shownA3),
    minScale: ZOOM_MIN,
    maxScale: ZOOM_MAX,
    // 双击（带着点的位置）按换档走位；双指捏是跟手，不演（松手时 useMobilePaperZoom 自己把捏的中点放回手指下）。
    onZoom: (next, focus) => {
      if (focus) { requestZoom(next ?? 'fit', { focus }); return }
      zoomTravelHandleRef.current?.travel.finish()
      setZoom(next ?? 'fit')
    },
  })

  // 结构栏开关：宽屏是钉住（记在本机），窄屏是抽屉（不记）。instant：键盘（/）开的，不带动效。
  function setStructureOpen(open: boolean, instant = false, returnFocus = true) {
    setStructureInstant(instant)
    if (structureDocked) {
      setStructurePinned(open)
      writeStructurePinned(open)
    } else {
      setStructureDrawer(open)
    }
    if (!open) {
      setFilterFocusTick(0)
      if (returnFocus) window.requestAnimationFrame(() => structureButtonRef.current?.focus({ preventScroll: true }))
      else (document.activeElement as HTMLElement | null)?.blur?.()
    }
  }
  function toggleStructure() {
    setStructureOpen(!structureOpen)
  }
  // 卷面落后于左栏：分页还没按当前的题组表排出来，或者删、加的保存还没回来。
  // A new page still loading behind the shown one counts too.
  // 空卷没有卷面可排，不算落后（第一轮验收 c：空白卷一直挂着「正在重排」）。
  const previewStale = (draftPaper?.items.length ?? 0) > 0
    && (renderedPaginationKey !== paginationKey || layoutSavesPending > 0 || loadingFrame !== null)
  const previewFailed = !previewStale && paginationStatus === 'error'
  // 即时反馈（Owner 2026-12-06「操作立刻在旧页面上有反应」）：重排一般零点几秒就回来，
  // 先不出那一行字，只挡着点；等过 SLOW_WAIT_MS 还没回来才写「正在重排」（不压暗）。
  // 删掉的题组在旧页上原地收拢（见 collapseRemovedGroups）。
  const [slowWait, setSlowWait] = useState(false)
  useEffect(() => {
    function markSlow() { setSlowWait(true) }
    function clearSlow() { setSlowWait(false) }
    if (!previewStale) {
      clearSlow()
      return
    }
    const timer = window.setTimeout(markSlow, SLOW_WAIT_MS)
    return () => window.clearTimeout(timer)
  }, [previewStale])
  const slowShown = useToastPresence(previewStale && slowWait ? 'slow' : null, 120).rendered !== null
  // 手感（BUB-467）：重排期间操作带不锁、不置灰，按下的每一下都收（排队合并），不再写「正在排版，好了再点」。
  // 原地收拢（见 COLLAPSE_* 上面的说明）。只改预览 iframe 里那几块的行内样式，不进打印稿和 PDF。
  // 撤销删时那一组放回来：去掉行内样式，直接恢复（新卷面随后就到）。
  function collapseRemovedGroups(doc: Document, removed: ReadonlySet<string>) {
    const record = collapsedRef.current
    if (record.doc !== doc) collapsedRef.current = { doc, ids: new Set() }
    const done = collapsedRef.current.ids
    const blocksOf = (id: string) => Array.from(doc.querySelectorAll<HTMLElement>(`[data-group-id="${CSS.escape(id)}"]`))
    for (const id of [...done]) {
      if (removed.has(id)) continue
      done.delete(id)
      for (const el of blocksOf(id)) el.removeAttribute('data-collapsing')
      for (const el of blocksOf(id)) for (const prop of ['height', 'opacity', 'overflow', 'box-sizing', 'margin-top', 'margin-bottom', 'padding-top', 'padding-bottom', 'transition']) el.style.removeProperty(prop)
    }
    const fresh = [...removed].filter((id) => !done.has(id))
    if (fresh.length === 0) return
    const instant = instantRemovalRef.current || Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
    instantRemovalRef.current = false
    const blocks = fresh.flatMap((id) => { done.add(id); return blocksOf(id) })
    // 高度由脚本逐帧收（不用 CSS 过渡）：同一帧里收完一点、马上量下一组、挪选中框，框和字一起走，不慢一拍。
    // 透明度照旧用 CSS 过渡。每一块从现在的高度、外边距、内边距收到 0。
    const sides = ['marginTop', 'marginBottom', 'paddingTop', 'paddingBottom'] as const
    const from = blocks.map((el) => {
      const style = doc.defaultView?.getComputedStyle(el)
      return { el, height: el.getBoundingClientRect().height, sides: sides.map((side) => Number.parseFloat(style?.[side] ?? '0') || 0) }
    })
    const apply = (progress: number) => {
      for (const block of from) {
        block.el.style.height = `${block.height * (1 - progress)}px`
        sides.forEach((side, index) => { block.el.style[side] = `${block.sides[index] * (1 - progress)}px` })
      }
    }
    for (const block of from) {
      block.el.setAttribute('data-collapsing', '')
      block.el.style.boxSizing = 'border-box'
      block.el.style.overflow = 'hidden'
      block.el.style.transition = instant ? 'none' : `opacity ${COLLAPSE_FADE_MS}ms ease-out`
      block.el.style.opacity = '0'
    }
    softLeaveRef.current = !instant
    if (instant) {
      apply(1)
      collapseUntilRef.current = 0
      setMeasureVersion((version) => version + 1)
      return
    }
    apply(0)
    const start = performance.now()
    collapseUntilRef.current = start + COLLAPSE_TOTAL_MS
    ringFollowUntilRef.current = collapseUntilRef.current
    // 和 Material「标准」缓动同一条曲线 cubic-bezier(0.4, 0, 0.2, 1)，这里用三次方近似的缓进缓出。
    const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
    const step = (time: number) => {
      if (collapsedRef.current.doc !== doc) return
      const t = Math.min(1, Math.max(0, (time - start - COLLAPSE_HEIGHT_DELAY_MS) / COLLAPSE_HEIGHT_MS))
      apply(ease(t))
      followRings()
      if (t < 1) window.requestAnimationFrame(step)
      else setMeasureVersion((version) => version + 1)
    }
    window.requestAnimationFrame(step)
  }
  // 收拢途中直接挪选中框（不等 React 重画）：量每一组现在的位置，照 selectionRingBox 摆。收完由正常的重量接手。
  function followRings() {
    const col = paperColRef.current
    if (!col) return
    const measured = new Map<string, PaperBox[]>()
    const obstaclesOf = new Map<string, PaperBox[]>()
    for (const item of nonMissingItems) {
      const geometry = measureGroupGeometry(item.groupId)
      if (geometry) measured.set(item.groupId, geometry.blocks)
      if (geometry?.obstacles) obstaclesOf.set(item.groupId, geometry.obstacles)
    }
    const all = [...measured.entries()]
    const seen = new Map<string, number>()
    for (const ring of col.querySelectorAll<HTMLElement>('.draft-selection-ring[data-ring-group-id]')) {
      const id = ring.dataset.ringGroupId ?? ''
      const index = seen.get(id) ?? 0
      seen.set(id, index + 1)
      const block = measured.get(id)?.[index]
      if (!block) continue
      const others = [...all.flatMap(([other, boxes]) => (other === id ? [] : boxes)), ...(obstaclesOf.get(id) ?? [])]
      const box = selectionRingBox(block, others)
      ring.style.top = `${box.top}px`
      ring.style.height = `${box.height}px`
    }
  }
  // 收拢途中和刚收完时，React 重画会用早先量的位置把选中框写回去（删一组会改 nonMissingItems，触发重量；
  // 那次量的时候收拢还没走完），慢机器上框会退回一帧。画到屏上之前再照现在的位置摆一次，
  // 直到收完以后重新量过的位置已经画上去。
  useLayoutEffect(() => {
    if (ringFollowUntilRef.current === 0) return
    followRings()
    // 收拢被打断（新页先换上来）时也许等不到收完后的那次量：最多再跟 1 秒。
    if (geometryMeasuredAtRef.current >= ringFollowUntilRef.current || performance.now() > ringFollowUntilRef.current + RING_FOLLOW_GRACE_MS) ringFollowUntilRef.current = 0
  })
  // 删掉（含正在删、还能撤销的）题组：旧页上那一组立刻变淡，新分页换上来时它已经不在了。
  // 撤销删时左栏把它放回来，这里随之恢复。样式只写进预览 iframe 自己的文档，不进打印稿和 PDF。
  useEffect(() => {
    if (!previewReady) return
    const doc = iframeRef.current?.contentDocument
    if (!doc?.head) return
    const kept = new Set((railItems ?? []).map(item => item.groupId))
    const removed = new Set<string>()
    for (const section of doc.querySelectorAll<HTMLElement>('section.question-group[data-group-id]')) {
      const id = section.dataset.groupId
      if (id && !kept.has(id)) removed.add(id)
    }
    collapseRemovedGroups(doc, removed)
    let style = doc.getElementById('draft-optimistic-dim')
    if (!style) {
      style = doc.createElement('style')
      style.id = 'draft-optimistic-dim'
      doc.head.append(style)
    }
    // 挪、换的那一组不再压暗（BUB-467「题组不变淡」）：卷面留着旧版，新版到了整页淡换。
    style.textContent = ''
  }, [railItems, previewReady, shownFrame?.id])
  useEffect(() => {
    if (previewStale) return
    // 没换新页就跟上了（没删成、卷面排失败）：钉位不再用。
    removalAnchorRef.current = null
  }, [previewStale])
  // 改动已经存上、重排卷面却没成功（2026-12-02，Owner 报「删了还在」）：留着的旧卷面是改之前的样子，
  // 删掉的题组还印在上面。这时卷面压暗、写明「已保存，卷面没刷新」，顶栏也不只写「已保存」。
  const previewOutdated = previewFailed && Boolean(previewHtml) && paginatedLayoutKey !== previewLayoutKey
  // 「正在重排」遮罩：出来照旧一下就在；走的时候淡出（动效角色「离开」，--motion-dismiss = 120ms），淡完再 hidden。
  // 淡出那 120ms 里留着上一刻的样子（遮罩底色和那一行字），不先变空再淡。
  const waitKind: 'waiting' | 'failed' | null = previewStale ? 'waiting' : previewFailed ? 'failed' : null
  const waitPresence = useToastPresence(waitKind, 120)
  const waitShown = waitKind ?? waitPresence.rendered
  const waitLeaving = waitKind === null && waitShown !== null
  // 等待第四轮（2026-11-15）：打开草稿卷、第一次排出卷面之前，纸的位置画灰块。两段（读草稿卷、分页）接成一段等，
  // 走同一个门槛：读完草稿卷换上真目录时，纸上的灰块不断、不重新数 300ms。
  const sheetPending = loadStatus === 'loading'
    || (loadStatus === 'loaded' && draftPaper !== null && draftPaper.items.length > 0 && !previewHtml
      && !(renderedPaginationKey === paginationKey && paginationStatus === 'error' && paginationError))
  const sheetPhase = useDelayedBusy(sheetPending, { pendingSince: pageNavigationStartedAt(), minVisibleFromMount: true })

  function enqueueDraftWrite(id: string, run: () => Promise<void>) {
    const previous = draftWritesRef.current
    const write = async () => {
      if (isCurrentDraft()) await run()
    }
    const next = runDraftWrite ? runDraftWrite(write) : previous.then(write)
    // Keep the queue usable after a failure, while returning the original
    // promise to the caller for its own error handling.
    const settled = next.catch(() => {})
    draftWritesRef.current = settled
    pendingWriteByDraftRef.current.set(id, settled)
    void settled.then(() => {
      if (pendingWriteByDraftRef.current.get(id) === settled) pendingWriteByDraftRef.current.delete(id)
    })
    return next.catch((error: unknown) => {
      if (!(error instanceof DOMException && error.name === 'AbortError')) throw error
    })
  }

  async function withLayoutSave(run: () => Promise<void>, owner: 'order' | 'edit' = 'edit') {
    if (!draftPaper || !isCurrentDraft() || writeUncertainRef.current) return
    if (layoutOwnerRef.current === 'edit' || (owner === 'order' && layoutOwnerRef.current)) return
    layoutOwnerRef.current = owner
    setLayoutSavesPending((count) => count + 1)
    try {
      await enqueueDraftWrite(draftPaper.id, async () => {
        if (!writeUncertainRef.current) await run()
      })
    } finally {
      if (isCurrentDraft()) {
        if (layoutOwnerRef.current === owner) layoutOwnerRef.current = null
        setLayoutSavesPending((count) => count - 1)
        // 改动在路上时排进来的顺序：它落库了，接着发（BUB-467「按下的不丢」）。
        if (!layoutOwnerRef.current && pendingOrderRef.current) void withLayoutSave(drainOrder, 'order')
      }
    }
  }

  function acceptDraft(next: DraftPaper, notify = true) {
    if (notify) onDraftChanged?.(next)
    if (!isCurrentDraft()) return false
    const previous = confirmedDraftRef.current
    confirmedDraftRef.current = next
    setDraftPaper(next)
    setTitleDraft(value => value === previous?.title ? next.title : value)
    setStudentLabelDraft(value => value === (previous?.studentLabel || '') ? next.studentLabel || '' : value)
    return true
  }

  function updateOptimisticOrder(items: DraftPaperItem[] | null) {
    optimisticOrderRef.current = items
    setOptimisticOrder(items)
  }

  function setUnknownWrite(uncertain: boolean) {
    writeUncertainRef.current = uncertain
    setWriteUncertain(uncertain)
  }

  // The iframe re-navigates (srcDoc changes → full document reload) whenever
  // previewHtml changes; scrollspy/persistent-button/page-badge reads must
  // wait for the *new* document's onLoad tick rather than trusting stale data
  // tagged by the previous one. Adjusted during render (React's documented
  // "adjusting state when a prop changes" pattern) rather than in an effect,
  // to avoid the extra render-then-effect-then-render round trip.
  // With the buffered frames the shown document changes when a loaded frame
  // is swapped in (or the first frame mounts), not when previewHtml changes.
  const previousShownFrameRef = useRef(shownFrame?.id)
  if (previousShownFrameRef.current !== shownFrame?.id) {
    previousShownFrameRef.current = shownFrame?.id
    if (previewReady) setPreviewReady(false)
  }
  const loaderRef = useRef<HTMLIFrameElement | null>(null)
  function handleSpareLoad(frameId: number) {
    const doc = spareRef.current?.contentDocument
    if (!doc) return
    void doc.body?.offsetHeight
    prepaintPages(doc)
    // 字体到齐后再等两帧（让它照常画过一遍，换上时不用冷画）才算可换。
    const ready = () => window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      if (spareRef.current?.contentDocument === doc) spareReadyRef.current = frameId
    }))
    const fontsReady = doc.fonts?.ready
    if (fontsReady) fontsReady.then(ready, ready)
    else ready()
  }
  const swappedFrameRef = useRef<number | null>(null)
  const carryFocusGroupRef = useRef<string | null>(null)
  const carryTitleEditRef = useRef<PaperTitleEdit | null>(null)
  function handleLoaderLoad(frameId: number) {
    const doc = loaderRef.current?.contentDocument
    if (!doc) return
    const swap = () => {
      if (loaderRef.current?.contentDocument !== doc) return
      // Size the box for the new page before it shows, so it is never cut at the old height.
      const height = doc.documentElement?.scrollHeight || doc.body?.scrollHeight
      if (height) setNativeContentHeight(height)
      // 焦点在眼前这一页的某一组上（键盘用户）：记下来，新页换上以后放到新页的同一组上，不跟着旧页一起没了。
      const shownEl = iframeRef.current
      const focused = shownEl && document.activeElement === shownEl
        ? shownEl.contentDocument?.activeElement?.closest<HTMLElement>('[data-group-id]')?.dataset.groupId ?? null
        : null
      carryFocusGroupRef.current = focused
      // 删后钉位按换页这一刻下一组在屏幕上的位置算（旧页上刚收拢过，它已经往上走了）。
      const anchor = removalAnchorRef.current
      const anchorNow = anchor ? measureGroupGeometry(anchor.groupId) : null
      if (anchor && anchorNow) removalAnchorRef.current = { groupId: anchor.groupId, top: anchorNow.blocks[0].top }
      swappedFrameRef.current = frameId
      // 卷面卷名正改着：把编辑搬到新页上接着改。
      carryTitleEditRef.current = shownEl?.contentDocument ? paperTitleEdits.get(shownEl.contentDocument)?.take() ?? null : null
      const soft = softLeaveRef.current
      softLeaveRef.current = false
      // 换纸型：记下旧框里每页的位置，新框换上的同一帧滚好、演「原页归位」（下面换页后的布局效果里）。
      const frames = previewFramesRef.current
      if (frames.loading?.id === frameId && frames.shown && frames.shown.a3 !== frames.loading.a3) {
        armFormFlip(frames.loading.a3)
      }
      setPreviewFrames((current) => current.loading?.id === frameId
        // 换纸型（A4↔A3）不交叉淡变：纸框跟着新页一下变了，旧页在新框里对不上，直接换。
        // 换纸型时旧框也先留着（见上面备用框那条），走位开得起来就在绘制前卸掉。
        ? { ...current, shown: current.loading, loading: null, leaving: current.shown ?? null, leavingShift: 0, leavingSoft: current.shown?.a3 === current.loading.a3 ? soft : false }
        : current)
    }
    // Force a layout first so the page's text has asked for its fonts; on a cold
    // cache fonts.ready would otherwise resolve before any font started loading.
    void doc.body?.offsetHeight
    // 换纸型的载入框（垫在纸下面、看得见地画着）：和备用框一样先挂层预画，字体到齐后再等两帧才换。
    const frames = previewFramesRef.current
    const formChange = frames.loading?.id === frameId && !!frames.shown && frames.shown.a3 !== frames.loading.a3
    if (formChange) prepaintPages(doc)
    // 旧页上的收拢还没走完：等它走完再换，不抢拍。
    const swapNow = () => {
      const wait = collapseUntilRef.current - performance.now()
      if (wait > 0) window.setTimeout(swap, wait)
      else swap()
    }
    const swapAfterCollapse = !formChange ? swapNow : () => window.requestAnimationFrame(() => window.requestAnimationFrame(() => {
      if (loaderRef.current?.contentDocument === doc) swapNow()
    }))
    const fontsReady = doc.fonts?.ready
    if (fontsReady) fontsReady.then(swapAfterCollapse, swapAfterCollapse)
    else swapAfterCollapse()
  }
  function dropLeavingFrame(frameId: number) {
    setPreviewFrames((current) => (current.leaving?.id === frameId ? { ...current, leaving: null, leavingShift: 0, leavingSoft: false } : current))
  }
  // 淡走的动画没跑完（标签页在后台、动画被关掉）也按时卸掉旧页。
  useEffect(() => {
    if (!leavingFrame) return
    const id = leavingFrame.id
    const timer = window.setTimeout(() => dropLeavingFrame(id), 400)
    return () => window.clearTimeout(timer)
  }, [leavingFrame])
  // A swapped-in frame has already loaded, so its onLoad will not fire again: measure it now.
  useLayoutEffect(() => {
    if (shownFrame && swappedFrameRef.current === shownFrame.id) {
      swappedFrameRef.current = null
      handleIframeLoad()
      const titleEdit = carryTitleEditRef.current
      carryTitleEditRef.current = null
      const shownDoc = iframeRef.current?.contentDocument
      // 续不上（写入状态不明、新页没有卷名）：顶栏退回原名，不留着一个没存的名字。
      if (titleEdit && !(shownDoc && paperTitleEdits.get(shownDoc)?.resume(titleEdit))) paperTitleRef.current.live(titleEdit.original)
      const carry = carryFocusGroupRef.current
      carryFocusGroupRef.current = null
      if (carry) focusGroupBlockQuietly(carry)
      // Focus inside the old page fell to <body> when it was removed; drop its ring.
      if (document.activeElement !== iframeRef.current) setPreviewKeyFocus(false)
      // 删后选中的下一组钉在原处（第 3 步）：它在新页上往上挪了多少，窗口就跟着滚多少；
      // 还在淡走的旧页反着挪同样多，换页那一下两页上的字都不跳。
      const anchor = removalAnchorRef.current
      removalAnchorRef.current = null
      const now = anchor ? measureGroupGeometry(anchor.groupId) : null
      if (anchor && now) {
        const before = window.scrollY
        window.scrollBy({ top: now.blocks[0].top - anchor.top, behavior: 'instant' })
        const shift = window.scrollY - before
        if (shift !== 0) setPreviewFrames((current) => (current.leaving ? { ...current, leavingShift: shift } : current))
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownFrame?.id])

  // Where a group starts on screen in the paged print.
  function groupClientTop(groupId: string): number | null {
    const iframeEl = iframeRef.current
    const offsetTop = getGroupIframeOffsetTop(groupId)
    if (!iframeEl || offsetTop == null) return null
    return iframeEl.getBoundingClientRect().top + offsetTop * previewScale
  }

  function getGroupIframeOffsetTop(groupId: string): number | null {
    const doc = iframeRef.current?.contentDocument
    if (!doc) return null
    const el = doc.querySelector(`[data-group-id="${CSS.escape(groupId)}"]`)
    if (!el) return null
    return (el as HTMLElement).getBoundingClientRect().top
  }

  // Anchor position for a group's persistent overlay button (draft-desk-b
  // step3, MF-5 — retired the draft-desk-a hover-only sticker), expressed
  // relative to `.draft-paper-col` (its `position: relative` offset parent —
  // see DraftPaperWorkbench.css). iframeRect.top and colRect.top shift by the
  // same amount as the desk scrolls, so their difference is scroll-invariant
  // (see the CSS comment on `.draft-group-actions`) — this is why the anchor
  // effect below only needs to recompute on preview-load/scale changes, never
  // on scroll.
  //
  // SW-3 (multi-page anchor correctness): `getGroupIframeOffsetTop` resolves
  // via `doc.querySelector('[data-group-id="..."]')` — the FIRST matching
  // element in document order. For a group paged.js split across pages
  // (server/draft-paper/paginationDomContract.mjs tags every split fragment,
  // including the fragment inside paged.js's own hidden `<template>` master
  // copy, with the SAME data-group-id — see that module's header comment),
  // `<template>` content is an inert DocumentFragment that `querySelector`
  // never descends into, so the first match found here is always the first
  // RENDERED fragment — i.e. the page the group actually starts on. A button
  // for a group that starts on page 3 anchors to page 3, not page 1.
  function computeGroupAnchorTop(groupId: string): number | null {
    const top = groupClientTop(groupId)
    const colEl = paperColRef.current
    return top == null || !colEl ? null : top - colEl.getBoundingClientRect().top
  }

  // 一组在卷面上的每一块和它第一块所在那一页，相对 .draft-paper-col（和 computeGroupAnchorTop 一样不随滚动变）。
  // iframe：跨页的组每页一块（paged.js 给每一块都写了同一个 data-group-id），页是 .preview-page（A3 是那半面）。
  function measureGroupGeometry(groupId: string): GroupGeometry | null {
    const colEl = paperColRef.current
    if (!colEl) return null
    const col = colEl.getBoundingClientRect()
    const iframeEl = iframeRef.current
    const doc = iframeEl?.contentDocument
    if (!iframeEl || !doc) return null
    const frame = iframeEl.getBoundingClientRect()
    const toCol = (rect: DOMRect): PaperBox => ({
      top: frame.top - col.top + rect.top * previewScale,
      left: frame.left - col.left + colEl.scrollLeft + rect.left * previewScale,
      width: rect.width * previewScale,
      height: rect.height * previewScale,
    })
    const elements = Array.from(doc.querySelectorAll<HTMLElement>(`[data-group-id="${CSS.escape(groupId)}"]`))
    const blocks = elements.map((element) => toCol(visibleGroupRect(element))).filter((box) => box.width > 0 && box.height > 0)
    if (blocks.length === 0) return null
    const page = toCol((elements[0].closest('.preview-page') ?? elements[0]).getBoundingClientRect())
    const areas = new Set(elements.map((element) => element.closest('.pagedjs_area')).filter((area): area is Element => area !== null))
    const obstacles = [...areas].flatMap((area) => pageObstacles(area).map(toCol))
    const firstPage = elements[0].closest('.pagedjs_page')
    const startsPage = Boolean(firstPage && firstPage.querySelector('[data-group-id]') === elements[0])
    return { blocks, page: { top: page.top, left: page.left, width: page.width }, obstacles, startsPage }
  }

  // 结构栏每行的辨认信息（没有话题时）：卷面上这一组正文开头几个词。只读第一段像正文的段落，跳过大题、小节标题。
  function measureGroupLeads(): Record<string, string> {
    const doc = iframeRef.current?.contentDocument
    const leads: Record<string, string> = {}
    if (!doc) return leads
    for (const section of doc.querySelectorAll<HTMLElement>('[data-group-id]')) {
      const groupId = section.dataset.groupId
      if (!groupId || leads[groupId] !== undefined) continue
      const paragraphs = [...section.querySelectorAll<HTMLElement>('.passage p, p')]
      const text = paragraphs.map((node) => node.textContent ?? '').find((value) => {
        const trimmed = value.trim()
        return trimmed.length > 12 && !/^第[一二三四五六七八九十]+[部分节]/.test(trimmed)
      })
      leads[groupId] = text ? leadWords(text) : ''
    }
    return leads
  }

  // 页轨（第 4 步）：量卷面上的每一页和每一组在页上的位置。A4、A3 量 iframe 里的 .preview-page（A3 两页一面，
  // 和 applyA3Imposition 一样按顺序两两一对）。
  // 纸的中线（A3 两页之间的中缝，A4 页面中线）相对纸栏中线的偏移。A3 的纸比纸栏窄、靠一边放，直接居中会偏 20 多 px。
  function measurePaperCenterShift(): number {
    const colEl = paperColRef.current
    const iframeEl = iframeRef.current
    const doc = iframeEl?.contentDocument
    if (!colEl || !iframeEl || !doc) return 0
    const pages = Array.from(doc.querySelectorAll<HTMLElement>('.preview-page')).slice(0, shownA3 ? 2 : 1)
    if (!pages.length) return 0
    const frame = iframeEl.getBoundingClientRect()
    const left = frame.left + pages[0].getBoundingClientRect().left * previewScale
    const right = frame.left + pages[pages.length - 1].getBoundingClientRect().right * previewScale
    const col = colEl.getBoundingClientRect()
    return Math.round((left + right) / 2 - (col.left + col.right) / 2)
  }

  // 纸左边的留白放不放得下钉住的结构栏：栏从桌面左内边起 248 宽，右边要离版心（第一页的正文区）至少 8px。
  // 纸的位置不看栏开没开，所以随时量都一样。
  function measureStructureFits(): boolean {
    const iframeEl = iframeRef.current
    const doc = iframeEl?.contentDocument
    // 正文区：分好页的卷面是 .pagedjs_area；没有它（简单预览）时退到第一组题的左边。
    const area = doc?.querySelector('.pagedjs_area') ?? doc?.querySelector('[data-group-id]')
    const desk = iframeEl?.closest('.draft-preview-desk')
    if (!iframeEl || !area || !desk) return false
    const textLeft = iframeEl.getBoundingClientRect().left + area.getBoundingClientRect().left * previewScale
    const deskLeft = desk.getBoundingClientRect().left + parseFloat(getComputedStyle(desk).paddingLeft || '0')
    return textLeft - STRUCTURE_TEXT_GAP_PX >= deskLeft + STRUCTURE_PANEL_WIDTH
  }

  function measureRailFaces(): RailFace[] {
    const colEl = paperColRef.current
    if (!colEl) return []
    const col = colEl.getBoundingClientRect()
    const iframeEl = iframeRef.current
    const doc = iframeEl?.contentDocument
    if (!iframeEl || !doc) return []
    const frame = iframeEl.getBoundingClientRect()
    const pageEls = [...doc.querySelectorAll<HTMLElement>('.preview-page')]
    const rects = pageEls.map((page) => page.getBoundingClientRect())
    const pages: MeasuredPage[] = rects.map((rect) => ({
      top: rect.top,
      height: rect.height,
      colTop: frame.top - col.top + rect.top * previewScale,
      colBottom: frame.top - col.top + rect.bottom * previewScale,
      aspect: rect.width ? rect.height / rect.width : 1.414,
    }))
    const blocks: MeasuredBlock[] = []
    for (const element of doc.querySelectorAll<HTMLElement>('[data-group-id]')) {
      const page = pageEls.indexOf(element.closest<HTMLElement>('.preview-page') as HTMLElement)
      const groupId = element.dataset.groupId
      if (page < 0 || !groupId) continue
      const box = visibleGroupRect(element)
      if (!box.height) continue
      blocks.push({ groupId, page, top: box.top - rects[page].top, bottom: box.bottom - rects[page].top })
    }
    return buildRailFaces(pages, blocks, shownA3 ? 'a3' : 'a4')
  }

  // 卷面上点到 / 悬停到 / Tab 到哪一组。返回组 id；点在纸上空白处返回 null；不在纸上（工具条、菜单、提示行）返回 undefined。
  // iframe 里的节点是另一个窗口的 Element，instanceof 认不出来，按 nodeType 认。
  function asElement(target: EventTarget | null): Element | null {
    return target && (target as Node).nodeType === Node.ELEMENT_NODE ? target as Element : null
  }

  function paperGroupAt(eventTarget: EventTarget | null): string | null | undefined {
    const target = asElement(eventTarget)
    if (!target) return undefined
    if (target.closest('.draft-object-toolbar, .eqb-menu, .eqb-notice')) return undefined
    let groupId: string | null = null
    // 组只在预览 iframe 里；工作台自己的文档里（工具条、页轨）不算点到纸上。
    if (target.ownerDocument === document) return undefined
    groupId = target.closest('[data-group-id]')?.getAttribute('data-group-id') ?? null
    return groupId && nonMissingItems.some((item) => item.groupId === groupId) ? groupId : null
  }

  // 卷面上一组能拿焦点的那一块：iframe 里它的第一块。
  function groupBlock(groupId: string): HTMLElement | null {
    return iframeRef.current?.contentDocument?.querySelector<HTMLElement>(`[data-group-id="${CSS.escape(groupId)}"]`) ?? null
  }

  // 焦点挪回组块时不要再触发一次「Tab 到就选中」（Esc 取消选中后把焦点从工具条还给组块）。
  const quietFocusRef = useRef(false)
  function focusGroupBlockQuietly(groupId: string) {
    const block = groupBlock(groupId)
    if (!block) return
    quietFocusRef.current = true
    // 换上新卷面时把焦点接过来：新文档里还没有过鼠标，Chromium 会把这次 focus() 当键盘焦点画墨色框，
    // 和选中框叠成两层（Owner 2026-12-06 截图）。接过来的焦点先不画框，按了键再画。
    block.setAttribute('data-quiet-focus', '')
    const clear = () => block.removeAttribute('data-quiet-focus')
    block.addEventListener('blur', clear, { once: true })
    block.ownerDocument.addEventListener('keydown', clear, { once: true, capture: true })
    block.focus({ preventScroll: true })
    quietFocusRef.current = false
  }

  // 键盘走法（审查 2026-12-06）：组块 → Tab 进这一组的工具条 → 再 Tab 到下一组的组块；工具条里 Shift+Tab 回到组块。
  // 工具条在 DOM 末尾，不这样接的话 Tab 会一路穿过所有组块，只到得了最后一组的工具条。
  function handleToolbarTab(event: ReactKeyboardEvent<HTMLElement>, groupId: string) {
    if (event.key !== 'Tab' || event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return
    if (!event.currentTarget.contains(event.target as Node)) return
    if (event.shiftKey) {
      const block = groupBlock(groupId)
      if (!block) return
      event.preventDefault()
      block.focus()
      return
    }
    const at = nonMissingItems.findIndex((item) => item.groupId === groupId)
    const next = nonMissingItems[at + 1]
    const block = next ? groupBlock(next.groupId) : null
    if (!block) return
    event.preventDefault()
    block.focus()
  }

  function handlePaperPointer(kind: 'click' | 'hover' | 'focus', target: EventTarget | null) {
    if (kind === 'focus' && quietFocusRef.current) return
    const groupId = paperGroupAt(target)
    if (groupId === undefined) return
    if (kind === 'hover') {
      if (groupId !== hoverGroupId) setHoverGroupId(groupId)
      return
    }
    if (kind === 'focus') {
      // 手机卷面上手指点出来的焦点不算选中：等 click 走 gateTap（拖、捏、双击都不选）。
      if (mobilePaperTap.touchRecent()) return
      if (groupId) setSelectedGroupId(groupId)
      return
    }
    // 拖着选字时不算点：松手那一下不换选中。点空白处取消选中（Owner 2026-12-06）。
    const selection = (target as Element).ownerDocument.getSelection()
    if (selection && !selection.isCollapsed) return
    // 手机卷面：选中框立刻出来；操作面板等确认不是双击（300ms）再升。双击就撤回原来的选中去缩放。
    const before = selectedGroupId
    mobilePaperTap.gateTap({
      now: () => {
        setSelectedGroupId(groupId)
        if (!before) setPhoneSheetHeld(true)
      },
      confirm: () => setPhoneSheetHeld(false),
      undo: () => {
        setSelectedGroupId(before)
        setPhoneSheetHeld(false)
      },
    })
  }

  // 卷面键盘（Owner 2026-12-06）：选中一组时 Esc 取消选中、Alt+↑↓ 挪一格、Delete 移除；⌘Z / Ctrl+Z 撤销刚才的移除。
  // 键盘操作不带动效（DESIGN §5「有用才动」）。焦点在输入框、菜单或对话框里时不管；卷面在 iframe 里时由 iframe 转过来。
  function handlePaperKey(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing) return
    const target = asElement(event.target)
    if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], .eqb-menu')) return
    if (document.querySelector('.eqb-menu, [role="dialog"][aria-modal="true"]')) return
    const mod = event.metaKey || event.ctrlKey
    // 按 / 打开结构栏、焦点进筛选框（Owner 2026-12-06 定 /；全站没有别处用 /）。键盘打开不带动效。
    if (event.key === '/' && !mod && !event.altKey) {
      event.preventDefault()
      setStructureOpen(true, true)
      setFilterFocusTick((tick) => tick + 1)
      return
    }
    // + − 缩放（视图条）：键盘不带动效（直接到位，定点照样同一帧滚回原处）。
    if (!mod && !event.altKey && (event.key === '+' || event.key === '=' || event.key === '-')) {
      event.preventDefault()
      stepZoom(event.key === '-' ? -1 : 1, true)
      return
    }
    // 撤销重做（BUB-467）：⌘Z / Ctrl+Z 撤销，⇧⌘Z / Ctrl+Shift+Z 重做，Windows 另认 Ctrl+Y。每按一下算一步，键盘不带动效。
    if (mod && !event.altKey && (event.key.toLowerCase() === 'z' || (event.ctrlKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'y'))) {
      event.preventDefault()
      runHistory(event.key.toLowerCase() === 'y' || event.shiftKey ? 'redo' : 'undo')
      return
    }
    if (!selectedItem || mod) return
    // Delete、Alt+↑↓ 只在焦点在卷面、工具条上（或没有焦点）时管：焦点在左栏的键上时，按键归左栏那一项。
    const onPaper = !target || target === document.body || target.ownerDocument !== document
      || Boolean(deskCenterRef.current?.contains(target))
    if (event.key === 'Escape' && !event.altKey) {
      event.preventDefault()
      const inToolbar = Boolean(target?.closest('.draft-object-toolbar'))
      setSelectedGroupId(null)
      // 焦点在工具条里时工具条要卸掉，焦点还给这一组的组块，不掉到 <body>。
      if (inToolbar) focusGroupBlockQuietly(selectedItem.groupId)
    } else if (event.key === 'Tab' && !event.shiftKey && !event.altKey && target && target === groupBlock(selectedItem.groupId)) {
      const first = deskCenterRef.current?.querySelector<HTMLElement>('.draft-object-toolbar button:not([disabled])')
      if (!first) return
      event.preventDefault()
      first.focus()
    } else if (onPaper && event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault()
      moveItem(selectedItem.id, event.key === 'ArrowUp' ? -1 : 1, false)
    } else if (onPaper && event.key === 'Delete' && !event.altKey && !event.repeat) {
      event.preventDefault()
      const from = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
      instantRemovalRef.current = true
      removeFromGroupMenu(selectedItem, from)
    }
  }

  // iframe 里的监听只挂一次，调到的总是这一轮渲染的处理函数。
  const paperInputRef = useRef({ pointer: handlePaperPointer, key: handlePaperKey })
  const liveTitle = useCallback((value: string) => setTitleDraft(value), [])
  const paperTitleHintRef = useRef<PaperTitleHint | null>(null)
  const paperTitleHint = useCallback<PaperTitleHint>((kind, target) => paperTitleHintRef.current?.(kind, target), [])
  const registerTitleHint = useCallback((hint: PaperTitleHint | null) => { paperTitleHintRef.current = hint }, [])
  const paperTitleRef = useRef<PaperTitleHandlers>({
    editable: false, title: '', commit: updateTitle, live: liveTitle, empty: showEmptyTitleHint, hint: paperTitleHint,
  })
  useLayoutEffect(() => {
    paperInputRef.current = { pointer: handlePaperPointer, key: handlePaperKey }
    paperTitleRef.current = {
      editable: !writeUncertain, title: titleDraft || draftPaper?.title || '',
      commit: updateTitle, live: liveTitle, empty: showEmptyTitleHint, hint: paperTitleHint,
    }
  })
  // 顶栏改了名：卷面上的大标题马上跟着换，不等重新排版（卷面那个入口正在改时不动它）。
  const shownTitle = titleDraft || draftPaper?.title || ''
  useEffect(() => {
    const span = iframeRef.current?.contentDocument?.querySelector<HTMLElement>('[data-draft-title]')
    if (!span || span.isContentEditable || !shownTitle || span.textContent === shownTitle) return
    span.textContent = shownTitle
  }, [shownTitle, shownFrame?.id])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => paperInputRef.current.key(event)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // iframe 卷面：点、悬停、Tab、按键都转给上面那几个处理函数；每一组的第一块能 Tab 到（Tab 到就选中）。
  function wirePreviewDocument(doc: Document) {
    if (doc.documentElement.dataset.draftWired) return
    doc.documentElement.dataset.draftWired = '1'
    doc.addEventListener('click', (event) => paperInputRef.current.pointer('click', event.target))
    doc.addEventListener('mousemove', (event) => paperInputRef.current.pointer('hover', event.target))
    doc.addEventListener('mouseleave', () => setHoverGroupId(null))
    doc.addEventListener('focusin', (event) => paperInputRef.current.pointer('focus', event.target))
    doc.addEventListener('keydown', (event) => paperInputRef.current.key(event))
    wirePaperTitle(doc, paperTitleRef)
    // 新卷面换进来：上一张卷面上的悬停不留着。
    setHoverGroupId(null)
    const seen = new Set<string>()
    for (const element of Array.from(doc.querySelectorAll<HTMLElement>('[data-group-id]'))) {
      const groupId = element.dataset.groupId!
      if (seen.has(groupId)) continue
      seen.add(groupId)
      element.tabIndex = 0
    }
    // 焦点环照全站：墨色 2px（选中框本身不到 3:1，不能当焦点提示）。
    const style = doc.createElement('style')
    style.textContent = '[data-group-id]:focus{outline:none}[data-group-id]:focus-visible{outline:2px solid '
      + (getComputedStyle(document.documentElement).getPropertyValue('--ink').trim() || '#1f2a33')
      + ';outline-offset:6px}[data-group-id][data-quiet-focus]:focus-visible{outline:none}'
    doc.head.appendChild(style)
    // 读后续写有一截溢出到版心外（被挤到下一页的那部分）：Tab 到它、或脚本把它滚进视野时，浏览器会把
    // 分页容器横着滚过去，整页字往左错开。不改容器的 overflow（改成 clip 会切掉卷头大标题字的上沿，
    // Owner 2026-12-06 截图「语法填空」），而是一滚就滚回去：元素的 scroll 事件不冒泡，在文档上用捕获阶段接。
    doc.addEventListener('scroll', (event) => {
      const target = event.target as Element | null
      if (!target || target.nodeType !== Node.ELEMENT_NODE || !target.closest('.pagedjs_page')) return
      if (target.scrollLeft !== 0) target.scrollLeft = 0
      if (target.scrollTop !== 0) target.scrollTop = 0
    }, true)
  }

  function handleIframeLoad() {
    const doc = iframeRef.current?.contentDocument
    if (!doc) return
    wirePreviewDocument(doc)
    const measure = () => {
      if (iframeRef.current?.contentDocument !== doc) return
      const pages = doc.querySelectorAll('.preview-page')
      setPageCount(pages.length || null)
      const height = doc.documentElement?.scrollHeight || doc.body?.scrollHeight || 1200
      setNativeContentHeight(height)
      setPreviewReady(true)
    }
    // The preview names font files by URL (BUB-325), so on a cold cache they
    // can arrive after load. Anchors and seam pills are measured once
    // previewReady flips, so wait for the fonts to avoid fallback-font layout.
    const fontsReady = doc.fonts?.ready
    if (fontsReady) fontsReady.then(measure, measure)
    else measure()
  }

  // 视口上方那条线（TRIGGER_Y）过了哪一组，就是页轨上的当前位置。换缩放档时在布局效果里按落定版面量一次（点下那帧就换）。
  function measureActiveRailGroup(): string {
    const TRIGGER_Y = 160
    let candidate: string | null = null
    let candidateTop = -Infinity
    for (const item of nonMissingItems) {
      const clientTop = groupClientTop(item.groupId)
      if (clientTop == null) continue
      if (clientTop <= TRIGGER_Y && clientTop > candidateTop) {
        candidate = item.groupId
        candidateTop = clientTop
      }
    }
    // 还没滚到任何一组时落第一组「卷面上有的」：缺题的项排在最前面时，不把它标成当前位置（2026-12-02）。
    return candidate
      || nonMissingItems.find((item) => groupClientTop(item.groupId) != null)?.groupId
      || nonMissingItems[0].groupId
  }

  // scrollspy: highlight the rail item whose group has scrolled past a fixed
  // trigger line near the top of the viewport. Recomputed on every scroll
  // tick (rAF-throttled) rather than cached, since the desk (not the iframe)
  // owns the scroll — see plan.md's technical constraint on the srcDoc
  // same-origin iframe growing to its content height.
  useEffect(() => {
    if (!surfaceReady || nonMissingItems.length === 0) return
    let ticking = false
    function updateActive() {
      ticking = false
      // 换缩放档走位时纸在半路上（预览框挂着临时的缩放），量出来的位置不对：等落定（measureVersion 加一时这里重跑）。
      if (zoomTravelHandleRef.current || zoomTravelRef.current) return
      setActiveRailGroupId(measureActiveRailGroup())
    }
    function handleScroll() {
      if (ticking) return
      ticking = true
      window.requestAnimationFrame(updateActive)
    }
    updateActive()
    window.addEventListener('scroll', handleScroll, { passive: true })
    return () => window.removeEventListener('scroll', handleScroll)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [surfaceReady, nonMissingItems, previewScale, measureVersion])

  // 视图条的「第 n / N 页」：纸上哪一面的上沿过了视口 35% 那条线，就算在看哪一面（A3 一面两页，写这一面的第一页）。
  useEffect(() => {
    let ticking = false
    function update() {
      ticking = false
      const col = paperColRef.current?.getBoundingClientRect()
      if (!col || railFaces.length === 0) return
      const line = window.innerHeight * 0.35
      let page = railFaces[0]?.pageNumbers[0] ?? 1
      for (const face of railFaces) {
        if (col.top + face.colTop <= line && face.pageNumbers[0]) page = face.pageNumbers[0]
      }
      setViewPage(page)
    }
    function onScroll() {
      if (ticking) return
      ticking = true
      window.requestAnimationFrame(update)
    }
    update()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [railFaces])

  // 「整页」档按视口高算。
  useEffect(() => {
    const onResize = () => setViewportHeight(window.innerHeight)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // draft-desk-b step3 (MF-5): persistent per-group overlay button anchors —
  // recomputed whenever the preview finishes (re)loading or the fit-to-width
  // scale changes (same dependency shape as the scrollspy effect above, for
  // the same reason: previewScale changes the offsetTop*previewScale term in
  // computeGroupAnchorTop). Not scroll-driven (see computeGroupAnchorTop's own
  // comment on scroll-invariance).
  useEffect(() => {
    // Named inner function (matches the scrollspy effect's updateActive shape
    // above) rather than a bare top-level setState call.
    // 「原页归位」走着的时候页在半路上，量出来不对；落定后 measureVersion 会加一再量（startFormFlip）。
    // 换缩放档：档已经换了、框宽还没同步重排的那一次提交（zoomTravelRef 还在），纸按旧框宽摆着，量了是错的；
    // 走位在布局效果里刚开始时，这次提交的被动效果还拿着 zoomTravelling=false：两个都看 ref。
    if (formFlipping || zoomTravelling || zoomTravelRef.current || zoomTravelHandleRef.current) return
    function updateAnchors() {
      if (!surfaceReady || nonMissingItems.length === 0) {
        geometryMeasuredAtRef.current = performance.now()
        setGroupAnchors({})
        setGroupGeometry({})
        setRailFaces([])
        return
      }
      setRailFaces(measureRailFaces())
      setPaperCenterShift(measurePaperCenterShift())
      setStructureFits(measureStructureFits())
      setGroupLeads(measureGroupLeads())
      const next: Record<string, number> = {}
      const geometry: Record<string, GroupGeometry> = {}
      for (const item of nonMissingItems) {
        const top = computeGroupAnchorTop(item.groupId)
        if (top != null) next[item.groupId] = top
        const measured = measureGroupGeometry(item.groupId)
        if (measured) geometry[item.groupId] = measured
      }
      geometryMeasuredAtRef.current = performance.now()
      setGroupAnchors(next)
      setGroupGeometry(geometry)
    }
    updateAnchors()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [surfaceReady, nonMissingItems, previewScale, measureVersion, formFlipping, zoomTravelling])

  // 结构栏是抽屉时（放不下钉住），点外面就收（规划文档「建议的规则」）；点「结构」键本身由它自己开关。
  // 卷面在 iframe 里，点卷面不会冒泡到这里，所以另听 iframe 的文档。
  useEffect(() => {
    if (structureDocked || !structureDrawer) return
    const onDown = (event: PointerEvent) => {
      // iframe 里的元素不是本页的 Element（跨文档），只看有没有 closest。
      const target = event.target as Element | null
      // 行里「⋯」弹出的菜单挂在 body 上，也算栏里：点「下移」这类操作不收栏，可以接着挪。
      if (target?.ownerDocument === document && (target.closest('.draft-structure-panel') || target.closest('.draft-page-rail-structure') || target.closest('.eqb-menu'))) return
      setStructureOpen(false, false, false)
    }
    const frameDoc = iframeRef.current?.contentDocument
    document.addEventListener('pointerdown', onDown)
    frameDoc?.addEventListener('pointerdown', onDown)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      frameDoc?.removeEventListener('pointerdown', onDown)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [structureDocked, structureDrawer])

  // 拉窗口时缩放档可能不变（A4 在宽窗口里一直是 100%），纸左边的留白照样会变：另外量一次结构栏放不放得下。
  useEffect(() => {
    const onResize = () => setStructureFits(measureStructureFits())
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewScale])

  // 删后焦点（2026-11-15，DESIGN.md §5 Interaction「删后焦点」；记录 design/components-2026-11-13/migrate-followup/README.md 第二节）。
  // 从题组「⋯」菜单移出：菜单关上时焦点先回到这一组的「更多题组操作」，等服务器回话后这一组的工具条没了，
  // 焦点照 shared-ui/focusAfterRemoval.ts 的顺序落到下一组的「更多题组操作」→ 上一组的 → 左栏「卷面目录」。
  // 卷面要重排：新分页回来、iframe 重新载入时所有工具条会先卸掉再按新位置挂上，所以这里一直等到排好
  // （没有在途的保存、卷面不旧、工具条位置算出来了）才算完；中间工具条还在时先放一次，被卸掉再放回同一个键。
  // 撤销移出：排好以后焦点落到被撤回那一组自己的「更多题组操作」（回到移出之前的位置）；那一组没有工具条时落到「卷面目录」。
  // 左栏缺题项的「移除」走同一条路（removeFromRail）：落下一项的「移除」→ 上一项的 → 「卷面目录」；撤销后回到它自己的「移除」。
  // 「卷面目录」在窄屏藏起来时，两种兜底都改落卷的标题（h1，平时视觉上藏着）。
  // 只在焦点掉到 <body>、还在发起处或我们先放过的键上时动；用户已经把焦点挪到别处（比如 Tab 进了别的地方）就不抢。
  const pendingFocusRef = useRef<PendingDraftFocus | null>(null)
  useLayoutEffect(() => {
    const pending = pendingFocusRef.current
    if (!pending) return
    if (pending.generation !== draftGeneration) {
      pendingFocusRef.current = null
      return
    }
    // 左栏删除：服务器回话、那一项从左栏里没了才算删完（删之前 withLayoutSave 先改一次计数，那时不能动焦点；
    // 删失败时 deleteItemNow 的 catch 会清掉这次安排）。
    if (pending.railOnly && pending.from?.isConnected) return
    const active = document.activeElement
    const lost = !active || active === document.body || !active.isConnected
    const ours = active instanceof HTMLElement && (
      active === pending.from
      || active === pending.placed
      || Boolean(active.closest('.draft-undo-toast'))
      // 撤销时提示收起会把焦点还给进提示之前的那个键（多半是上一次移出后放过去的下一组的键），也算我们的。
      || (pending.kind === 'undo' && Boolean(active.closest('.draft-object-toolbar')))
      // 左栏缺题项：撤销提示收起时焦点还回去的是左栏里的「移除」（删完放过去的下一项的键），也算我们的。
      || (pending.kind === 'undo' && Boolean(active.closest('.draft-paper-rail-item')))
    )
    if (!lost && !ours) {
      pendingFocusRef.current = null
      return
    }
    const settled = Boolean(pending.railOnly) || layoutSavesPending === 0
      && (nonMissingItems.length === 0 || (!previewStale && surfaceReady && Object.keys(groupAnchors).length > 0))
    const target = pending.find()
    // 撤销以后服务器先回话、卷面后重排：刚回话那一下旧的工具条位置还在，看着像「排好了」，
    // 可被撤回那一组的工具条还没挂上。这时提前兜底，焦点会落到「卷面目录」，随后撤销提示收起又把焦点
    // 还给进提示之前的那个键（下一组的「⋯」），就回不到被撤回的那一组了。所以这一组只要还在卷上，就等它的键出现。
    const waiting = !target && Boolean(pending.waitForGroupId)
      && nonMissingItems.some((entry) => entry.groupId === pending.waitForGroupId)
    // 被撤回的是左栏缺题项时，要落的键在左栏里，不随卷面重排卸掉；卷里还有缺题项时卷面一直排不出来（不会「排好」），
    // 所以不等排好：键一出现就放过去，不等焦点先掉。只对撤销这样做——移出时焦点可能已经被用户 Tab 进了撤销提示，不能抢回来。
    const railUndoTarget = pending.kind === 'undo' && target && target.closest('.draft-paper-rail') ? target : null
    if (!settled || waiting) {
      if (target && (lost || (railUndoTarget && active !== railUndoTarget))) {
        target.focus({ preventScroll: true })
        pending.placed = target
      }
      return
    }
    pendingFocusRef.current = null
    // 兜底落「卷面目录」，目录未挂载时落到卷标题。
    const rail = document.querySelector<HTMLElement>('.draft-paper-rail, .draft-structure-panel')
    const heading = document.querySelector<HTMLElement>('.draft-workbench-layout > h1')
    const last = target ?? programmaticFocusTarget(rail && rail.getClientRects().length > 0 ? rail : heading)
    if (last && last !== active) last.focus()
  }, [draftGeneration, layoutSavesPending, nonMissingItems, previewStale, surfaceReady, groupAnchors])

  // 排版没成功（Owner 2026-12-06「没排成，已恢复 · 重试」）：改动已经存上、卷面没排出来时，把题组表退回卷面上那一版，
  // 卷面和左栏又对得上；提示不自己消失，「重试」再做一遍刚才那次改动。认得出的只有四种：只改了顺序、
  // 只改了一组的前置分页、只移出了几组（撤销提示还在）、只换了一篇（撤销替换还在）。别的照旧写「卷面没刷新」和「重试」。
  function planLayoutChange(items: readonly DraftPaperItem[], target: LayoutShape, direction: 'revert' | 'redo'): (() => Promise<unknown> | unknown) | null {
    const current = layoutShape(items)
    if (JSON.stringify(current) === JSON.stringify(target)) return null
    const currentIds = current.map((entry) => entry.groupId)
    const targetIds = target.map((entry) => entry.groupId)
    const sameGroups = currentIds.length === targetIds.length && [...currentIds].sort().join('\n') === [...targetIds].sort().join('\n')
    if (sameGroups && currentIds.join('\n') !== targetIds.join('\n')) {
      // 只改了顺序（前置分页跟着各自的组走，没变）。
      const breaks = new Map(target.map((entry) => [entry.groupId, entry.pageBreakBefore]))
      if (current.some((entry) => breaks.get(entry.groupId) !== entry.pageBreakBefore)) return null
      const byGroup = new Map(items.map((item) => [item.groupId, item]))
      const ordered = targetIds.map((groupId) => byGroup.get(groupId)).filter((item): item is DraftPaperItem => Boolean(item))
      return () => queueOrder(renumberItems(ordered))
    }
    if (sameGroups) {
      const changed = current.filter((entry, index) => entry.pageBreakBefore !== target[index].pageBreakBefore)
      const item = changed.length === 1 ? items.find((entry) => entry.groupId === changed[0].groupId) : null
      return item ? () => togglePageBreak(item, !item.pageBreakBefore) : null
    }
    if (direction === 'revert' && currentIds.length < targetIds.length) {
      // 只移出了几组：剩下的顺序没变，移出的那几组都还在「撤销」提示里。
      const kept = new Set(currentIds)
      if (targetIds.filter((groupId) => kept.has(groupId)).join('\n') !== currentIds.join('\n')) return null
      const missing = targetIds.filter((groupId) => !kept.has(groupId))
      const undoable = new Set([removedItem, ...removedEarlier].filter((entry) => entry?.generation === draftGeneration).map((entry) => entry!.groupId))
      if (!removedItem || missing.some((groupId) => !undoable.has(groupId)) || undoable.size !== missing.length) return null
      return () => {
        const done = undoDelete(false)
        landingRef.current = null
        return done
      }
    }
    if (direction === 'redo' && currentIds.length > targetIds.length) {
      const kept = new Set(targetIds)
      if (currentIds.filter((groupId) => kept.has(groupId)).join('\n') !== targetIds.join('\n')) return null
      const gone = items.filter((item) => !kept.has(item.groupId))
      return async () => {
        for (const item of gone) await withoutHistory(() => deleteItem(item))
      }
    }
    if (currentIds.length === targetIds.length) {
      // 只换了一篇：一个位置上的组不一样，别处都一样。
      const at = currentIds.findIndex((groupId, index) => groupId !== targetIds[index])
      if (at < 0 || currentIds.some((groupId, index) => index !== at && groupId !== targetIds[index])) return null
      if (current[at].pageBreakBefore !== target[at].pageBreakBefore) return null
      const item = items[at]
      if (direction === 'revert') {
        const snapshot = replaceUndoSnapshot
        return snapshot && snapshot.addedItemId === item.id && snapshot.originalGroupId === targetIds[at] ? () => undoSwapReplace() : null
      }
      return () => withLayoutSave(() => replaceItem(item.id, targetIds[at], undefined, { quiet: true }))
    }
    return null
  }

  useLayoutEffect(() => {
    if (paginationStatus !== 'error' || !paginationError) return
    if (rollbackSeenRef.current === renderedPaginationKey) return
    rollbackSeenRef.current = renderedPaginationKey
    const rendered = renderedShapeRef.current
    const confirmed = confirmedDraftRef.current
    if (!rendered || rendered.surface !== surfaceKey || !confirmed || layoutSavesPending > 0 || writeUncertainRef.current) return
    const revert = planLayoutChange(confirmed.items, rendered.shape, 'revert')
    if (!revert) return
    rollbackSawSaveRef.current = false
    setRollbackToast({ at: Date.now(), attempted: layoutShape(confirmed.items), goal: JSON.stringify(rendered.shape), reverted: false })
    // 退回不算老师的一步；退回以后栈里的步和卷面对不上了，清空（BUB-467）。
    history.clear()
    void withoutHistory(revert)
    // 闸门没让它发出去（不会有保存回来）：不留提示，照旧写「卷面没刷新」。
    if (!layoutOwnerRef.current) setRollbackToast(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paginationStatus, paginationError, renderedPaginationKey])

  // 退回的保存回来了：题组表回到排好的那一版才给「重试」；没退回去（保存没成功）就不留这条提示，顶栏照旧说哪里没成功。
  // 退回以后又改了别的：「重试」对不上了，提示收起。
  useEffect(() => {
    function updateRollback(next: typeof rollbackToast) { setRollbackToast(next) }
    if (!rollbackToast || !draftPaper) return
    const shape = JSON.stringify(layoutShape(draftPaper.items))
    if (rollbackToast.reverted) {
      if (shape !== rollbackToast.goal) updateRollback(null)
      return
    }
    if (layoutSavesPending > 0) {
      rollbackSawSaveRef.current = true
      return
    }
    if (shape === rollbackToast.goal) updateRollback({ ...rollbackToast, reverted: true })
    else if (rollbackSawSaveRef.current) updateRollback(null)
  }, [draftPaper, rollbackToast, layoutSavesPending])

  function retryRolledBack() {
    const toast = rollbackToast
    setRollbackToast(null)
    const confirmed = confirmedDraftRef.current
    if (!toast?.reverted || !confirmed || JSON.stringify(layoutShape(confirmed.items)) !== toast.goal) return
    const redo = planLayoutChange(confirmed.items, toast.attempted, 'redo')
    if (redo) void withoutHistory(redo)
  }

  // 第 3 步第二拍：记下这一组改之前在哪，等卷面跟上（previewStale 先变 true 再变 false）以后落地。
  // 后一次改动顶掉前一次（连着改只落最后一次）。animate=false（键盘）时落地不滚动画、不闪，看不见时直接跳过去。
  function planLanding(groupId: string, animate: boolean) {
    landingRef.current = {
      generation: draftGeneration,
      groupId,
      before: surfaceReady ? measureGroupGeometry(groupId) : null,
      animate,
      sawStale: false,
    }
    setLandingTick((tick) => tick + 1)
  }

  useEffect(() => {
    const plan = landingRef.current
    if (!plan) return
    if (plan.generation !== draftGeneration) {
      landingRef.current = null
      return
    }
    if (previewStale) {
      plan.sawStale = true
      return
    }
    // 改动没发出去（被闸门挡下）：卷面一直没变旧，等下一次改动顶掉它。
    if (!plan.sawStale || !surfaceReady) return
    const now = measureGroupGeometry(plan.groupId)
    landingRef.current = null
    if (!now) return
    const first = now.blocks[0]
    const was = plan.before?.blocks[0]
    // 位置没变（没改成、排版失败退回、挪到同一处）：不滚、不闪。
    if (was && Math.abs(first.top - was.top) < 2 && Math.abs(first.left - was.left) < 2) return
    const col = paperColRef.current?.getBoundingClientRect()
    if (col) {
      const top = col.top + first.top
      const visible = top >= 56 && top + Math.min(first.height, 160) <= window.innerHeight
      if (!visible) scrollPaperTo(window.scrollY + top - LANDING_SCROLL_TOP_PX, plan.animate)
    }
    // 落地不再闪（2026-12-10 选中态最终方案）：选中框跟着那一组走，本身就说明它在这儿。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [landingTick, previewStale, surfaceReady, draftGeneration, groupGeometry])

  // 落地滚动：220ms、起停都稳（--ease-in-out 的近似）；减少动态效果或键盘做的直接到位。用户一滚轮、一按键就停。
  function scrollPaperTo(target: number, animate: boolean) {
    scrollSettleCancelRef.current?.()
    const to = Math.max(0, Math.min(target, document.documentElement.scrollHeight - window.innerHeight))
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (!animate || reduce) {
      window.scrollTo({ top: to, behavior: 'instant' })
      return
    }
    const from = window.scrollY
    const start = performance.now()
    let frame = 0
    let unlisten = () => {}
    const cancel = () => {
      window.cancelAnimationFrame(frame)
      unlisten()
      if (scrollSettleCancelRef.current === cancel) scrollSettleCancelRef.current = null
    }
    scrollSettleCancelRef.current = cancel
    unlisten = listenUserScrollIntent(cancel)
    const step = (time: number) => {
      const t = Math.min(1, (time - start) / LANDING_SCROLL_MS)
      const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
      window.scrollTo({ top: from + (to - from) * eased, behavior: 'instant' })
      if (t < 1) frame = window.requestAnimationFrame(step)
      else cancel()
    }
    frame = window.requestAnimationFrame(step)
  }

  // 从工具条「更多」里移除（或选中时按 Delete）：删完选中下一组，没有下一组就选上一组（Owner 2026-12-06 留下的做法），
  // 焦点落到它工具条上的「更多」；卷面重排期间工具条先淡出，排好再出来（见上面的 effect 等「排好」）。
  // fromQueue：排着的那一笔现在才写（选中早在按下时就挪过了，不再动老师眼下的选中）。
  function removeFromGroupMenu(item: DraftPaperItem, trigger: HTMLElement | null, fromQueue = false) {
    if (!fromQueue) {
      // 结构栏眼前的顺序（含排着的移除）里找下一组：按下就选中它，和不排队时一样。
      const shown = (railItems ?? []).filter((entry) => !entry.groupMissing)
      const spot = shown.findIndex((entry) => entry.groupId === item.groupId)
      if (spot >= 0 && queueEditIfBusy({ kind: 'remove', groupId: item.groupId })) {
        setSelectedGroupId((shown[spot + 1] ?? shown[spot - 1])?.groupId ?? null)
        return
      }
    }
    if (!canStartLayoutEdit()) return
    const at = nonMissingItems.findIndex((entry) => entry.id === item.id)
    const neighbourId = (nonMissingItems[at + 1] ?? nonMissingItems[at - 1])?.groupId ?? null
    if (!fromQueue) setSelectedGroupId(neighbourId)
    // 删不闪；下一组看得见时钉在原处（换新页那一下窗口跟着滚，见 shownFrame 换页的 layout effect）。
    landingRef.current = null
    removalAnchorRef.current = null
    const neighbour = neighbourId && surfaceReady ? measureGroupGeometry(neighbourId) : null
    const col = paperColRef.current?.getBoundingClientRect()
    if (neighbourId && neighbour && col) {
      const top = col.top + neighbour.blocks[0].top
      if (top + neighbour.blocks[0].height > 0 && top < window.innerHeight) removalAnchorRef.current = { groupId: neighbourId, top: neighbour.blocks[0].top }
    }
    if (trigger) {
      pendingFocusRef.current = {
        kind: 'remove',
        generation: draftGeneration,
        find: () => (neighbourId ? groupMenuTrigger(neighbourId) : null),
        from: trigger,
        placed: null,
      }
    }
    void deleteItem(item)
  }

  // 左栏缺题项的「移除」（2026-11-15；记录 design/components-2026-11-13/migrate-rail/README.md）：同一套删后焦点。
  // 删之前定好：下一项的「移除」→ 上一项的 → 兜底（上面那个 effect 落「卷面目录」，窄屏落 h1）。
  // 这几个键都在左栏，不随卷面重排卸掉，所以不等卷面排好（railOnly）：服务器回话、左栏重画那一下就落。
  // 删的是最后一个缺题项时卷面要重新排几十秒，等排好再落的话焦点在 <body> 上待这么久（换前实测）。
  // 认项用 <li> 上的 data-draft-group-id，左栏重画以后也找得回来。
  // 第 4 步起这几个键在「目录」浮层里：落下一行的主按钮 → 上一行的 → 目录的筛选框；浮层关着时兜底同上面那个 effect。
  function removeFromRail(item: DraftPaperItem, trigger: HTMLElement) {
    if (layoutOwnerRef.current === 'edit' || writeUncertainRef.current) return
    const next = planFocusAfterRemoval(trigger, {
      item: '.draft-paper-rail-item',
      key: 'data-draft-group-id',
      control: '.draft-toc-row-main',
      fallback: () => document.querySelector<HTMLElement>('.draft-structure-panel .eqb-search-input'),
      scope: trigger.closest('.draft-structure-panel') ?? document,
    })
    pendingFocusRef.current = { kind: 'remove', generation: draftGeneration, find: next, from: trigger, placed: null, railOnly: true }
    void deleteItem(item)
  }

  function groupMenuTrigger(groupId: string): HTMLElement | null {
    const owner = deskCenterRef.current?.querySelector<HTMLElement>(`[data-draft-tools-group-id="${CSS.escape(groupId)}"]`)
    const trigger = owner?.querySelector<HTMLElement>('.draft-group-remove')
    return trigger && trigger.isConnected && trigger.getClientRects().length > 0 ? trigger : null
  }

  // 被撤回的是左栏里卷面上看不到的项（缺题；没有工具条）时，焦点回到它自己的「移除」。
  // 只认这种项：卷上的题组左栏也有「移除」了，但撤销后要等它卷面上的「更多题组操作」挂上（见上面 waitForGroupId）。
  function railRemoveTrigger(groupId: string): HTMLElement | null {
    const row = document.querySelector<HTMLElement>(`.draft-paper-rail-item.is-off-paper[data-draft-group-id="${CSS.escape(groupId)}"]`)
    const trigger = row?.querySelector<HTMLElement>('.draft-toc-row-main')
    return trigger && trigger.isConnected && trigger.getClientRects().length > 0 ? trigger : null
  }

  // Rail click / focus-deep-link target. Mirrors PaperBrowsePage.scrollToAnchor's
  // settle-loop (lecture-rail-scroll-fix, STATUS 2026-07-11): a plain
  // scrollIntoView-once misses two real failure modes — (a) the desk's
  // content can still be settling (async printHtml/pagination) and push the
  // target after the first measurement, and (b) `smooth` scrolling is
  // rAF-driven and freezes if the tab is backgrounded/occluded. So: scroll
  // once, then poll every 150ms for 5s; if the target's computed position
  // holds still for 3 ticks but the page hasn't actually reached it, force a
  // `behavior:'auto'` correction. Any user scroll/keyboard input cancels the
  // watch immediately.
  function scrollToGroupInPaper(groupId: string) {
    scrollSettleCancelRef.current?.()
    const computeTarget = () => {
      const clientTop = groupClientTop(groupId)
      return clientTop == null ? null : window.scrollY + clientTop - 96
    }
    const initial = computeTarget()
    if (initial == null) return
    window.scrollTo({ top: Math.max(0, initial), behavior: 'auto' })

    const deadline = performance.now() + 5000
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let unlisten = () => {}
    const cancel = () => {
      cancelled = true
      if (timer !== undefined) clearTimeout(timer)
      unlisten()
      if (scrollSettleCancelRef.current === cancel) scrollSettleCancelRef.current = null
    }
    scrollSettleCancelRef.current = cancel
    unlisten = listenUserScrollIntent(cancel)
    let lastTarget = Number.NaN
    let stillChecks = 0
    const settle = () => {
      if (cancelled) return
      if (performance.now() > deadline) {
        cancel()
        return
      }
      const desired = computeTarget()
      if (desired == null) {
        lastTarget = Number.NaN
        stillChecks = 0
      } else {
        stillChecks = Math.abs(desired - lastTarget) < 1 ? stillChecks + 1 : 0
        lastTarget = desired
        if (stillChecks >= 3 && Math.abs(window.scrollY - desired) > 4) {
          window.scrollTo({ top: Math.max(0, desired), behavior: 'auto' })
          stillChecks = 0
        }
      }
      timer = setTimeout(settle, 150)
    }
    timer = setTimeout(settle, 150)
  }

  // A4 page renders at a fixed native width (210mm ≈ 794px). On narrow
  // viewports the sheet no longer fits its container; scale it down to fit
  // instead of letting it clip. Never scale up past 1 on wide screens.
  // Layout effect: read the box in the same commit a new page swaps in, so it is
  // never painted for one frame at the old paper type's scale.
  useLayoutEffect(() => {
    const node = a4SheetRef.current
    if (!node || typeof ResizeObserver === 'undefined') return
    // a3-imposition (plan.md Must Do 2, 裁点1 方案C): a3's native content
    // width is a whole face (two 794px pages side by side + the fold gap —
    // A3_FACE_NATIVE_WIDTH_PX, kept in draftPaperPreviewHtml.ts next to the
    // CSS that actually sizes `.a3-face` so the two never drift apart), not
    // a single page. Same fit-to-container math either way — never scale
    // up past 1 — so a3 naturally lands around 80-85% on a `min(94vw,
    // 1440px)` container (1440/1612 ≈ 0.89), shrinking further on narrower
    // viewports exactly like the a4 case already does.
    // The native width now lives in scaleFor(); this only tracks the box.
    const updateScale = () => {
      const containerWidth = node.clientWidth
      if (!containerWidth) return
      setPreviewBoxWidth(containerWidth)
    }
    updateScale()
    const observer = new ResizeObserver(updateScale)
    observer.observe(node)
    return () => observer.disconnect()
  }, [previewHtml, shownA3])

  // 「原页归位」落在这里，不在上面换页的布局效果里：纸框宽（previewBoxWidth）在上面那个效果里才按新纸型量好，
  // 量好之前算出来的缩放还是旧纸型的。两个布局效果都在同一次绘制之前跑完，所以滚动和换框仍是同一帧。
  useLayoutEffect(() => {
    const flip = formFlipRef.current
    const flipFrame = iframeRef.current
    if (!flip || !shownFrame || flip.toA3 !== shownFrame.a3 || !flipFrame) return
    if (a4SheetRef.current && a4SheetRef.current.clientWidth !== previewBoxWidth) return
    formFlipRef.current = null
    // 和换框同一帧滚好：视线定点那一行落回原来的高度（来回切且没滚过就回出发位置）。
    if (flip.restoreScrollY != null) window.scrollTo({ top: flip.restoreScrollY, behavior: 'instant' })
    else if (flip.focal) {
      const page = framePageRects(flipFrame)[flip.focal.page]
      if (page) window.scrollBy({ top: Math.round(page.top + flip.focal.frac * page.height - flip.focal.y), behavior: 'instant' })
    }
    formReturnRef.current = { a3: !flip.toA3, scrollY: flip.scrollY, landed: window.scrollY }
    // 结构栏放不放得下按落定的版面量，趁页还没摆回旧位置先量（走位时量不准，要等 220ms 就晚了一拍）。
    setStructureFits(measureStructureFits())
    const walked = startFormFlip(flipFrame, flip.rects, flip.focal?.page ?? null, flip.toA3)
    // 走位开起来了：垫着的旧框在这一帧绘制前卸掉。没开起来（减少动态效果、找不到领头页）：旧框盖在上面淡走，
    // 跟着滚动反向挪，看着原地不动。
    const scrolled = window.scrollY - flip.scrollY
    setPreviewFrames((current) => (!current.leaving ? current : walked ? { ...current, leaving: null, leavingShift: 0 } : { ...current, leavingShift: scrolled }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownFrame?.id, previewBoxWidth])

  // 换缩放档落在这里（BUB-508，规矩 R6：换版面和纠正滚动同一帧）。「适合页宽」⇄ 别的档会换纸栏宽（.is-zoomed），
  // 纸框宽原来靠 ResizeObserver 下一帧才量到，第一帧按旧框宽居中、按旧框宽算「适合页宽」，错一帧（main 上实测 121–201px）。
  // 这里先同步量一次：框宽变了就同步重排一次（布局效果里设状态，在绘制之前排完），排对了再滚、再演。
  useLayoutEffect(() => {
    const capture = zoomTravelRef.current
    if (!capture) return
    const sheet = a4SheetRef.current
    const iframeEl = iframeRef.current
    const col = paperColRef.current
    if (!sheet || !iframeEl?.offsetWidth || !col) {
      zoomTravelRef.current = null
      return
    }
    if (sheet.clientWidth && sheet.clientWidth !== previewBoxWidth) {
      setPreviewBoxWidth(sheet.clientWidth)
      return
    }
    zoomTravelRef.current = null
    // 同一帧滚好：定点落回原处（横着先滚纸栏，竖着滚整页）；来回一次且没滚过，回到出发时的位置。滚到头补不齐的，下面的走位连续走完。
    if (capture.restore) {
      col.scrollLeft = capture.restore.left
      window.scrollTo({ top: capture.restore.y, behavior: 'instant' })
    } else {
      const box = iframeEl.getBoundingClientRect()
      const unit = box.width / iframeEl.offsetWidth
      const dx = box.left + capture.focus.nativeX * unit - capture.focus.x
      if (Math.abs(dx) >= 0.5 && col.scrollWidth > col.clientWidth) col.scrollLeft += dx
      const dy = box.top + capture.focus.nativeY * unit - capture.focus.y
      if (Math.abs(dy) >= 0.5) {
        // 纸以外 0 位移优先于定点（Fable 12-13）：定点滚动会让操作带、页轨、视图条、两边栏和换档前不在一处时（页面顶上还没吸顶、
        // 页面底下纸变矮），依次试「纸下边不动」「离文档底一样远」「纸上边不动」，取第一个让它们都不挪的；都不行才照定点滚（单列）。
        // 比的是换档前的位置：纸变矮时吸底的视图条要靠滚动才回得到原处，所以不能比滚之前。滚动目标都按落定的范围夹（这时纸还没挂变换，
        // 文档就是落定的高度）。
        const chrome = Array.from(document.querySelectorAll<HTMLElement>(ZOOM_STILL_CHROME))
        const moved = () => chrome.length === capture.chromeTops.length
          && chrome.some((element, index) => Math.abs(element.getBoundingClientRect().top - capture.chromeTops[index]) >= 0.5)
        const maxY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
        const now = window.scrollY
        const targets = [
          now + dy,
          now + (box.top + box.height) - (capture.from.top + capture.from.height),
          maxY - capture.fromBottom,
          now + box.top - capture.from.top,
        ].map((y) => Math.round(Math.min(maxY, Math.max(0, y)) * window.devicePixelRatio) / window.devicePixelRatio)
        const pick = targets.find((y) => {
          window.scrollTo({ top: y, behavior: 'instant' })
          return !moved()
        })
        window.scrollTo({ top: pick ?? targets[0], behavior: 'instant' })
        // 纸高带小数，吸底的视图条可能还差零点几 px：按它差的再补一下滚动（补完更差就退回）。
        if (pick !== undefined) {
          const offBy = () => chrome.map((element, index) => element.getBoundingClientRect().top - capture.chromeTops[index])
          const worst = (list: number[]) => Math.max(0, ...list.map(Math.abs))
          const before = offBy()
          const shift = before.find((value) => Math.abs(value) >= 0.05)
          if (shift !== undefined) {
            const dpr = window.devicePixelRatio || 1
            window.scrollTo({ top: Math.round((pick + shift) * dpr) / dpr, behavior: 'instant' })
            if (worst(offBy()) >= worst(before)) window.scrollTo({ top: pick, behavior: 'instant' })
          }
        }
      }
    }
    zoomReturnRef.current = { back: capture.fromZoom, scrollY: capture.scrollY, scrollLeft: capture.scrollLeft, landedY: window.scrollY, landedLeft: col.scrollLeft }
    setStructureFits(measureStructureFits())
    // 页轨的一面一面、视图条的「第 n 页」按落定的版面量：趁纸还没摆回旧位置先量（走位时不量，否则滚动已经变了、面还是旧比例的，页码会跳一下）。
    if (surfaceReady && nonMissingItems.length) {
      setRailFaces(measureRailFaces())
      setPaperCenterShift(measurePaperCenterShift())
      // 页轨的当前面也按落定版面、点下那帧就换（Fable 12-13 第二轮：原来落定那帧才换）。
      setActiveRailGroupId(measureActiveRailGroup())
    }

    const box = iframeEl.getBoundingClientRect()
    const to: Rect = { left: box.left, top: box.top, width: box.width, height: box.height }
    const from = capture.from
    // 选档：换缩放档一律走大位移档（Fable 12-13 第二轮：同一个键不该一会儿 550 一会儿 220）；看得见的内容几乎没挪（<0.5px）不演，
    // 超过一屏不走位（共享引擎的规矩，travelTiming 管）。
    zoomTravelHandleRef.current = null
    const distance = rigidTravelDistance(from, to)
    const timing = capture.instant || (Math.abs(from.left - to.left) < 0.5 && Math.abs(from.top - to.top) < 0.5 && Math.abs(from.width - to.width) < 0.5)
      ? null
      : travelTiming(distance, { atLeastLarge: true })
    if (!timing) {
      setZoomTravelling(false)
      setMeasureVersion((version) => version + 1)
      return
    }
    // 新露出来的页：改之前不在屏幕上、改之后在的，随纸一起走、同时淡入；改之前就在的一直不透明。走到一半又换档时还没淡完的，接着从眼下的透明度淡。
    const doc = iframeEl.contentDocument
    const fromUnit = from.width / iframeEl.offsetWidth
    const toUnit = to.width / iframeEl.offsetWidth
    const onScreen = (left: number, top: number, width: number, height: number) => left + width > 0 && left < window.innerWidth && top + height > 0 && top < window.innerHeight
    const fading: Array<{ element: HTMLElement; from: number }> = []
    doc?.querySelectorAll<HTMLElement>(ZOOM_FADE_UNIT).forEach((element, index) => {
      const r = element.getBoundingClientRect()
      const before = onScreen(from.left + r.left * fromUnit, from.top + r.top * fromUnit, r.width * fromUnit, r.height * fromUnit)
      const after = onScreen(to.left + r.left * toUnit, to.top + r.top * toUnit, r.width * toUnit, r.height * toUnit)
      const current = capture.opacity.get(index)
      if (!after) return
      if (current !== undefined && current < 1) fading.push({ element, from: current })
      else if (!before) fading.push({ element, from: 0 })
    })
    // 原来横着滚、现在不滚了：走位期间纸栏按原来的左右边裁（纸栏外原来就看不见的那截纸不一下冒出来），落定时撤。
    const clipX = capture.clipX && !col.classList.contains('is-wide') ? capture.clipX : null
    if (clipX) {
      const colBox = col.getBoundingClientRect()
      col.style.clipPath = `inset(-100000px ${colBox.right - Math.max(clipX.right, colBox.right)}px -100000px ${Math.min(clipX.left, colBox.left) - colBox.left}px)`
    }
    // 纸栏横着滚时，可滚宽度来自纸（变换会改它）：走位一开始纸按旧比例画，比落定窄，浏览器会把 scrollLeft 夹回去，
    // 第一帧纸就横跳（Fable 12-13 第二轮：A3 顶上 整页→100% 跳 102px）。走位期间让纸框撑住落定时的可滚宽度。
    // 撑的是纸栏里一个不占位的绝对定位空块（不是纸框：纸框变宽会改「纸比纸栏宽」的判断）。
    const widthHold = zoomWidthHoldRef.current
    const holdWidth = Boolean(widthHold) && col.classList.contains('is-wide') && col.scrollWidth > col.clientWidth
    if (holdWidth && widthHold) widthHold.style.width = `${col.scrollWidth}px`
    // 竖着同理：纸从大缩小时，按旧比例画的纸比落定高，会把文档撑高（滚动条滑块落定时再变一次、页面底部滚动越界）。
    // 走位期间纸框竖着按落定的高裁（横着不裁）：纸框外那截纸在页面最上、最下，走位时本来就不在屏幕上（页面底部换档以纸下边为定点）。
    sheet.style.overflowY = 'clip'
    setZoomTravelling(true)
    setZoomTravelMotion(`${timing.duration}ms ${timing.easing}`)
    const travel = playRigidTravel({
      element: iframeEl,
      from,
      to,
      timing,
      fadeIn: fading.length ? { items: fading, start: ZOOM_FADE_IN[0], end: ZOOM_FADE_IN[1] } : undefined,
      windows: iframeEl.contentWindow ? [iframeEl.contentWindow] : [],
      // 又点了视图条上的档或 + −：不算打断，requestZoom 从眼前的位置接着走。
      ignore: (event) => (event.type === 'pointerdown' && event.target instanceof Element && Boolean(event.target.closest('.eqb-view-dock')))
        || (event.type === 'keydown' && ['+', '=', '-'].includes((event as KeyboardEvent).key)),
      land: () => {
        if (clipX) col.style.clipPath = ''
        if (holdWidth && widthHold) widthHold.style.width = ''
        sheet.style.overflowY = ''
        if (zoomTravelHandleRef.current?.travel === travel) zoomTravelHandleRef.current = null
        setZoomTravelling(false)
        // 走位时量到的是半路上的位置：落定以后重新量选中框和页轨。
        setMeasureVersion((version) => version + 1)
      },
    })
    zoomTravelHandleRef.current = { travel }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, previewBoxWidth])

  function showOrderFailure(problem: OrderFailure, message: string) {
    orderFailureRef.current = problem
    setOrderFailToast(problem.uncertain ? null : { at: Date.now(), text: message, problem })
    setUnknownWrite(problem.uncertain)
    setSaveStatus('error')
    setSaveError(message)
    // 「重试」只放在底部那条常驻提示上（顶栏下只留原因），一处一个键；结果待核实时才在顶栏下挂「核实保存结果」。
    setSaveAction(problem.uncertain ? { label: '核实保存结果', run: () => void retryOrder(problem) } : null)
  }

  async function retryOrder(problem: OrderFailure) {
    const confirmed = confirmedDraftRef.current
    if (!confirmed || !isCurrentDraft() || orderFailureRef.current !== problem) return
    if (problem.uncertain) {
      const latest = await fetchDraftPaper(confirmed.id).catch(() => null)
      if (!latest || !isCurrentDraft() || orderFailureRef.current !== problem) return
      acceptDraft(latest)
      setUnknownWrite(false)
      const fingerprint = draftEditFingerprint(latest)
      if (fingerprint !== problem.baseline && fingerprint !== problem.attempted) {
        orderFailureRef.current = null
    setOrderFailToast(null)
        setSaveAction(null)
        setSaveError('草稿卷已变动，已显示当前顺序。')
        return
      }
      if (latest.items.length === problem.desiredIds.length
        && latest.items.every((item, index) => item.id === problem.desiredIds[index])) {
        orderFailureRef.current = null
    setOrderFailToast(null)
        setSaveAction(null)
        setSaveError('')
        setSaveStatus('saved')
        return
      }
      showOrderFailure({ ...problem, baseline: fingerprint, uncertain: false }, '排序尚未保存，可以重试。')
      return
    }
    if (layoutOwnerRef.current || draftEditFingerprint(confirmed) !== problem.baseline) return
    queueOrder(mergeOrder(confirmed.items, problem.desiredIds))
  }

  // flip=false：键盘挪的，目录里的行直接到位（有用才动）。
  // 手感（BUB-467）：别的改动（移除、换篇……）在路上时也收下，记成想要的顺序，等它落库再按 mergeOrder 套上去发。
  function queueOrder(items: DraftPaperItem[], flip = true) {
    if (!isCurrentDraft() || writeUncertainRef.current) return false
    clearReplaceUndo()
    orderFailureRef.current = null
    setOrderFailToast(null)
    setSaveAction(null)
    setSaveError('')
    setSaveStatus('saving')
    if (flip) railFlip.arm()
    updateOptimisticOrder(items)
    pendingOrderRef.current = items.map(item => item.id)
    if (!layoutOwnerRef.current) void withLayoutSave(drainOrder, 'order')
    return true
  }

  async function drainOrder() {
    while (isCurrentDraft() && pendingOrderRef.current) {
      const desiredIds = pendingOrderRef.current
      pendingOrderRef.current = null
      const confirmed = confirmedDraftRef.current
      if (!confirmed) return
      const desired = mergeOrder(confirmed.items, desiredIds)
      const baseline = draftEditFingerprint(confirmed)
      const attempted = draftEditFingerprint({ ...confirmed, items: desired })
      if (baseline === attempted) continue
      try {
        const next = await updateDraftPaper(confirmed.id, {
          expectedFingerprint: baseline,
          items: desired.map(({ id, pageBreakBefore }) => ({ id, pageBreakBefore })),
        })
        if (!acceptDraft(next)) return
      } catch (error) {
        const unknown = isUncertainDraftWrite(error)
        const conflict = error instanceof ApiError && error.status === 409
        if (!isCurrentDraft() && !unknown) return
        const latest = unknown || conflict ? await fetchDraftPaper(confirmed.id).catch(() => null) : confirmed
        if (!isCurrentDraft()) {
          if (latest) onDraftChanged?.(latest)
          return
        }
        const observed = latest ? draftEditFingerprint(latest) : null
        if (latest && latest !== confirmed) acceptDraft(latest)
        if (observed === attempted) continue
        const lastIntent = pendingOrderRef.current ?? desiredIds
        pendingOrderRef.current = null
        railFlip.arm()
        updateOptimisticOrder(null)
        if (observed && (observed !== baseline || conflict)) {
          setSaveStatus('error')
          setSaveError('草稿卷已变动，未提交这次排序。')
          return
        }
        showOrderFailure(
          { desiredIds: lastIntent, baseline, attempted, uncertain: (unknown || conflict) && !latest },
          (unknown || conflict) && !latest ? '排序结果待核实，暂时显示上次确认的顺序。' : rolledBackLine(error),
        )
        return
      }
    }
    if (!isCurrentDraft()) return
    updateOptimisticOrder(null)
    setSaveStatus('saved')
  }

  function beginDraftEdit() {
    clearReplaceUndo()
    orderFailureRef.current = null
    setOrderFailToast(null)
    setSaveAction(null)
    setSaveStatus('saving')
    setSaveError('')
  }

  function updateTitle(nextTitle: string) {
    if (!draftPaper || !isCurrentDraft() || writeUncertainRef.current) return
    const id = draftPaper.id
    clearReplaceUndo()
    setTitleDraft(nextTitle)
    if (titleSaveTimerRef.current) window.clearTimeout(titleSaveTimerRef.current)
    setSaveStatus('saving')
    titleSaveTimerRef.current = window.setTimeout(() => {
      void saveDraftFields(id, { title: nextTitle })
    }, 450)
  }

  function saveStudentLabel(nextValue: string) {
    if (!draftPaper || !isCurrentDraft() || writeUncertainRef.current) return
    const trimmed = nextValue.trim()
    if ((confirmedDraftRef.current?.studentLabel || '') === trimmed) return
    clearReplaceUndo()
    return saveDraftFields(draftPaper.id, { studentLabel: trimmed })
  }

  function saveDraftFields(id: string, input: Parameters<typeof updateDraftPaper>[1]) {
    return enqueueDraftWrite(id, async () => {
      if (writeUncertainRef.current) return
      beginDraftEdit()
      try {
        const next = await updateDraftPaper(id, input)
        onDraftChanged?.(next)
        if (!isCurrentDraft()) return
        acceptDraft(next, false)
        if (input.title !== undefined) {
          setTitleDraft((value) => value === input.title ? next.title : value)
        }
        if (input.studentLabel !== undefined) {
          setStudentLabelDraft(value => value.trim() === input.studentLabel ? next.studentLabel || '' : value)
        }
        setSaveStatus('saved')
      } catch (error) {
        if (!isCurrentDraft()) return
        setSaveStatus('error')
        const operation = input.title !== undefined ? '保存标题'
          : input.studentLabel !== undefined ? '保存学生' : '切换打印形态'
        setSaveError(saveFailureLine(operation, error))
      }
    })
  }

  function setPrintForm(nextForm: DraftPrintForm) {
    if (!draftPaper || !isCurrentDraft() || shownPrintForm === nextForm || writeUncertainRef.current) return
    // 上一次切换的走位还没演完：先到终态（连点只演最后一次）。
    finishFormFlipRef.current?.()
    clearReplaceUndo()
    // 换纸型回到「适合页宽」：缩放按眼前那一页的纸型算，新纸型的页换上那一拍就是适合页宽。只演换纸型的走位：
    // 缩放档的走位还在演就先到终态，这一次换档不另演。
    zoomTravelHandleRef.current?.travel.finish()
    zoomTravelRef.current = null
    zoomReturnRef.current = null
    setZoom('fit')
    // 备用框已经按新纸型载好：这一次渲染就换上它（下面渲染时调整 previewFrames 那段认出来），走位同一帧开演。
    const frames = previewFramesRef.current
    const spare = frames.spare
    const spareDoc = spareRef.current?.contentDocument
    if (spare && frames.shown && spareReadyRef.current === spare.id && spare.a3 === (nextForm === 'a3') && spareDoc) {
      armFormFlip(spare.a3)
      const height = spareDoc.documentElement?.scrollHeight || spareDoc.body?.scrollHeight
      if (height) setNativeContentHeight(height)
      swappedFrameRef.current = spare.id
    }
    // 乐观更新：点下的同一刻按新纸型在本地拼版（A3 拼版不需要服务器），保存在后台排队。
    setSpareRest(true)
    setPendingPrintForm(nextForm)
    const id = draftPaper.id
    return enqueueDraftWrite(id, async () => {
      if (writeUncertainRef.current) {
        if (pendingPrintFormRef.current === nextForm) setPendingPrintForm(null)
        return
      }
      beginDraftEdit()
      try {
        const next = await updateDraftPaper(id, { printForm: nextForm })
        onDraftChanged?.(next)
        if (!isCurrentDraft()) return
        acceptDraft(next, false)
        setSaveStatus('saved')
        if (pendingPrintFormRef.current === nextForm) setPendingPrintForm(null)
      } catch (error) {
        if (!isCurrentDraft()) return
        setSaveStatus('error')
        setSaveError(saveFailureLine(`换成 ${nextForm === 'a3' ? 'A3' : 'A4'}`, error))
        // 没存上：换回去（只在这次还是最后一次点的时候），底部提示说为什么。
        if (pendingPrintFormRef.current === nextForm) {
          setPendingPrintForm(null)
          setFormFailToast({ text: saveFailureLine(`换成 ${nextForm === 'a3' ? 'A3' : 'A4'}`, error), at: Date.now() })
        }
      }
    })
  }

  function armFormFlip(toA3: boolean) {
    const flip = captureFormFlip(toA3)
    formFlipRef.current = flip
    // A3 换回 A4：A4 的框窄，两半上的页从框外飞进来；这一程框两边临时放宽到盖住对折纸。
    if (flip && !flip.toA3 && flip.rects.length) {
      const span = Math.max(...flip.rects.map((rect) => rect.left + rect.width)) - Math.min(...flip.rects.map((rect) => rect.left))
      setFormFlipWiden(Math.max(0, Math.ceil(span / 2 / scaleFor(false) - 794 / 2 + PREVIEW_SHADOW_GUTTER_PX)))
    }
  }

  // 换纸型那一刻量旧框：每页的屏幕位置，视线定点（视口上三分之一处）落在哪一页、页内多高。
  // A3 两半并排时两页都盖住定点，取左边那页（先读的那页）。
  function captureFormFlip(toA3: boolean) {
    const iframeEl = iframeRef.current
    if (!iframeEl?.contentDocument) return null
    const rects = framePageRects(iframeEl)
    const focalY = Math.max(DESK_STICKY_TOP + 44 + 24, Math.round(window.innerHeight / 3))
    let focal: { page: number; frac: number; y: number } | null = null
    let best = Infinity
    rects.forEach((rect, page) => {
      const distance = focalY < rect.top ? rect.top - focalY : focalY > rect.top + rect.height ? focalY - rect.top - rect.height : 0
      if (distance < best) {
        best = distance
        focal = { page, frac: (focalY - rect.top) / rect.height, y: focalY }
      }
    })
    const back = formReturnRef.current
    const restoreScrollY = back && back.a3 === toA3 && Math.abs(window.scrollY - back.landed) <= 1 ? back.scrollY : null
    return { toA3, rects, focal, scrollY: window.scrollY, restoreScrollY }
  }

  function startFormFlip(iframeEl: HTMLIFrameElement, from: ScreenRect[], leadIndex: number | null, toA3: boolean) {
    finishFormFlipRef.current?.()
    const skip = () => {
      // 不走位：旧框整个盖在上面淡走（见调用处），这里只收尾；预画时每页挂的合成层也撤掉。
      for (const page of iframeEl.contentDocument?.querySelectorAll<HTMLElement>('.preview-page') ?? []) page.style.willChange = ''
      setFormFlipWiden(0)
      setMeasureVersion((version) => version + 1)
      return false
    }
    if (prefersReducedMotion()) return skip()
    const travel = readMotionRole('--motion-travel-large')
    const stateRole = readMotionRole('--motion-state')
    if (!travel || !stateRole) return skip()
    const state = `${stateRole.duration}ms ${stateRole.easing}`
    const finish = playFormFlip(iframeEl, from, leadIndex, { travel, state, toA3 }, () => {
      setFormFlipping(false)
      // 走位时量到的是半路上的位置：落定以后重新量选中框和页轨。
      setMeasureVersion((version) => version + 1)
    }, () => {
      // 收尾（下一次交互时）：A3→A4 临时放宽的框收回。
      if (finishFormFlipRef.current === finish) finishFormFlipRef.current = null
      setFormFlipWiden(0)
    })
    if (!finish) return skip()
    finishFormFlipRef.current = finish
    setFormFlipping(true)
    return true
  }

  function clearReplaceUndo() {
    setReplaceUndoSnapshot(null)
  }

  // ——撤销重做（BUB-467）——
  function recordHistory(step: DraftHistoryStep) {
    if (replayingHistoryRef.current) return
    history.record(step)
    // 手机上顶栏没有撤销键、「卷面」标签里看不到结构栏：每记一步底部出一条「已下移 阅读 B · 撤销」
    // （Fable 给手机端定的条件，12-10）。移除有自己那条「题组已移出 · 撤销」，不重复。
    if (step.kind !== 'remove' && window.matchMedia('(max-width: 640px)').matches) {
      setStepToast({ text: `已${step.label}`, at: Date.now() })
    }
  }
  // 撤销 / 重做、排版失败退回时调的那些函数照常改卷子，但不再记步。
  function withoutHistory<T>(run: () => T): T {
    const was = replayingHistoryRef.current
    replayingHistoryRef.current = true
    try {
      return run()
    } finally {
      replayingHistoryRef.current = was
    }
  }
  // 撤销 / 重做一步：拿出这一步，按反向（或正向）意图走现有的排序、移除、恢复、换篇。
  // 这一下没能发出去（比如另一次移除还在路上、那一组已经不在了），这一步放回原来的栈，栈和卷面仍然对得上。
  function runHistory(direction: 'undo' | 'redo') {
    if (!draftPaper || !isCurrentDraft() || writeUncertainRef.current) return
    const step = direction === 'undo' ? history.undo() : history.redo()
    if (!step) return
    const started = withoutHistory(() => applyIntent(direction === 'undo' ? inverse(step) : forward(step), step, direction))
    if (!started) {
      history.restore(direction, step)
      setHistoryNote({ text: `${direction === 'undo' ? '撤销' : '重做'}这一步现在做不了，稍后再试`, at: Date.now() })
      return
    }
    setHistoryNote({ text: announce(direction, step), at: Date.now() })
  }

  function applyIntent(intent: DraftIntent, step: DraftHistoryStep, direction: 'undo' | 'redo'): boolean {
    const items = liveOrder()
    if (!items) return false
    const byKey = (key: string) => items.find((item) => item.groupId === key) ?? null
    if (intent.kind === 'layout') return applyLayout(items, intent.to)
    if (intent.kind === 'remove') {
      const item = byKey(intent.key)
      if (!item || !canStartLayoutEdit()) return false
      void deleteItem(item, { toast: false })
      return true
    }
    if (intent.kind === 'restore') {
      // 撤销刚才的移除、提示条还开着：走提示条那条路（只放回最近那一组），提示条和栈一起变。
      if (direction === 'undo' && step.kind === 'remove' && removedItem?.groupId === intent.key && removedItem.generation === draftGeneration) {
        return Boolean(undoDelete(false, true))
      }
      if (byKey(intent.key) || !canStartLayoutEdit()) return false
      void restoreGroup(intent.key, intent.orderIndex, intent.pageBreakBefore)
      return true
    }
    // 换篇：撤销刚换的那一篇、「撤销替换」提示还在时，走它那条路（带编辑指纹，卷子被别处改过就不撤）。
    const item = byKey(intent.fromKey)
    if (!item || byKey(intent.toKey) || !canStartLayoutEdit()) return false
    const snapshot = replaceUndoSnapshot
    if (direction === 'undo' && snapshot && snapshot.addedItemId === item.id && snapshot.originalGroupId === intent.toKey) {
      void withLayoutSave(() => replaceItem(snapshot.addedItemId, snapshot.originalGroupId, snapshot.fingerprint))
      return true
    }
    setSelectedGroupId((current) => (current === intent.fromKey ? intent.toKey : current))
    void withLayoutSave(() => replaceItem(item.id, intent.toKey, undefined, { quiet: true }))
    return true
  }

  // 套一个整卷的键序和分页：顺序变了走排序队列（连按也合并成一次请求）；只差前置分页时开关那一组。
  // 栈里记的组和眼前的对不上（中间有别处改过）：对得上的照记的排，对不上的留在原位。
  function applyLayout(items: DraftPaperItem[], to: readonly LayoutEntry[]): boolean {
    const byKey = new Map(items.map((item) => [item.groupId, item]))
    const wantedIds = to.flatMap((entry) => byKey.get(entry.key)?.id ?? [])
    const reordered = mergeOrder(items, wantedIds)
    const breakOf = new Map(to.map((entry) => [entry.key, entry.pageBreakBefore]))
    const flips = reordered.filter((item) => breakOf.has(item.groupId) && breakOf.get(item.groupId) !== item.pageBreakBefore)
    const orderChanged = reordered.some((item, index) => item.id !== items[index].id)
    if (!orderChanged && flips.length === 0) return false
    if (orderChanged && !queueOrder(reordered)) return false
    for (const item of flips) void togglePageBreak(item, !item.pageBreakBefore)
    return true
  }

  // 把一组放回卷上第 orderIndex 个（撤销移除、重做加题），提示条不在的时候用。左栏先放回，服务器回话再定。
  function restoreGroup(groupId: string, orderIndex: number, pageBreakBefore: boolean) {
    if (!draftPaper) return
    const draftId = draftPaper.id
    const placeholder = questionGroupById.get(groupId)
    const restoring: DraftPaperItem | null = placeholder ? {
      id: `restoring-${groupId}`, draftPaperId: draftId, groupId, sourcePaperId: '', orderIndex, pageBreakBefore,
      printReady: true, printUnavailableReason: null, questionGroup: placeholder, groupMissing: false, createdAt: '', updatedAt: '',
    } : null
    railFlip.arm()
    if (restoring) setOptimisticRestore(restoring)
    setSelectedGroupId(groupId)
    return withLayoutSave(async () => {
      if (!isCurrentDraft()) return
      beginDraftEdit()
      try {
        const next = await restoreDraftPaperItem(draftId, { groupId, orderIndex, pageBreakBefore })
        if (!acceptDraft(next)) return
        setSaveStatus('saved')
      } catch (error) {
        if (!isCurrentDraft()) return
        railFlip.arm()
        setSaveStatus('error')
        setSaveError(saveFailureLine('放回题组', error))
      }
    }).finally(() => {
      setOptimisticRestore((current) => (current === restoring ? null : current))
    })
  }

  // 右栏「加题」的加入 / 撤回：加在这份卷最后，记一步撤销。撤回就是撤销这一步（栈顶正好是它时），否则移出它。
  async function addFromPanel(groupId: string): Promise<DraftAddReceipt> {
    const id = draftPaper?.id
    if (!id) throw new Error('Draft paper not found')
    let receipt: DraftAddReceipt | null = null
    let failed: unknown = null
    await withLayoutSave(async () => {
      if (!isCurrentDraft()) return
      beginDraftEdit()
      try {
        const next = await addGroupToDraftPaper(id, groupId)
        if (!acceptDraft(next)) return
        recordAdded(next, groupId)
        setSaveStatus('saved')
        receipt = { groupId, draftPaperId: next.id, itemId: next.items.find((entry) => entry.groupId === groupId)?.id ?? null }
      } catch (error) {
        // 加入键自己说哪里没成功；顶栏不再报一遍。
        failed = error
        if (isCurrentDraft()) setSaveStatus('idle')
      }
    })
    if (failed) throw failed
    if (!receipt) throw new Error('加入草稿卷没成功')
    return receipt
  }
  async function undoPanelAdd(receipt: DraftAddReceipt) {
    const top = history.peekUndo()
    if (top?.kind === 'add' && top.key === receipt.groupId) {
      runHistory('undo')
      return
    }
    const item = liveOrder()?.find((entry) => entry.groupId === receipt.groupId)
    if (item) await deleteItem(item, { toast: false })
  }
  const panelAddActions: DraftAddActions = {
    add: addFromPanel,
    undo: undoPanelAdd,
    // 加题面板里的「已加入」：卷面滚到这一组并选中（本来就在这份卷上）。
    openDraft: (_draftId, groupId) => pickGroupFromRail(groupId),
    draftHref: () => window.location.href,
  }

  // 加进来一组（换篇抽屉的「加入」、加题面板）：记一步「加入」，撤销就是移出它。
  function recordAdded(next: DraftPaper, groupId: string) {
    const at = next.items.findIndex((entry) => entry.groupId === groupId)
    if (at < 0) return
    history.record({ kind: 'add', label: `加入 ${historyName(next.items, next.items[at])}`, key: groupId, orderIndex: at + 1, pageBreakBefore: next.items[at].pageBreakBefore })
  }

  // 老师眼前的顺序（结构栏、操作带都按它）：确认的题组表套上排队中的顺序，去掉正在删的、加上正在撤销回来的。
  // 连按时每一下都接在这一份上，不接在服务器还没回话的旧顺序上（BUB-467「按下的不丢」）。
  function liveOrder(): DraftPaperItem[] | null {
    const confirmed = confirmedDraftRef.current?.items
    if (!confirmed) return null
    const queued = optimisticOrderRef.current
    const base = queued ? mergeOrder(confirmed, queued.map((item) => item.id)) : confirmed
    const pending = pendingRemovalRef.current
    const hidden = pending && !pending.undoRequested ? pending.item.id : null
    return withRestoredItem(hidden ? base.filter((item) => item.id !== hidden) : base, optimisticRestoreRef.current)
  }

  // 撤销栈里的名字：「下移 阅读 B」。和操作带同一个来源（draftItemLabel）。
  function historyName(items: readonly DraftPaperItem[], item: DraftPaperItem) {
    return draftItemLabel(items as DraftPaperItem[], item)
  }

  // 排一个新顺序并记一步撤销。scroll=false：从结构栏里挪的，卷面不跟着滚（方案「结构栏里移动卷面不自动滚」）；
  // animate=false：键盘挪的，没有动画（DESIGN §5「有用才动」）。
  function commitOrder(items: DraftPaperItem[], next: DraftPaperItem[], label: string, focusGroupId: string | null, animate: boolean, scroll: boolean) {
    if (!queueOrder(next, animate)) return false
    recordHistory({ kind: 'layout', label, before: layoutOf(items), after: layoutOf(next) })
    if (focusGroupId && scroll) planLanding(focusGroupId, animate)
    return true
  }

  // animate=false：键盘（Alt+↑↓）挪的，落地不滚动画（DESIGN §5「有用才动」）。from='structure'：结构栏里挪的，卷面不滚。
  function moveItem(itemId: string, direction: -1 | 1, animate = true, from: 'band' | 'structure' = 'band') {
    const items = liveOrder()
    if (!items) return false
    const next = reorderItems(items, itemId, direction)
    const item = items.find((entry) => entry.id === itemId)
    if (next === items || !item) return false
    return commitOrder(items, next, `${direction < 0 ? '上移' : '下移'} ${historyName(items, item)}`, item.groupId, animate, from === 'band')
  }

  // 结构栏里拖动或 Alt+↑↓（Sortable）：挪到第 toIndex 位。卷面不跟着滚；键盘挪的没有动画。
  function moveItemToIndex(itemId: string, toIndex: number, via: SortableVia) {
    const items = liveOrder()
    if (!items) return
    const from = items.findIndex((item) => item.id === itemId)
    if (from < 0 || toIndex < 0 || toIndex >= items.length || from === toIndex) return
    const next = [...items]
    const [moved] = next.splice(from, 1)
    next.splice(toIndex, 0, moved)
    commitOrder(items, renumberItems(next), `移动 ${historyName(items, moved)}`, moved.groupId, via === 'pointer', false)
  }

  // 按题型排（操作带空闲时）：照新高考卷的大题顺序，同题型保持现在的先后；一步，可撤销。
  function sortByType() {
    const items = liveOrder()
    if (!items) return false
    const sorted = sortByTypeOrder(items, (item) => typeRank(item.questionGroup?.groupType))
    if (sorted.every((item, index) => item.id === items[index].id)) {
      setHistoryNote({ text: '已经是按题型排的顺序', at: Date.now() })
      return false
    }
    return commitOrder(items, renumberItems(sorted), '按题型排', null, true, false)
  }

  // 走查卡点 2：分页、删、撤销删、换篇、撤销换篇、加入这六处都套一层
  // withLayoutSave，等服务器回话期间卷面先盖上「正在重排」。
  function togglePageBreak(item: DraftPaperItem, nextValue: boolean) {
    if (!replayingHistoryRef.current && queueEditIfBusy({ kind: 'page-break', groupId: item.groupId, value: nextValue })) return
    if (!canStartLayoutEdit()) return
    const items = liveOrder()
    if (items && !replayingHistoryRef.current) {
      const after = items.map((entry) => (entry.id === item.id ? { ...entry, pageBreakBefore: nextValue } : entry))
      recordHistory({ kind: 'layout', label: `${nextValue ? '前置分页' : '取消前置分页'} ${historyName(items, item)}`, before: layoutOf(items), after: layoutOf(after) })
    }
    return withLayoutSave(() => togglePageBreakNow(item, nextValue))
  }

  async function togglePageBreakNow(item: DraftPaperItem, nextValue: boolean) {
    if (!draftPaper || !isCurrentDraft()) return
    beginDraftEdit()
    try {
      const next = await patchDraftPaperItem(draftPaper.id, item.id, { pageBreakBefore: nextValue })
      if (!acceptDraft(next)) return
      setSaveStatus('saved')
    } catch (error) {
      if (!isCurrentDraft()) return
      setSaveStatus('error')
      setSaveError(saveFailureLine('更新分页设置', error))
    }
  }

  // 和 withLayoutSave 的闸门一致：另一次删、撤销、换篇在路上时不接；排序在路上时可以接。
  function canStartLayoutEdit() {
    return Boolean(draftPaper) && isCurrentDraft() && !writeUncertainRef.current && layoutOwnerRef.current !== 'edit'
  }

  // 只是因为上一笔改动还在路上才做不了：排进队，返回 true（调用方就此返回）。
  function queueEditIfBusy(edit: (typeof queuedEditsRef.current)[number]) {
    if (!draftPaper || !isCurrentDraft() || writeUncertainRef.current || layoutOwnerRef.current !== 'edit') return false
    queuedEditsRef.current.push(edit)
    setQueuedEdits([...queuedEditsRef.current])
    return true
  }

  // toast=false：撤销「加题」、重做「移除」时走这里，不出「已移除 · 撤销」提示（那是撤销栈自己在走，提示条和栈是同一件事）。
  function deleteItem(item: DraftPaperItem, { toast = true }: { toast?: boolean } = {}) {
    if (!canStartLayoutEdit()) return
    // 撤销栈（BUB-467）：记移出前在眼前顺序里的位置，撤销时放回这里。
    const shown = liveOrder()
    const at = shown ? shown.findIndex((entry) => entry.id === item.id) : -1
    if (shown && at >= 0) recordHistory({
      kind: 'remove', label: `移除 ${historyName(shown, item)}`, key: item.groupId, orderIndex: at + 1, pageBreakBefore: item.pageBreakBefore,
    })
    // 草稿卷提速第 2 步 (BUB-362)：左栏马上拿掉这一组，「撤销」提示马上出来；服务器回话以后再定。
    railFlip.arm()
    clearReplaceUndo()
    const intent: RemovalIntent = { undo: false, toast }
    // 上一次移出的提示还开着：它并进这一次，「撤销」一起放回。
    if (toast && removedItem && removedItem.generation === draftGeneration && removedItem.item.id !== item.id) {
      const earlier = removedItem
      intent.folded = earlier
      setRemovedEarlier((list) => [...list, earlier])
    }
    setPendingRemoval({ generation: draftGeneration, item, undoRequested: false, intent })
    // 排序还在保存时，这次删要排在它后面才发出去：左栏照样马上拿掉，「撤销」等删真落库了再出。
    if (toast && layoutOwnerRef.current !== 'order') setRemovedItem({
      generation: draftGeneration,
      groupId: item.groupId,
      orderIndex: item.orderIndex,
      pageBreakBefore: item.pageBreakBefore,
      item,
    })
    return withLayoutSave(() => deleteItemNow(item, intent)).finally(() => {
      // 排队的写最后没有发出去（比如写入结果待核实）：左栏放回这一组，提示收起。
      if (pendingRemovalRef.current?.item.id !== item.id) return
      railFlip.arm()
      setPendingRemoval(null)
      // 这一组没删成：上一次移出的那组（并进来的）回到「撤销」提示上，前面的照旧留着。
      setRemovedItem(current => (current?.item.id === item.id ? intent.folded ?? null : current))
      if (intent.folded) setRemovedEarlier(list => list.filter(entry => entry !== intent.folded))
    })
  }

  async function deleteItemNow(item: DraftPaperItem, intent: RemovalIntent) {
    if (!draftPaper || !isCurrentDraft()) return
    beginDraftEdit()
    try {
      const result = await deleteDraftPaperItem(draftPaper.id, item.id)
      const pending = pendingRemovalRef.current
      if (intent.undo) {
        // 删还没回来就点了撤销（之后切到别的草稿卷也算）：删一回来马上恢复，中间不显示删掉的样子。
        const restored = await restoreAfterDelete(result.draftPaper, {
          groupId: result.removed.groupId,
          orderIndex: result.removed.orderIndex,
          pageBreakBefore: result.removed.pageBreakBefore,
        }, item, intent.restoreAfter)
        if (restored && intent.restoreAfter?.length) await restoreEarlierNow(intent.restoreAfter)
        return
      }
      if (!acceptDraft(result.draftPaper)) return
      if (pending?.item.id === item.id) setPendingRemoval(null)
      if (intent.toast !== false) setRemovedItem(current => {
        const next = {
          generation: draftGeneration,
          groupId: result.removed.groupId,
          orderIndex: result.removed.orderIndex,
          pageBreakBefore: result.removed.pageBreakBefore,
          item,
        }
        // 提示已经在显示，内容一样就不换对象，免得提示重新计时。
        return current && current.generation === next.generation && current.groupId === next.groupId
          && current.orderIndex === next.orderIndex && current.pageBreakBefore === next.pageBreakBefore ? current : next
      })
      setSaveStatus('saved')
    } catch (error) {
      if (pendingFocusRef.current?.kind === 'remove') pendingFocusRef.current = null
      if (!isCurrentDraft()) return
      const undoRequested = intent.undo
      const earlier = intent.restoreAfter ?? []
      // 删没成功：这一组放回左栏，「撤销」提示收起。
      railFlip.arm()
      if (pendingRemovalRef.current?.item.id === item.id) setPendingRemoval(null)
      // 这一组没删成：上一次移出的那组（并进来的）回到「撤销」提示上，前面的照旧留着。
      setRemovedItem(current => (current?.item.id === item.id ? intent.folded ?? null : current))
      if (intent.folded) setRemovedEarlier(list => list.filter(entry => entry !== intent.folded))
      // 那一组本来就不在卷里了（比如在别处移出过）：等于已经移出，按服务器现状刷新，不报错，也没有可撤销的。
      if (isDraftItemAlreadyGone(error)) {
        const latest = await fetchDraftPaper(draftPaper.id).catch(() => null)
        if (!isCurrentDraft()) return
        if (latest) {
          acceptDraft(latest)
          setSaveStatus('saved')
          if (undoRequested && earlier.length) await restoreEarlierNow(earlier)
          return
        }
      }
      // 删没成功、老师又已经点了撤销：服务器明确拒绝时，结果正是老师要的（这一组还在），不报错；
      // 连删的前面几组照样放回去。
      if (undoRequested && !isUncertainDraftWrite(error)) {
        setSaveStatus('saved')
        if (earlier.length) await restoreEarlierNow(earlier)
        return
      }
      // 删的结果说不准（超时、断线）：按服务器现状显示；这一组真被删了，就把「撤销」提示给回来。
      if (undoRequested) {
        const latest = await fetchDraftPaper(draftPaper.id).catch(() => null)
        if (!isCurrentDraft()) return
        if (latest) {
          acceptDraft(latest)
          if (latest.items.some(entry => entry.groupId === item.groupId)) {
            setSaveStatus('saved')
            if (earlier.length) await restoreEarlierNow(earlier)
            return
          }
          setRemovedItem({ generation: draftGeneration, groupId: item.groupId, orderIndex: item.orderIndex,
            pageBreakBefore: item.pageBreakBefore, item })
          setRemovedEarlier(earlier)
          setSaveStatus('error')
          setSaveError('这一组已经移出，撤销没来得及完成，可以再点「撤销」。')
          return
        }
      }
      // 连删的前面几组还在卷外：最近那一组顶到「撤销」提示上，其余跟着。
      if (undoRequested && earlier.length) {
        setRemovedItem(earlier[earlier.length - 1])
        setRemovedEarlier(earlier.slice(0, -1))
      }
      setSaveStatus('error')
      setSaveError(saveFailureLine('删除题组', error))
    }
  }

  // 删已经落库、要撤销：服务器把它插回原位。左栏已经先显示了它，这里只等结果。
  async function restoreAfterDelete(
    afterDelete: DraftPaper | null,
    removed: { groupId: string; orderIndex: number; pageBreakBefore: boolean },
    item: DraftPaperItem,
    earlier: RemovedDraftItem[] = [],
  ): Promise<boolean> {
    if (!draftPaper) return false
    try {
      const next = await restoreDraftPaperItem(draftPaper.id, removed)
      // 返回值只说「服务器放回去了没有」：换了草稿卷也算放回去了，后面连删的几组照样要放回原卷。
      if (!isCurrentDraft()) {
        onDraftChanged?.(next)
        return true
      }
      acceptDraft(next)
      setPendingRemoval(null)
      setOptimisticRestore(null)
      setRemovedItem(null)
      setSaveStatus('saved')
      return true
    } catch (error) {
      if (!isCurrentDraft()) return false
      railFlip.arm()
      if (afterDelete) acceptDraft(afterDelete)
      setPendingRemoval(null)
      setOptimisticRestore(null)
      // 「撤销」提示给回来，可以再点一次；连删的前面几组也一起留着。
      setRemovedItem({ generation: draftGeneration, ...removed, item })
      setRemovedEarlier(earlier)
      setSaveStatus('error')
      setSaveError(saveFailureLine('撤销删除', error))
      return false
    }
  }

  function planUndoFocus(groupId: string) {
    // 撤销以后焦点回到被撤回那一组的「更多题组操作」；那一组没有工具条（比如题库里已经没了）时回到它在左栏的「移除」，
    // 再没有就落到左栏「卷面目录」。
    const fromElement = document.activeElement instanceof HTMLElement ? document.activeElement : null
    pendingFocusRef.current = {
      kind: 'undo',
      generation: draftGeneration,
      find: () => groupMenuTrigger(groupId) ?? railRemoveTrigger(groupId),
      from: fromElement,
      placed: null,
      waitForGroupId: groupId,
    }
  }

  // animate=false：⌘Z 撤销的，落地不滚动画、不闪。
  // onlyLatest：撤销栈一步一步撤（⌘Z、顶栏撤销键）时只放回最近移出的那一组，提示条上剩下的几组留着；
  // 点提示条上的「撤销」照旧一次全部放回（Owner 2026-12-06），撤销栈里对应的几步一起挪到重做栈。
  function undoDelete(animate = true, onlyLatest = false) {
    if (!draftPaper || !isCurrentDraft() || !removedItem || removedItem.generation !== draftGeneration) return false
    if (!replayingHistoryRef.current) {
      const keys = [removedItem, ...removedEarlier].filter((entry) => entry.generation === draftGeneration).map((entry) => entry.groupId)
      history.takeRemovals(keys)
    }
    const pending = pendingRemovalRef.current
    // 撤销后选中被撤回的那一组（它回到卷上才算选中，见 selectedGroupId）。
    setSelectedGroupId(removedItem.groupId)
    // 被撤回的那一组回到卷上：位置变了，第二拍滚过去、闪一下。
    planLanding(removedItem.groupId, animate)
    const allEarlier = removedEarlier.filter((entry) => entry.generation === draftGeneration)
    const earlier = onlyLatest ? [] : allEarlier
    // 只放回最近一组：提示条接着显示前面移出的那几组。
    const keepOnToast = onlyLatest ? allEarlier : []
    if (pending && pending.item.id === removedItem.item.id && !pending.undoRequested) {
      // 删还在路上：这一组先回到左栏，删一回来就接着恢复（见 deleteItemNow）。
      planUndoFocus(removedItem.groupId)
      railFlip.arm()
      pending.intent.undo = true
      pending.intent.restoreAfter = earlier
      setRemovedEarlier(keepOnToast.slice(0, -1))
      setPendingRemoval({ ...pending, undoRequested: true })
      setRemovedItem(keepOnToast.at(-1) ?? null)
      return true
    }
    if (pending || !canStartLayoutEdit()) return false
    const snapshot = removedItem
    const restoring = { ...snapshot.item, orderIndex: snapshot.orderIndex, pageBreakBefore: snapshot.pageBreakBefore }
    planUndoFocus(snapshot.groupId)
    railFlip.arm()
    setOptimisticRestore(restoring)
    setRemovedItem(keepOnToast.at(-1) ?? null)
    setRemovedEarlier(keepOnToast.slice(0, -1))
    return withLayoutSave(async () => {
      const restored = await undoDeleteNow(snapshot)
      if (restored && earlier.length) await restoreEarlierNow(earlier)
      // 最后一组没放回去：「撤销」提示回来了（undoDeleteNow），前面几组也跟着留在里面。
      else if (!restored && earlier.length && isCurrentDraft()) setRemovedEarlier(earlier)
    }).finally(() => {
      setOptimisticRestore(current => (current === restoring ? null : current))
    }).then(() => true)
  }

  // 连删几组后一起撤销：最后移出的那一组已经放回，这里把前面几组按倒序放回（后删的先放，
  // 每一组记的是它被移出时的位置，倒着放回去正好是原来的顺序）。中途没成功就停下报错，已经放回的留着。
  async function restoreEarlierNow(earlier: RemovedDraftItem[]) {
    if (!draftPaper) return
    let latest: DraftPaper | null = null
    let left = [...earlier]
    try {
      // 换了草稿卷也接着放完：这几组属于原来那份卷，只是不再改界面，最后把原卷的新样子交出去。
      const draftId = draftPaper.id
      while (left.length > 0) {
        const { groupId, orderIndex, pageBreakBefore } = left[left.length - 1]
        latest = await restoreDraftPaperItem(draftId, { groupId, orderIndex, pageBreakBefore })
        left = left.slice(0, -1)
      }
      if (!isCurrentDraft()) {
        if (latest) onDraftChanged?.(latest)
        return
      }
      if (latest) acceptDraft(latest)
      setSaveStatus('saved')
    } catch (error) {
      if (!isCurrentDraft()) {
        if (latest) onDraftChanged?.(latest)
        return
      }
      if (latest) acceptDraft(latest)
      // 还没放回的几组留在「撤销」提示里，可以再点一次。
      setRemovedItem(left[left.length - 1])
      setRemovedEarlier(left.slice(0, -1))
      setSaveStatus('error')
      setSaveError(saveFailureLine('撤销删除', error))
    }
  }

  async function undoDeleteNow(snapshot: RemovedDraftItem): Promise<boolean> {
    if (!draftPaper || !isCurrentDraft() || snapshot.generation !== draftGeneration) {
      setOptimisticRestore(null)
      return false
    }
    beginDraftEdit()
    try {
      const { groupId, orderIndex, pageBreakBefore } = snapshot
      const next = await restoreDraftPaperItem(draftPaper.id, { groupId, orderIndex, pageBreakBefore })
      if (!isCurrentDraft()) {
        onDraftChanged?.(next)
        return true
      }
      acceptDraft(next)
      setOptimisticRestore(null)
      setSaveStatus('saved')
      return true
    } catch (error) {
      if (!isCurrentDraft()) return false
      // 没撤销成功：这一组从左栏再拿掉，「撤销」提示回来，可以再点一次。
      if (pendingFocusRef.current?.kind === 'undo') pendingFocusRef.current = null
      railFlip.arm()
      setOptimisticRestore(null)
      setRemovedItem(current => current ?? snapshot)
      setSaveStatus('error')
      setSaveError(saveFailureLine('撤销删除', error))
      return false
    }
  }

  // similar-workbench-swap (E7, plan.md "⇄ 入口"): opens/closes/retargets
  // the swap drawer. Clicking a DIFFERENT sticker's ⇄ while one is already
  // open re-targets straight to the new seed (no intermediate 收起) —
  // clicking the CURRENT seed's own ⇄ (or the drawer's 返回目录 button,
  // wired to the same handler below) collapses back to the directory.
  function loadSwapCandidates(groupId: string) {
    if (!isCurrentDraft()) return
    const requestId = ++swapCandidateRequestRef.current
    const current = () => isCurrentDraft() && requestId === swapCandidateRequestRef.current
    setSwapRequest({ status: 'loading' })
    fetchSimilarPassages(groupId)
      .then((data) => { if (current()) setSwapRequest({ status: 'ready', data }) })
      .catch((error) => { if (current()) setSwapRequest({ status: 'error', message: describeError('加载相似篇章', error) }) })
  }

  function handleSwapToggle(item: DraftPaperItem) {
    if (!isCurrentDraft()) return
    if (swapSeedItemId === item.id) {
      handleSwapCollapse()
      return
    }
    setSettingsOpen(false)
    setAddPanelOpen(false)
    setSwapSeedItemId(item.id)
    loadSwapCandidates(item.groupId)
  }

  function handleSwapCollapse() {
    swapCandidateRequestRef.current += 1
    setSwapSeedItemId(null)
    setSwapRequest(null)
    // 手机换篇面板下次打开还是全屏（DESIGN：默认全屏）。
    setPhoneSwapSnap('full')
  }

  function handleSwapRetry() {
    if (!swapSeedItem) return
    loadSwapCandidates(swapSeedItem.groupId)
  }

  const pendingReplaceFeedbackRef = useRef<(ReturnType<typeof similarFeedbackFields> & { seedGroupId: string }) | null>(null)
  function applySwapReplace(candidateGroupId: string) {
    if (!swapSeedItem) return
    // 换篇成功后才记 replaced（和加入、撤回一致）；在 showResult 的成功分支里发出。
    pendingReplaceFeedbackRef.current = swapRequest?.status === 'ready'
      ? { seedGroupId: swapSeedItem.groupId, ...similarFeedbackFields(swapRequest.data, candidateGroupId) }
      : null
    return withLayoutSave(() => replaceItem(swapSeedItem.id, candidateGroupId))
  }

  function undoSwapReplace() {
    const snapshot = replaceUndoSnapshot
    if (!snapshot) return
    // 点的是「撤销替换」提示：撤销栈顶那一步换篇挪到重做栈（提示条和栈是同一件事）。
    const top = history.peekUndo()
    if (!replayingHistoryRef.current && top?.kind === 'replace' && top.fromKey === snapshot.originalGroupId) history.undo()
    return withLayoutSave(() => replaceItem(snapshot.addedItemId, snapshot.originalGroupId, snapshot.fingerprint))
  }

  // quiet：撤销栈在换（撤销 / 重做换篇），不记步、不留「撤销替换」提示、不发相似推荐反馈。
  async function replaceItem(itemId: string, targetGroupId: string, undoFingerprint?: string, { quiet = false }: { quiet?: boolean } = {}) {
    const confirmed = confirmedDraftRef.current
    if (!confirmed || !isCurrentDraft()) return
    const original = confirmed.items.find(item => item.id === itemId)
    if (!original) return
    const originalGroupId: string = original.groupId
    const { id: confirmedId } = confirmed
    const baseline = draftEditFingerprint(confirmed)
    const operation = undoFingerprint ? '撤销替换' : '替换题组'
    beginDraftEdit()
    if (undoFingerprint && undoFingerprint !== baseline) {
      setSaveStatus('error')
      setSaveError('草稿卷已变动，无法撤销这次替换。')
      return
    }

    const request: DraftReplacement = {
      targetGroupId,
      replacementItemId: createReplacementItemId(),
      expectedFingerprint: undoFingerprint ?? baseline,
    }
    const expected = draftEditFingerprint({
      ...confirmed,
      items: confirmed.items.map(item => item.id === itemId
        ? { ...item, id: request.replacementItemId, groupId: targetGroupId } : item),
    })

    function showResult(next: DraftPaper, error?: unknown) {
      setUnknownWrite(false)
      setSaveAction(null)
      const observed = draftEditFingerprint(next)
      acceptDraft(next)
      if (observed === expected) {
        // 选中跟着换上来的那一篇走（原来选的是被换走的那一篇时）。
        setSelectedGroupId((current) => (current === originalGroupId ? targetGroupId : current))
        if (!undoFingerprint && !quiet) {
          // 撤销栈记一步「换篇」（BUB-467）。
          const shown = liveOrder() ?? next.items
          const replaced = next.items.find((entry) => entry.groupId === targetGroupId)
          history.record({ kind: 'replace', label: `换篇 ${replaced ? historyName(shown, replaced) : ''}`.trim(), fromKey: originalGroupId, toKey: targetGroupId })
          const feedback = pendingReplaceFeedbackRef.current
          pendingReplaceFeedbackRef.current = null
          if (feedback?.candidateGroupId === targetGroupId) sendSimilarPassageFeedback({ event: 'replaced', ...feedback })
          setReplaceUndoSnapshot({
            addedItemId: request.replacementItemId,
            originalGroupId,
            fingerprint: observed,
          })
        }
        setSaveError('')
        setSaveStatus('saved')
        handleSwapCollapse()
        return
      }
      setSaveStatus('error')
      if (error && observed === baseline) {
        setSaveError(saveFailureLine(operation, error))
        if (isUncertainDraftWrite(error)) {
          setSaveAction({ label: '重试', run: () => void withLayoutSave(sendReplacement) })
        }
      } else {
        setSaveError('草稿卷已变动，已显示当前内容。')
        handleSwapCollapse()
      }
    }

    async function sendReplacement() {
      if (!isCurrentDraft() || !confirmedDraftRef.current
        || draftEditFingerprint(confirmedDraftRef.current) !== baseline) return
      setSaveStatus('saving')
      setSaveError('')
      setSaveAction(null)
      try {
        const next = await replaceDraftPaperItem(confirmedId, itemId, request)
        if (isCurrentDraft()) showResult(next)
        else onDraftChanged?.(next)
      } catch (error) {
        const uncertain = isUncertainDraftWrite(error)
        if (!isCurrentDraft()) {
          if (uncertain) {
            const latest = await fetchDraftPaper(confirmedId).catch(() => null)
            if (latest) onDraftChanged?.(latest)
          }
          return
        }
        const conflict = error instanceof ApiError && (error.status === 409 || isDraftItemAlreadyGone(error))
        if (!uncertain && !conflict) {
          setSaveStatus('error')
          setSaveError(saveFailureLine(operation, error))
          return
        }
        let reconciling = false
        let reconciled = false
        async function reconcile(inWriteQueue: boolean) {
          if (!isCurrentDraft() || reconciling || reconciled) return
          reconciling = true
          const next = await fetchDraftPaper(confirmedId).catch(() => null)
          reconciling = false
          if (!isCurrentDraft()) {
            if (inWriteQueue && next) onDraftChanged?.(next)
            return
          }
          if (next) {
            reconciled = true
            showResult(next, error)
            return
          }
          setUnknownWrite(true)
          setSaveStatus('error')
          setSaveError(uncertain ? `${operation}结果待核实，暂时显示上次确认的内容。` : '草稿卷已变动，暂时无法读取当前内容。')
          setSaveAction({ label: '核实保存结果', run: () => void reconcile(false) })
        }
        await reconcile(true)
      }
    }

    await sendReplacement()
  }

  // similar-workbench-swap (E7, plan.md 施工要点 4 "加入"): inserted right
  // AFTER the seed item — "老师就在这个位置工作，邻插不跳尾" — never at the
  // volume's end. No undo (C8/E2/E6 convention: 删除本就有撤销兜底), so the
  // drawer stays open afterward (unlike 替换 above, the seed item itself is
  // untouched — nothing invalidates the drawer's own anchor).
  function applySwapAdd(candidateGroupId: string) {
    return withLayoutSave(() => applySwapAddNow(candidateGroupId))
  }

  async function applySwapAddNow(candidateGroupId: string) {
    if (!draftPaper || !isCurrentDraft() || !swapSeedItem) return
    const seedIndex = confirmedDraftRef.current?.items.findIndex((entry) => entry.id === swapSeedItem.id) ?? -1
    if (seedIndex < 0) return
    beginDraftEdit()
    try {
      const next = await addGroupToDraftPaper(draftPaper.id, candidateGroupId, { insertIndex: seedIndex + 1 })
      if (!acceptDraft(next)) return
      recordAdded(next, candidateGroupId)
      setSaveStatus('saved')
      setSwapAddToast({ text: '已加入草稿卷', at: Date.now() })
    } catch (error) {
      if (!isCurrentDraft()) return
      setSaveStatus('error')
      setSaveError(saveFailureLine('加入草稿卷', error))
    }
  }

  // 草稿卷只导出两样（draft-paper-v2 spec 第 2 节）：学生卷（和卷面同一次排版）和答案。
  async function exportPdf(product: DraftPaperProduct, mode: FileSaveMode = 'download') {
    if (!draftPaper || draftPaper.items.length === 0 || !isCurrentDraft() || pendingPrintFormRef.current !== null) return
    // 回来时编号或卷子变了（又导出了一次、换了卷子）就不动提示行；同一份卷子改过内容照常显示。
    const requestId = (exportRequestIdRef.current += 1)
    const generation = draftGenerationRef.current
    const stale = () => requestId !== exportRequestIdRef.current || generation !== draftGenerationRef.current
    const fingerprint = draftEditFingerprint(draftPaper)
    setExportStatus('idle')
    setExportError(null)
    setExportSuccessMessage('')
    try {
      const target = await prepareFileSaveTarget({
        mode,
        suggestedName: `${draftPaper.title || '英语草稿卷'}-${DRAFT_PAPER_PRODUCTS[product]}.pdf`,
        mimeType: 'application/pdf',
      })
      if (!target || stale()) return
      if (layoutOwnerRef.current || writeUncertainRef.current || !confirmedDraftRef.current
        || draftEditFingerprint(confirmedDraftRef.current) !== fingerprint) {
        throw new Error('草稿卷已变动，请确认卷面后重新导出。')
      }
      setExportStatus('exporting')
      // 文件请求拥有自己的生命周期，由服务端按同一内容签名复用学生卷排版。
      const { fileName, pageCount: exportedPages } = await downloadDraftPaperPdf(draftPaper.id, product, target)
      if (stale()) return
      setExportStatus('exported')
      // 导出时只告诉老师一共几页。
      const pagesText = exportedPages > 0 ? `，共 ${exportedPages} 页` : ''
      setExportSuccessMessage(`${target.kind === 'download' ? '已下载' : '已保存'}：${fileName}${pagesText}`)
    } catch (error) {
      if (stale()) return
      setExportStatus('error')
      const name = DRAFT_PAPER_PRODUCTS[product]
      setExportError(withRetry(failure(mode === 'save-as' ? `另存为${name}` : `导出${name}`, error, '草稿卷没动'), () => {
        // 「重试」那一行点完就没了：焦点交给「导出」，不掉到页面最上面。
        focusExportTrigger()
        void exportPdfRef.current(product, mode)
      }))
    }
  }
  useEffect(() => { exportPdfRef.current = exportPdf })
  // 底部提示让开底部常驻的条（BUB-467，Fable 第一轮验收 3）：工作台里带 data-toast-clearance 的元素（电脑的视图条，
  // 手机的底部标签和操作面板）只要显示着，提示就抬到它们上沿再往上 12px。量出来写进共享的 --eqb-toast-clearance
  // （toast.css 读它，加在原来的底边距上）；离开草稿卷页时去掉。条出现、消失、变高都重量。
  useEffect(() => {
    const shell = workbenchShellRef.current
    const root = document.documentElement
    if (!shell) return
    // toast.css 的底边距：窄屏 --eqb-space-4（16），宽屏 --eqb-space-5（24）；手机安全区那一截 CSS 里已经加了。
    const baseNow = () => (window.matchMedia('(max-width: 640px)').matches ? 16 : 24)
    let frame = 0
    const observer = new ResizeObserver(() => schedule())
    let watched: HTMLElement[] = []
    function measure() {
      frame = 0
      const bars = [...shell!.querySelectorAll<HTMLElement>('[data-toast-clearance]')]
      watched.forEach((bar) => { if (!bars.includes(bar)) observer.unobserve(bar) })
      bars.forEach((bar) => { if (!watched.includes(bar)) observer.observe(bar) })
      watched = bars
      let reach = 0
      // 槽位本身可以是 0 高（视图条的槽是 sticky 0 高、条往上挪出来），连它的直接子元素一起量。
      for (const bar of bars) {
        for (const part of [bar, ...bar.children]) {
          const box = part.getBoundingClientRect()
          // 只算贴着视口底的条（底边离视口底不到 100px）；滚到纸中间、条还在别处时不抬。
          if (box.height > 0 && box.width > 0 && box.bottom > window.innerHeight - 100) reach = Math.max(reach, window.innerHeight - box.top)
        }
      }
      root.style.setProperty('--eqb-toast-clearance', `${Math.max(0, Math.ceil(reach + 12 - baseNow()))}px`)
    }
    function schedule() { if (!frame) frame = requestAnimationFrame(measure) }
    const mutations = new MutationObserver(schedule)
    mutations.observe(shell, { childList: true, subtree: true })
    window.addEventListener('resize', schedule)
    window.addEventListener('scroll', schedule, { capture: true, passive: true })
    measure()
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      mutations.disconnect()
      window.removeEventListener('resize', schedule)
      window.removeEventListener('scroll', schedule, { capture: true })
      root.style.removeProperty('--eqb-toast-clearance')
    }
  }, [draftPaper?.id])
  // 排着的移除 / 分页（queueEditIfBusy）：上一笔落定、卷面拿到新稿以后，用这一轮的最新状态接着做下一笔。
  useEffect(() => {
    if (layoutSavesPending > 0 || layoutOwnerRef.current) return
    if (!queuedEditsRef.current.length) return
    while (queuedEditsRef.current.length) {
      const next = queuedEditsRef.current.shift()!
      const item = nonMissingItems.find((entry) => entry.groupId === next.groupId)
      if (!item) continue
      if (next.kind === 'remove') removeFromGroupMenu(item, null, true)
      else if (item.pageBreakBefore !== next.value) togglePageBreak(item, next.value)
      else continue
      break
    }
    setQueuedEdits([...queuedEditsRef.current])
  // removeFromGroupMenu / togglePageBreak 每轮都新建，读的是这一轮的状态；只跟着「落定」和卷面内容跑。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutSavesPending, nonMissingItems])

  function focusExportTrigger() {
    const triggers = document.querySelectorAll<HTMLButtonElement>('button[aria-haspopup]')
    const trigger = [...triggers].find((button) => button.textContent?.trim() === '导出' && button.offsetParent !== null)
    trigger?.focus()
  }

  async function openSpaceDialog(product: DraftPaperProduct) {
    if (!draftPaper || draftPaper.items.length === 0 || !isCurrentDraft()) return
    const generation = draftGenerationRef.current
    setSpaceProduct(product)
    setSpaceDialogOpen(true)
    setSpaceStatus('loading')
    setSpaceMessage('')
    setSpaceFileName(`${draftPaper.title || '英语草稿卷'}-${DRAFT_PAPER_PRODUCTS[product]}.pdf`)
    try {
      const snapshot = await fetchMySpace()
      if (generation !== draftGenerationRef.current) return
      setSpaceFolders(snapshot.folders)
      setSpaceFolderId(snapshot.folders[0]?.id || '')
      setSpaceStatus('idle')
    } catch (error) {
      if (generation !== draftGenerationRef.current) return
      setSpaceStatus('error')
      setSpaceMessage(failureLine('读取个人空间文件夹', error))
    }
  }

  async function createFolderInDialog() {
    const name = spaceNewFolderName.trim()
    if (!name) return
    setSpaceStatus('saving')
    setSpaceMessage('')
    try {
      const folder = await createMySpaceFolder(name)
      setSpaceFolders((folders) => [folder, ...folders.filter((entry) => entry.id !== folder.id)])
      setSpaceFolderId(folder.id)
      setSpaceNewFolderName('')
      setSpaceStatus('idle')
    } catch (error) {
      setSpaceStatus('error')
      setSpaceMessage(failureLine('新建文件夹', error))
    }
  }

  async function saveToMySpace() {
    if (!draftPaper || !isCurrentDraft() || layoutOwnerRef.current || writeUncertainRef.current || pendingPrintFormRef.current !== null) return
    const generation = draftGenerationRef.current
    setSpaceStatus('saving')
    setSpaceMessage('')
    try {
      const saved = await saveDraftPaperToMySpace({
        draftPaperId: draftPaper.id,
        product: spaceProduct,
        fileName: spaceFileName,
        folderId: spaceFolderId || null,
      })
      if (generation !== draftGenerationRef.current) return
      // #14: collapse the dialog immediately on success — no lingering
      // "saved, but still open with a live 保存 button" state.
      setSpaceDialogOpen(false)
      setSpaceStatus('idle')
      setSavedToast({ text: `已保存到个人空间${saved.pageCount > 0 ? `，共 ${saved.pageCount} 页` : ''}`, at: Date.now() })
    } catch (error) {
      if (generation !== draftGenerationRef.current) return
      setSpaceStatus('error')
      setSpaceMessage(failureLine(`保存${DRAFT_PAPER_PRODUCTS[spaceProduct]}到个人空间`, error))
    }
  }

  if (loadStatus === 'loading') {
    return (
      <>
        <AppTopbar {...props.shellNav} pageTitle="草稿卷" onBack={onBackToWorkbench} backLabel={props.backLabel} />
        {/* 等待第四轮（2026-11-15）：原来是桌面正中一行「正在打开草稿卷」，换成照真页面位置画的灰块
            （左边目录板、中间一张 A4）。300ms 内只有读屏那一句；那一句仍在页面上（ux 走查脚本按字找）。 */}
        <main className="draft-workbench-shell" role="status" aria-busy="true">
          <span className="visually-hidden">正在打开草稿卷</span>
          {sheetPhase === 'waiting' && (
            <section className="draft-skeleton-desk" aria-hidden="true">
              <Surface className="draft-skeleton-rail">
                <span className="draft-skeleton-rail-meta"><Skeleton width={96} height={10} /></span>
                {DRAFT_SKELETON_RAIL_WIDTHS.map((width, index) => (
                  <span key={index} className="draft-skeleton-rail-item"><Skeleton width={width} height={12} /></span>
                ))}
              </Surface>
              <div className="draft-skeleton-col"><DraftSheetSkeleton /></div>
            </section>
          )}
        </main>
      </>
    )
  }

  if (loadStatus === 'error' || !draftPaper) {
    return (
      <>
        <AppTopbar {...props.shellNav} pageTitle="草稿卷" onBack={onBackToWorkbench} backLabel={props.backLabel} />
        <main className="draft-workbench-shell">
          <div className="draft-notice-slot is-page">
            {loadError ? (
              <Notice kind="error" className="draft-error" detail={loadError.detail} action={loadError.retryable === false ? undefined : { label: '重试', icon: <RotateCcw size={16} aria-hidden="true" />, onClick: () => void loadDraft() }}>
                {loadError.lead}
              </Notice>
            ) : (
              // 打开成功但没拿到草稿卷：不是出错，是真没有。
              <Notice kind="info" className="draft-error" action={{ label: '回找题页', onClick: onBackToWorkbench }}>
                没找到这份草稿卷，可能已被删除
              </Notice>
            )}
          </div>
        </main>
      </>
    )
  }

  // 换到另一份草稿卷（卷名旁 ▾ 里的「最近草稿卷」；原来在「学生」弹层的下拉里）。
  function switchToDraft(id: string) {
    if (!draftPaper || id === draftPaper.id) return
    // In-component switch path (pushState + setDraftPaper,
    // loadDraft never re-runs): clear the previous draft's
    // undo snapshots so undo can't fire against the new one.
    const previous = confirmedDraftRef.current ?? draftPaper
    const previousWrite = pendingWriteByDraftRef.current.get(previous.id)
    const mustVerifyPrevious = writeUncertainRef.current || Boolean(previousWrite)
      || verifyOnFailedSwitchRef.current === previous.id
    if (mustVerifyPrevious) verifyOnFailedSwitchRef.current = previous.id
    resetTransientStateForDraftSwitch()
    const generation = draftGenerationRef.current
    const url = new URL(window.location.href)
    url.searchParams.set('view', 'draft-paper')
    url.searchParams.set('draftPaperId', id)
    void Promise.resolve(pendingWriteByDraftRef.current.get(id))
      .then(() => fetchDraftPaper(id)).then((next) => {
      if (generation !== draftGenerationRef.current) return
      setDraftGeneration(generation)
      verifyOnFailedSwitchRef.current = null
      window.history.pushState(window.history.state, '', `${url.pathname}?${url.searchParams.toString()}`)
      confirmedDraftRef.current = next
      setDraftPaper(next)
      setTitleDraft(next.title)
      setStudentLabelDraft(next.studentLabel || '')
    }).catch(async (error) => {
      if (generation !== draftGenerationRef.current) return
      setDraftGeneration(generation)
      setSaveStatus('error')
      setSaveError(saveFailureLine('切换草稿卷', error))
      if (!mustVerifyPrevious) {
        confirmedDraftRef.current = previous
        return
      }
      setUnknownWrite(true)
      let verifying = false
      async function verifyPrevious() {
        if (generation !== draftGenerationRef.current || verifying) return
        verifying = true
        await previousWrite
        const latest = generation === draftGenerationRef.current
          ? await fetchDraftPaper(previous.id).catch(() => null) : null
        verifying = false
        if (generation !== draftGenerationRef.current) return
        if (!latest) {
          setSaveError('暂时无法核实原草稿卷的保存结果。')
          setSaveAction({ label: '核实保存结果', run: () => void verifyPrevious() })
          return
        }
        confirmedDraftRef.current = latest
        setDraftPaper(latest)
        setTitleDraft(latest.title)
        setStudentLabelDraft(latest.studentLabel || '')
        setUnknownWrite(false)
        verifyOnFailedSwitchRef.current = null
        setSaveAction(null)
        setSaveError(saveFailureLine('切换草稿卷', error))
        if (latest.isCurrent !== false) onDraftChanged?.()
      }
      await verifyPrevious()
    })
  }

  // 卷名菜单「复制一份」「新建空白卷」（BUB-467）：等手上的保存都落库（复制要带上刚才的改动），再建新卷、换过去。
  async function makeDraft(kind: 'copy' | 'blank') {
    if (!draftPaper || makingDraft) return
    const sourceId = draftPaper.id
    setMakingDraft(true)
    try {
      // 卷名改了还在 450ms 计时里：先把这次改名发出去，复制件拿到新名，切卷也不会丢这次改名（审查 Nit）。
      if (titleSaveTimerRef.current) {
        window.clearTimeout(titleSaveTimerRef.current)
        titleSaveTimerRef.current = null
        void saveDraftFields(sourceId, { title: titleDraft })
      }
      await pendingWriteByDraftRef.current.get(sourceId)
      const next = kind === 'copy' ? await copyDraftPaper(sourceId) : await createBlankDraftPaper()
      onDraftChanged?.(next)
      loadRecentDrafts()
      switchToDraft(next.id)
      setHistoryNote({ text: kind === 'copy' ? `已复制一份：${next.title}` : `已新建：${next.title}`, at: Date.now() })
    } catch (error) {
      setSaveStatus('error')
      setSaveError(saveFailureLine(kind === 'copy' ? '复制草稿卷' : '新建草稿卷', error))
    } finally {
      setMakingDraft(false)
    }
  }

  // 构件厂第 4 步：导出菜单换成 shared-ui/Menu（雾薄荷主键做触发键，每页一处）。
  // 「保存到个人空间」选中后 Menu 先把焦点还给「导出」，模态框关上时再还回这里。
  // 草稿卷只导出学生卷和答案两样（draft-paper-v2 spec 第 2 节），每样照旧有下载、另存为、存个人空间。
  const draftBusyForCopy = writeUncertain || makingDraft || layoutSaveInFlight || queuedEdits.length > 0 || optimisticOrder !== null
  // 不能点时项下一行写原因（共享 Menu 的 description，禁用项照常显示），不无声变灰（Fable 12-10 验收）。
  const draftBusyReason = makingDraft ? '正在建新卷'
    : writeUncertain ? '先核实刚才的保存结果'
    : draftBusyForCopy ? '卷面改动还在保存，稍等一下' : undefined
  // 纸型乐观更新还没存上时不导出：屏幕上已是新纸型，服务器那份还是旧的，PDF 会和屏幕对不上。
  const exportBlocked = draftPaper.items.length === 0 || exportStatus === 'exporting' || layoutSaveInFlight || writeUncertain || pendingPrintForm !== null
  const spaceBlocked = draftPaper.items.length === 0 || spaceStatus === 'saving' || layoutSaveInFlight || writeUncertain || pendingPrintForm !== null
  const exportMenuControl = (
    <Menu
      label="导出"
      triggerText="导出"
      // 空卷时「导出」不当主键（UI 体检 2026-11-16 第 1 条）：菜单里三项都不能点，主键让给空态里的「去找题」，
      // 一页只有一处雾薄荷（DESIGN.md §2 Accent）。有题组了再变回主键。
      triggerTone={draftPaper.items.length === 0 ? 'subtle' : 'primary'}
      // 空卷：「导出」不能点，原因放在悬停提示里（原来顶上那行「先加题组，才能下载 PDF」去掉了，空态已经说了同一件事；
      // Fable 12-10 第二轮验收）。
      triggerDisabled={draftPaper.items.length === 0}
      triggerSize="md"
      className="draft-export-menu-panel"
      items={[
        { key: 'student-download', label: '下载学生卷', icon: <PaperStudent size={16} />, disabled: exportBlocked, onSelect: () => void exportPdf('student') },
        { key: 'student-save-as', label: '学生卷另存为…', icon: <Save size={16} />, disabled: exportBlocked, onSelect: () => void exportPdf('student', 'save-as') },
        { key: 'student-space', label: '学生卷存到个人空间', icon: <Backpack size={16} />, disabled: spaceBlocked, onSelect: () => void openSpaceDialog('student') },
        { key: 'sep', separator: true },
        { key: 'answer-download', label: '下载答案', icon: <PaperCheck size={16} />, disabled: exportBlocked, onSelect: () => void exportPdf('answerOnly') },
        { key: 'answer-save-as', label: '答案另存为…', icon: <Save size={16} />, disabled: exportBlocked, onSelect: () => void exportPdf('answerOnly', 'save-as') },
        { key: 'answer-space', label: '答案存到个人空间', icon: <Backpack size={16} />, disabled: spaceBlocked, onSelect: () => void openSpaceDialog('answerOnly') },
      ]}
    />
  )

  // 页轨：已经从左栏拿掉、旧卷面上还在的组（删除中，30% 透明）；跨页 / 跨面的小字签。
  const railGroupIds = new Set((railItems ?? draftPaper.items).map((item) => item.groupId))
  const removingGroupIds = new Set(railFaces.flatMap((face) => face.blocks.map((block) => block.groupId)).filter((groupId) => !railGroupIds.has(groupId)))
  // 只写真数出来的页数：卷面排好了、和左栏是同一份才写。正在排、没排成、空卷都不写，不猜数，也不写「计算中」。
  const pageCountReady = pageCount !== null && previewReady && !previewStale && !previewFailed && draftPaper.items.length > 0
  // 操作带空闲时的整卷概况（方案「9 组 · 52 题 · 9 页」；A3 再写几张纸）。
  const totalQuestions = draftPaper.items.reduce((sum, item) => sum + (item.groupMissing ? 0 : item.questionGroup?.questionCount || 0), 0)
  const bandSummary = [
    `${nonMissingItems.length} 组`,
    totalQuestions ? `${totalQuestions} 题` : '',
    pageCountReady ? `${pageCount} 页` : '',
    pageCountReady && shownPrintForm === 'a3' ? `A3 双面 ${Math.ceil(pageCount / 4)} 张` : '',
  ].filter(Boolean).join(' · ')

  // 结构栏每行的辨认信息：话题，没有话题用卷面上量到的正文开头几个词。不随位置变（不像「阅读 B」挪一下成「阅读 C」）。
  const hintOf = (item: DraftPaperItem) => groupTopicHint(item) || groupLeads[item.groupId] || ''
  // 页轨、结构栏里点一组：卷面滚到这一组，并选中它（双向联动）。
  function pickGroupFromRail(groupId: string) {
    setSelectedGroupId(groupId)
    scrollToGroupInPaper(groupId)
  }
  const sidePanelOpen = Boolean(swapSeedItem && swapRequest) || settingsOpen || addPanelOpen
  // 右栏的叉、Esc 收起：焦点回到打开它的键（换篇在操作带上，加题在操作带上，卷面设置在顶栏），不掉到 body。
  function closeSidePanel() {
    const trigger = swapSeedItem ? '.draft-band .draft-group-swap' : sidePanelMode === 'add' ? '.draft-band .draft-band-add' : '.draft-settings-toggle'
    if (swapSeedItem) handleSwapCollapse()
    else if (sidePanelMode === 'add') setAddPanelOpen(false)
    else setSettingsOpen(false)
    window.requestAnimationFrame(() => document.querySelector<HTMLElement>(trigger)?.focus({ preventScroll: true }))
  }
  // 卷面设置、换篇、加题共用右栏：开一个就收别的。
  function openSettings() {
    if (swapSeedItemId) handleSwapCollapse()
    setAddPanelOpen(false)
    setSettingsOpen(true)
  }
  function openAddPanel() {
    if (swapSeedItemId) handleSwapCollapse()
    setSettingsOpen(false)
    setAddPanelOpen(true)
  }
  const sidePanelMode: 'swap' | 'add' | 'settings' = swapSeedItem ? 'swap' : addPanelOpen ? 'add' : 'settings'

  // 卷面设置（第一档只有纸型和学生；卷头信息栏、大题标题等第二档设置以后加在这里）。只有标签和档位，不配小字。
  // 电脑上在右栏，手机上是「设置」标签的整页表单，同一份。
  const settingsBody = (
    <div className="draft-settings-body">
      <SegmentedField
        label="纸型"
        className="draft-form-field"
        controlClassName="draft-form-toggle"
        value={shownPrintForm === 'a3' ? 'a3' : 'a4'}
        options={[
          { value: 'a4', label: 'A4 散页', disabled: writeUncertain },
          { value: 'a3', label: 'A3 对折', disabled: writeUncertain },
        ]}
        onChange={(value) => { void setPrintForm(value) }}
      />
      <TextField
        label="学生（可选）"
        size="lg"
        className="draft-student-field"
        value={studentLabelDraft}
        placeholder="未填写"
        onChange={(event) => {
          studentInputEditedRef.current = true
          setStudentLabelDraft(event.target.value)
        }}
        onBlur={(event) => {
          if (!studentInputEditedRef.current) return
          studentInputEditedRef.current = false
          void saveStudentLabel(event.target.value)
        }}
      />
    </div>
  )

  // 手机：选中一组后底部的操作面板（DraftPhoneGroupSheet）。和电脑操作带同一套动作，多一个「在卷面上看」（在结构标签时）。
  // 移除后不自动选下一组，面板收起，给「已移出 · 撤销」（方案「手机上删完收起底部操作，不自动选」）。
  const phoneGroupSheet = phone && selectedItem && !swapSeedItem && phoneTab !== 'settings' && !phoneSheetHeld ? (() => {
    const item = selectedItem
    const fullIndex = draftPaper.items.findIndex((entry) => entry.id === item.id)
    const range = groupPageRange(railFaces, item.groupId)
    return (
      <DraftPhoneGroupSheet
        key={item.id}
        groupId={item.groupId}
        title={draftItemLabel(draftPaper.items, item)}
        meta={[item.questionGroup?.questionCount ? `${item.questionGroup.questionCount} 题` : '', range ? `第 ${range} 页` : ''].filter(Boolean).join(' · ')}
        busyNote={slowShown ? (
          <p className="draft-phone-sheet-title draft-object-toolbar-wait" role="status"><InlineWaitDots pending size="sm" />排版中</p>
        ) : undefined}
        onDismiss={() => setSelectedGroupId(null)}
        actions={[
          ...(phoneTab === 'structure' ? [{ key: 'show', label: '在卷面上看', onClick: () => {
            switchPhoneTab('paper')
            window.requestAnimationFrame(() => scrollToGroupInPaper(item.groupId))
          } }] : []),
          { key: 'up', label: '上移', reason: fullIndex <= 0 ? '已经是第一组' : null, onClick: () => { moveItem(item.id, -1) } },
          { key: 'down', label: '下移', reason: fullIndex >= draftPaper.items.length - 1 ? '已经是最后一组' : null, onClick: () => { moveItem(item.id, 1) } },
          ...(item.questionGroup && SWAP_SUPPORTED_GROUP_TYPES.has(item.questionGroup.groupType)
            ? [{ key: 'swap', label: '换篇', onClick: () => handleSwapToggle(item) }] : []),
          ...(fullIndex > 0 ? [{
            key: 'page-break',
            label: '前置分页',
            pressed: Boolean(item.pageBreakBefore),
            reason: !item.pageBreakBefore && groupGeometry[item.groupId]?.startsPage === true ? '这一组已经从新的一页开始' : null,
            onClick: () => { void togglePageBreak(item, !item.pageBreakBefore) },
          }] : []),
          { key: 'remove', label: '移除', tone: 'danger' as const, onClick: () => {
            if (!canStartLayoutEdit()) return
            setSelectedGroupId(null)
            void deleteItem(item)
          } },
        ]}
      />
    )
  })() : null

  return (
    <>
    <AppTopbar
      {...props.shellNav}
      pageTitle={titleDraft || draftPaper.title}
      pageTitleEditable={!writeUncertain}
      onPageTitleChange={updateTitle}
      onPageTitleEmpty={showEmptyTitleHint}
      pageTitleHint={titleHint}
      pageTitleMaxLength={DRAFT_TITLE_MAX_LENGTH}
      pageStatus={
        <>
        {/* 卷名旁的 ▾（2026-12-10）：最近草稿卷，点一份就换过去。原来藏在「学生」弹层里（方案 D5）。 */}
        {/* 菜单下半截（BUB-467）：「复制一份」「新建空白卷」，做完换到新卷上。 */}
        <Menu
          label="最近草稿卷"
          align="start"
          focusChecked
          className="draft-recent-menu-panel"
          renderTrigger={(trigger) => (
            <button {...trigger} type="button" className="draft-recent-menu-trigger" aria-label="最近草稿卷" title="最近草稿卷">
              <ChevronDown size={14} aria-hidden="true" />
            </button>
          )}
          items={[
            ...(recentDrafts.length > 1 ? [
              ...recentDrafts.map((draft) => ({
                key: draft.id,
                label: draft.title,
                checked: draft.id === draftPaper.id,
                onSelect: () => switchToDraft(draft.id),
              })),
              { key: 'sep-make', separator: true as const },
            ] : []),
            // 卷面还有改动在路上或排着（移除、分页、排序）时先不让复制 / 新建：复制件要和眼前的卷一样，
            // 排着的那几笔要先落定（审查 Must Fix）。和「导出」同一个条件，一般零点几秒就能点。
            { key: 'copy', label: '复制一份', icon: <Copy size={16} aria-hidden="true" />, disabled: draftBusyForCopy, description: draftBusyReason, onSelect: () => void makeDraft('copy') },
            { key: 'new', label: '新建空白卷', icon: <Plus size={16} aria-hidden="true" />, disabled: draftBusyForCopy, description: draftBusyReason, onSelect: () => void makeDraft('blank') },
          ]}
        />
        {/* 改动存上了、卷面没刷新（previewOutdated）时不只写「已保存」：卷面上还是改之前的样子，要说清楚（2026-12-02）。 */}
        <span
          className={`draft-save-status ${saveStatus}${previewOutdated && saveStatus !== 'saving' && saveStatus !== 'error' ? ' preview-outdated' : ''}`}
          role="status"
          title={saveStatus === 'error' ? saveError : undefined}
        >
          {saveStatus === 'saving'
            ? '保存中'
            : saveStatus === 'error'
              ? '保存失败'
              : previewOutdated ? '已保存，卷面没刷新' : '已保存'}
          <InlineWaitDots pending={saveStatus === 'saving'} size="sm" />
        </span>
        </>
      }
      onBack={onBackToWorkbench}
      backLabel={props.backLabel}
      actionsSlot={
        <>
          {/* 顶栏精简（2026-12-10）：A4/A3 和学生姓名搬进「卷面设置」（右侧栏），最近草稿卷搬到卷名旁的 ▾。
              顶栏右边：撤销、重做（BUB-467）、「卷面设置」和「导出」（本页唯一的雾薄荷键）。 */}
          <span className="draft-history-buttons">
            <Button
              tone="subtle"
              size="sm"
              className="draft-history-undo"
              disabled={!historyState.canUndo || writeUncertain}
              title={historyState.undoLabel ? `撤销：${historyState.undoLabel}（${UNDO_SHORTCUT}）` : `撤销（${UNDO_SHORTCUT}）`}
              onClick={() => runHistory('undo')}
            >
              撤销
            </Button>
            <Button
              tone="subtle"
              size="sm"
              className="draft-history-redo"
              disabled={!historyState.canRedo || writeUncertain}
              title={historyState.redoLabel ? `重做：${historyState.redoLabel}（${REDO_SHORTCUT}）` : `重做（${REDO_SHORTCUT}）`}
              onClick={() => runHistory('redo')}
            >
              重做
            </Button>
          </span>
          <Button
            tone="subtle"
            size="sm"
            className="draft-settings-toggle"
            // 打开着的键（DESIGN §5 Buttons）：开的是右栏不是菜单，用 data-opens-popup 让它开着时保持选中底。
            aria-expanded={settingsOpen}
            data-opens-popup=""
            // 栏收着时节点不在，不指过去。
            aria-controls={settingsOpen ? 'draft-settings-panel' : undefined}
            onClick={() => (settingsOpen ? setSettingsOpen(false) : openSettings())}
          >
            卷面设置
          </Button>
          <span className="draft-export-menu-wrap" title={draftPaper.items.length === 0 ? '先加题组，才能下载 PDF' : undefined}>{exportMenuControl}</span>
        </>
      }
    />
    <div className="draft-workbench-shell" ref={workbenchShellRef} data-phone-tab={phone ? phoneTab : undefined}>
      {/* 共用提示行（shared-ui/Notice）：卷头行之下、纸面之上一个固定位置，左右边距和下面的排序建议卡一样
          （.draft-notice-slot）。一次只出一条：导出的结果（出错 / 生成中 / 已下载）排在前面。 */}
      {/* 保存出错（删、挪、改名、分页设置、撤销、切换草稿卷没存上）排最前面：它是「没保存」，按 DESIGN.md §5 Notices
          上危险色（2026-12-02；原来只把顶栏小字换成「保存失败」，原因藏在「⋯」面板里）。 */}
      {(draftPaper.items.length === 0 || migrationNotice || exportStatus !== 'idle' || (saveStatus === 'error' && saveError)) && (
        <div className="draft-notice-slot">
          {saveStatus === 'error' && saveError ? (
            <Notice kind="error" danger className="draft-save-error" action={saveAction ? { label: saveAction.label, onClick: saveAction.run } : undefined}>{saveError}</Notice>
          ) : exportStatus === 'error' && exportError ? (
            <Notice
              kind="error"
              className="draft-error"
              detail={exportError.detail}
              action={exportError.retry ? { label: '重试', icon: <RotateCcw size={16} aria-hidden="true" />, onClick: exportError.retry } : undefined}
            >
              {exportError.lead}
            </Notice>
          ) : exportStatus === 'exporting' ? (
            <Notice kind="waiting">{exportSlow ? '正在生成 PDF，比平时慢，可以先去做别的' : '正在生成 PDF'}</Notice>
          ) : exportStatus === 'exported' ? (
            <Notice kind="success" className="draft-success">{exportSuccessMessage}</Notice>
          ) : migrationNotice ? (
            <Notice kind="info" className="draft-warning">{migrationNotice}</Notice>
          ) : null}
        </div>
      )}

      <main className="draft-workbench-layout">
        <h1 className="visually-hidden">{draftPaper.title}</h1>
        {/* 手机「结构」标签：顶上一行概况，下面整屏大行列表（每行 56 高），点一行选中、底部升起操作面板。 */}
        {phone && phoneTab === 'structure' && (
          <section id={DRAFT_PHONE_PANEL_ID.structure} role="tabpanel" aria-label="结构" className="draft-phone-panel draft-phone-structure">
            {/* 概况行右头放撤销、重做（12-10 规划线程定：手机顶栏不加，两个 44 高的键放这里；卷面标签里每步后的提示条带「撤销」）。 */}
            <div className="draft-phone-summary-row">
              <p className="draft-phone-summary" role={slowShown ? 'status' : undefined}>
                {slowShown ? <><InlineWaitDots pending size="sm" />排版中</> : bandSummary}
              </p>
              <span className="draft-phone-history">
                <Button tone="subtle" size="sm" className="draft-phone-undo" disabled={!historyState.canUndo || writeUncertain}
                  aria-label={historyState.undoLabel ? `撤销：${historyState.undoLabel}` : '撤销'} onClick={() => runHistory('undo')}>撤销</Button>
                <Button tone="subtle" size="sm" className="draft-phone-redo" disabled={!historyState.canRedo || writeUncertain}
                  aria-label={historyState.redoLabel ? `重做：${historyState.redoLabel}` : '重做'} onClick={() => runHistory('redo')}>重做</Button>
              </span>
            </div>
            <DraftPaperStructure
              phone
              items={railItems ?? draftPaper.items}
              faces={railFaces}
              selectedGroupId={selectedGroupId}
              hintOf={hintOf}
              closeOnPick={false}
              onClose={() => {}}
              onPickGroup={(groupId) => setSelectedGroupId(groupId)}
              onMoveItem={moveItem}
              onMoveTo={moveItemToIndex}
              onDeleteItem={removeFromRail}
              listRef={railFlip.containerRef}
            />
          </section>
        )}
        {phone && phoneTab === 'settings' && (
          <section id={DRAFT_PHONE_PANEL_ID.settings} role="tabpanel" aria-label="设置" className="draft-phone-panel draft-phone-settings">
            {settingsBody}
          </section>
        )}
        <section
          id={phone ? DRAFT_PHONE_PANEL_ID.paper : undefined}
          role={phone ? 'tabpanel' : undefined}
          aria-hidden={phone && phoneTab !== 'paper' ? true : undefined}
          inert={phone && phoneTab !== 'paper' ? true : undefined}
          className={`draft-preview-desk${structureDocked && structureOpen ? ' has-structure' : ''}${structureDocked && sidePanelOpen ? ' has-side' : ''}${formFlipping ? ' is-form-flipping' : ''}${zoomTravelling ? ' is-zoom-travelling' : ''}`}
          style={zoomTravelling && zoomTravelMotion ? { '--draft-zoom-travel': zoomTravelMotion } as CSSProperties : undefined}
          aria-label="A4 预览">
          {/* 左栏（2026-12-10）：平时 72 宽页轨；点「结构」展开成 248 宽的结构栏并钉住（记在本机），再点收回。
              窄屏（<1100）页轨照旧，结构栏是盖在纸上的抽屉。和整卷页一样在纸的左边。 */}
          {!phone && !(structureDocked && structureOpen) && (
          <DraftPaperPageRail
            items={railItems ?? draftPaper.items}
            faces={railFaces}
            currentFaceIndex={activeRailGroupId ? groupFaceIndex(railFaces, activeRailGroupId) : null}
            selectedGroupId={selectedGroupId}
            hoverGroupId={hoverGroupId}
            removingGroupIds={removingGroupIds}
            structureOpen={structureOpen}
            onToggleStructure={() => toggleStructure()}
            structureButtonRef={structureButtonRef}
            onPickGroup={pickGroupFromRail}
            onJumpFace={(face) => {
              const col = paperColRef.current?.getBoundingClientRect()
              if (col) window.scrollTo({ top: Math.max(0, window.scrollY + col.top + face.colTop - 24), behavior: 'instant' })
            }}
          />
          )}
          {!phone && (
          <SidePanel
            side="left"
            id="draft-structure-panel"
            className={`draft-structure-panel${panelCover.left ? ' is-covering' : ''}`}
            open={structureOpen}
            title="结构"
            width={STRUCTURE_PANEL_WIDTH}
            // 留白放不下时永远是抽屉（媒体查询给一个到不了的宽度）。
            dockFrom={structureFits ? STRUCTURE_DOCK_FROM : 100000}
            stickyTop={DESK_STICKY_TOP}
            instant={structureInstant}
            onClose={() => setStructureOpen(false)}
            closeLabel="收起结构栏"
          >
            <DraftPaperStructure
              items={railItems ?? draftPaper.items}
              faces={railFaces}
              selectedGroupId={selectedGroupId}
              hintOf={hintOf}
              closeOnPick={!structureDocked}
              onClose={(afterPick) => setStructureOpen(false, false, !afterPick)}
              filterRef={structureFilterRef}
              focusFilterTick={filterFocusTick}
              onPickGroup={pickGroupFromRail}
              onMoveItem={(itemId, direction, animate) => moveItem(itemId, direction, animate, 'structure')}
              onMoveTo={moveItemToIndex}
              onDeleteItem={removeFromRail}
              listRef={railFlip.containerRef}
            />
          </SidePanel>
          )}

          <div className="draft-desk-center" ref={deskCenterRef}>
            {/* 操作带在纸栏外面（纸栏放大时会横着滚，带子不跟着滚）。手机上没有：操作走底部面板，概况写在结构标签顶上。 */}
            {!phone && (
            <div className="draft-band" style={bandShift ? { '--draft-band-shift': `${bandShift}px` } as CSSProperties : undefined}>
              {/* 操作带（2026-12-10，方案「操作带」）：纸外面固定的一条（高 44、吸顶、和纸同一条中线），位置和高度永远不变。
                  没选中时写整卷概况；选中一组时换成这一组的名字和换篇 / 上移 / 下移 / 前置分页 / 移除，最右一个叉取消选中。
                  12-06 那条是压在卷面上方、滚动时停在窗口顶上 12px 的浮条，会压住一行正文（方案 D3）。
                  名字和结构栏同一个来源（draftItemLabel），一字不差。 */}
              {selectedItem ? (() => {
                const item = selectedItem
                // 操作带跟结构栏走眼前的顺序（含还在保存的排序、排着的移除），名字和上移/下移能不能点立刻变（BUB-467 结构先变）。
                const shownItems = railItems ?? draftPaper.items
                const fullIndex = shownItems.findIndex((entry) => entry.id === item.id)
                const title = draftItemLabel(shownItems, item)
                const groupMeta = [item.questionGroup?.questionCount ? `${item.questionGroup.questionCount} 题` : '', (() => { const range = groupPageRange(railFaces, item.groupId); return range ? `第 ${range} 页` : '' })()].filter(Boolean).join(' · ')
                return (
                  <div
                    className="draft-object-toolbar-anchor"
                    data-draft-tools-group-id={item.groupId}
                    onKeyDown={(event) => handleToolbarTab(event, item.groupId)}
                  >
                    <ObjectToolbar key={`tools-${item.id}`} label={`${title}的工具`} placement="band" className={`draft-object-toolbar${slowShown ? ' is-slow' : ''}`}>
                      {/* 排版慢（过 SLOW_WAIT_MS）时组名换成「排版中」，按钮变灰；排好换回组名（Owner 2026-12-06 选「放进选中工具条」，
                          借鉴 Carbon inline loading：状态出在触发它的控件上，不另开浮层盖卷面）。 */}
                      {/* 名字一直在（不再换成「排版中」）；超过 SLOW_WAIT_MS 还没排好，名字后面小字写「正在重排」，键照常能点。 */}
                      <span className="draft-object-toolbar-name" aria-hidden="true">
                        {title}
                        {slowShown
                          ? <span className="draft-object-toolbar-meta draft-band-wait" role="status"><InlineWaitDots pending size="sm" />正在重排</span>
                          : groupMeta && <span className="draft-object-toolbar-meta">{groupMeta}</span>}
                      </span>
                      <span className="draft-object-toolbar-sep" aria-hidden="true" />
                      {/* similar-workbench-swap (E7)：只有四种 v2 支持的题型有「换篇」（隐藏式降级）。
                          Owner 2026-11-14 决定 #5：读屏名字以看得见的「换篇」开头，收着念「换篇：换一篇相似篇章」，展开念「换篇：收起」。 */}
                      {item.questionGroup && SWAP_SUPPORTED_GROUP_TYPES.has(item.questionGroup.groupType) && (
                        <button
                          type="button"
                          className="draft-tool-button draft-group-swap"
                          aria-label={swapSeedItemId === item.id ? '换篇：收起' : '换篇：换一篇相似篇章'}
                          title={swapSeedItemId === item.id ? '收起换篇' : '换一篇相似篇章'}
                          aria-pressed={swapSeedItemId === item.id}
                          aria-controls={swapSeedItemId === item.id && sidePanelOpen ? 'draft-swap-panel' : undefined}
                          onClick={() => handleSwapToggle(item)}
                        >
                          换篇
                        </button>
                      )}
                      <ToolButton className="draft-tool-button draft-group-up" reason={fullIndex <= 0 ? '已经是第一组' : null} onClick={() => moveItem(item.id, -1)}>上移</ToolButton>
                      <ToolButton className="draft-tool-button draft-group-down" reason={fullIndex >= shownItems.length - 1 ? '已经是最后一组' : null} onClick={() => moveItem(item.id, 1)}>下移</ToolButton>
                      {/* 「前置分页」是开关（Owner 2026-11-14 决定 #15），第一组没有。 */}
                      {/* 已经是那一页上的第一组、又没开前置分页：开了卷面也不会变，按钮变灰并说明（Owner 2026-12-06 演示站上
                          点七选五的「前置分页」以为点不动——它本来就在新的一面顶上）。 */}
                      {fullIndex > 0 && (
                        <ToolButton
                          className="draft-tool-button draft-group-page-break"
                          aria-pressed={Boolean(item.pageBreakBefore)}
                          reason={!item.pageBreakBefore && groupGeometry[item.groupId]?.startsPage === true ? '这一组已经从新的一页开始' : null}
                          onClick={() => void togglePageBreak(item, !item.pageBreakBefore)}
                        >
                          前置分页
                        </ToolButton>
                      )}
                      <button type="button" className="draft-tool-button draft-group-remove" onClick={(event) => removeFromGroupMenu(item, event.currentTarget)}>移除</button>
                      <button type="button" className="draft-tool-button draft-group-deselect" aria-label="取消选中" title="取消选中（Esc）" onClick={() => setSelectedGroupId(null)}>
                        <X size={16} aria-hidden="true" />
                      </button>
                    </ObjectToolbar>
                  </div>
                )
              })() : (
                // 没选中：整卷概况（几组 · 几题 · 几页）。只写真数出来的页数。排得慢时概况后面小字写「正在重排」，
                // 和选中时一样：字不换、键不锁（BUB-467）。
                <div className="draft-object-toolbar-anchor">
                  <div key="summary" className="eqb-object-toolbar draft-object-toolbar draft-band-summary" data-placement="band">
                    <span className="draft-band-summary-text">{bandSummary}</span>
                    {slowShown && <span className="draft-object-toolbar-meta draft-band-wait" role="status"><InlineWaitDots pending size="sm" />正在重排</span>}
                    {/* 空闲时的两个整卷动作（BUB-467）：加题（右栏）、按题型排（一步，可撤销）。 */}
                    <span className="draft-object-toolbar-sep" aria-hidden="true" />
                    <button type="button" className="draft-tool-button draft-band-add" aria-expanded={addPanelOpen} aria-controls={addPanelOpen ? 'draft-add-panel' : undefined} onClick={() => (addPanelOpen ? setAddPanelOpen(false) : openAddPanel())}>
                      加题
                    </button>
                    {nonMissingItems.length > 1 && (
                      <button type="button" className="draft-tool-button draft-band-sort" onClick={() => sortByType()}>
                        按题型排
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
            )}
          <div
            className={`draft-paper-col${shownA3 ? ' is-a3' : ''}${zoom !== 'fit' ? ' is-zoomed' : ''}${paperOverflows ? ' is-wide' : ''}`}
            ref={paperColRef}
          >
            {/* 换缩放档走位期间撑住纸栏的可滚宽度（见换档的布局效果）；平时 0 宽。 */}
            <div className="draft-zoom-width-hold" ref={zoomWidthHoldRef} aria-hidden="true" />
            <div
              className={`draft-a4-sheet${shownA3 ? ' is-a3' : ''}${previewKeyFocus ? ' is-key-focus' : ''}`}
              ref={a4SheetRef}
              // 取整：纸高带小数时文档高也带小数，页面底部换档时吸底的视图条会差零点几 px（滚动只能滚到整数的底）。
              style={{ height: `${Math.round(nativeContentHeight * previewScale)}px` }}
            >
              <PaperTitleTip register={registerTitleHint} sheetRef={a4SheetRef} />
              {draftPaper.items.length === 0 ? (
                <div className="draft-a4-empty">
                  {/* 空卷主键是「加题」（开右栏，第一轮验收 c）；回首页找题降成次要的墨字键。 */}
                  <EmptyState illustration="board-list" action={{ label: '加题', onClick: openAddPanel }}>
                    还没有题组。点「加题」找题，加进来的题会排进这张纸。
                  </EmptyState>
                  <Button tone="quiet" size="sm" className="draft-empty-find" onClick={onBackToWorkbench}>去找题页</Button>
                </div>
              ) : shownFrame ? (
                <>
                  {/* 按 id 从小到大排（旧页、眼前这页、正在载入的），React 不挪 iframe 的位置：挪了会重新载入。 */}
                  {[leavingFrame, shownFrame, loadingFrame, spareFrame].filter((frame): frame is PreviewFrame => frame !== null).sort((a, b) => a.id - b.id).map((frame) => (
                  <iframe
                    key={frame.id}
                    ref={frame === shownFrame ? iframeRef : frame === loadingFrame ? loaderRef : frame === spareFrame ? spareRef : undefined}
                    title={frame === shownFrame ? '草稿卷 A4 预览' : frame === loadingFrame ? '草稿卷 A4 预览（正在载入新分页）' : frame === spareFrame ? '草稿卷 A4 预览（另一种纸型，备用）' : '草稿卷 A4 预览（上一版）'}
                    srcDoc={frame.html}
                    onLoad={frame === shownFrame ? handleIframeLoad : frame === loadingFrame ? () => handleLoaderLoad(frame.id) : frame === spareFrame ? () => handleSpareLoad(frame.id) : undefined}
                    onAnimationEnd={frame === leavingFrame ? () => dropLeavingFrame(frame.id) : undefined}
                    tabIndex={frame === shownFrame ? undefined : -1}
                    aria-hidden={frame === shownFrame ? undefined : true}
                    className={frame === shownFrame ? undefined : frame === loadingFrame ? (frame.a3 !== shownFrame.a3 ? 'draft-preview-loader is-prepaint' : 'draft-preview-loader') : frame === spareFrame ? 'draft-preview-spare' : previewFrames.leavingSoft ? 'draft-preview-leaving is-soft' : 'draft-preview-leaving'}
                    style={{
                      ...(frame === leavingFrame && previewFrames.leavingShift ? { translate: `0 ${previewFrames.leavingShift}px` } : null),
                      height: `${nativeContentHeight}px`,
                      // a3-imposition (plan.md Must Do 2): the iframe's own
                      // CSS width is fixed to the imposition's native
                      // (unscaled) face width — see draftPaperPreviewHtml.ts's
                      // A3_FACE_NATIVE_WIDTH_PX doc comment — so the SAME
                      // transform:scale mechanism the a4 branch already uses
                      // (never touched below) also shrinks a3's wider content
                      // to fit. a4 branch is byte-identical to before this cut.
                      // 纸边的软投影要整条画出来：iframe 两侧各多出 PREVIEW_SHADOW_GUTTER_PX，
                      // 再用负的 margin-left 拉回，纸还落在原来的位置，投影不被 iframe 边切成一道硬边
                      // （Owner 2026-12-05：整卷页纸边那种渐变）。
                      ...previewFrameGeometry(frame.a3, scaleFor(frame.a3), previewBoxWidth, frame === shownFrame ? formFlipWiden : 0),
                    }}
                  />
                  ))}
                  {/* 走查卡点 2（Owner 2026-11-14 第四节第 2 条）：重排期间旧卷面
                      留着，上面盖一层遮罩和一行字；没成功时去掉遮罩，留旧卷面，写
                      一行原因和「重试」。遮罩挂在 .draft-a4-sheet 上、iframe 外面，
                      不进卷面，也不进服务器出的打印稿和 PDF。 */}
                  {/* 淡出时读屏不再念它（aria-hidden），也不再挡着点旧卷面（.is-leaving 去掉 pointer-events）；淡完 hidden。 */}
                  {/* 改动存上了、卷面没刷新（previewOutdated）：旧卷面也压暗（.is-outdated），删掉的题组看着不像还在卷上。 */}
                  <div
                    className={`draft-a4-wait${waitShown === 'waiting' ? ' is-waiting' : ''}${waitShown === 'waiting' && slowShown ? ' is-slow' : ''}${waitShown === 'failed' && previewOutdated ? ' is-outdated' : ''}${waitLeaving ? ' is-leaving' : ''}`}
                    hidden={waitShown === null}
                    aria-hidden={waitLeaving || undefined}
                  >
                    {/* 共用提示行的 over 放法（垫桌色、e1）；sticky 的位置仍由 .draft-a4-wait-line 给。 */}
                    {/* 「正在重排」那一行不再盖在卷面上，挪进了选中工具条（见上面 draft-object-toolbar-wait）。 */}
                    {waitShown === 'failed' && paginationError && previewOutdated ? (
                      // 改动已保存、卷面没刷新：先说存上了（顶栏也这么写），再说下面是旧卷面，给「重试」。
                      <Notice
                        kind="error"
                        placement="over"
                        className="draft-a4-wait-line draft-a4-outdated-line"
                        detail={paginationError.retry
                          ? paginationError.detail
                          : [paginationError.lead, paginationError.detail].filter(Boolean).join('：')}
                        action={paginationError.retry
                          ? { label: '重试', icon: <RotateCcw size={16} aria-hidden="true" />, onClick: paginationError.retry }
                          : undefined}
                      >
                        已保存，卷面没刷新，下面还是改之前的样子
                      </Notice>
                    ) : waitShown === 'failed' && paginationError ? (
                      // 卷面没变（比如只换了 A4 / A3）时排卷面没成功：下面的卷面就是现在的内容，不说「改之前」。
                      <Notice
                        kind="error"
                        placement="over"
                        className="draft-a4-wait-line"
                        detail={paginationError.detail}
                        action={{ label: '重试', icon: <RotateCcw size={16} aria-hidden="true" />, onClick: () => setPaginationRetry((count) => count + 1) }}
                      >
                        {paginationError.lead}
                      </Notice>
                    ) : null}
                  </div>
                </>
              ) : renderedPaginationKey === paginationKey && paginationStatus === 'error' && paginationError ? (
                <div className="draft-a4-empty">
                  <Notice
                    kind="error"
                    detail={paginationError.detail}
                    action={paginationError.retry ? { label: '重试', icon: <RotateCcw size={16} aria-hidden="true" />, onClick: paginationError.retry } : undefined}
                  >
                    {paginationError.lead}
                  </Notice>
                </div>
              ) : (
                // 等待第四轮（2026-11-15）：原来是纸的位置正中一行「正在生成分页预览」（.draft-a4-empty 里的 Notice），
                // 换成一张 A4 的灰块，和打开时的灰块同一段门槛（sheetPhase），读完草稿卷不重新等 300ms。
                // 那一句仍给读屏（ux 走查脚本按字找）。
                <div className="draft-a4-skeleton" role="status" aria-busy="true">
                  <span className="visually-hidden">正在生成分页预览</span>
                  {sheetPhase === 'waiting' && <DraftSheetSkeleton />}
                </div>
              )}
            </div>

            {/* 「选中一组」：每一组一个选中框（平时不显示；悬停 1px 30%，选中 1.5px 不透明雾蓝，只渐变透明度；框上不写字），
                跨页的组每一截一个。框上不写字（Owner 2026-12-11 去掉小签），名字只在操作带和结构栏高亮行。 */}
            {nonMissingItems.map((item) => {
              const geometry = groupGeometry[item.groupId]
              if (!geometry) return null
              const state = item.groupId === selectedGroupId ? 'selected' : item.groupId === hoverGroupId ? 'hover' : 'none'
              const others = [...nonMissingItems.flatMap((other) => (other.groupId === item.groupId ? [] : groupGeometry[other.groupId]?.blocks ?? [])), ...(geometry.obstacles ?? [])]
              return geometry.blocks.map((block, index) => {
                const box = selectionRingBox(block, others)
                return (
                <span
                  key={`${item.id}-${index}`}
                  aria-hidden="true"
                  className="eqb-selection-ring draft-selection-ring"
                  data-ring-group-id={item.groupId}
                  data-state={state}
                  style={{
                    top: `${box.top}px`,
                    left: `${box.left}px`,
                    width: `${box.width}px`,
                    height: `${box.height}px`,
                  }}
                />
                )
              })
            })}
          </div>
            {/* 视图条（2026-12-10）：纸栏右下角，滚动时停在视口底上。缩放三档 + −、+，正在看第几页。 */}
            {/* 手机：角上一个小页码，不放视图条。 */}
            {phone && draftPaper.items.length > 0 && (
              <div className="draft-phone-page-slot">
                <DraftPhonePageBadge page={pageCountReady ? Math.min(viewPage, pageCount) : null} pageCount={pageCountReady ? pageCount : null} />
              </div>
            )}
            {!phone && draftPaper.items.length > 0 && (
              <div className="draft-view-dock-slot" data-toast-clearance="">
                <ViewDock
                  presets={ZOOM_PRESETS}
                  preset={zoom === 'fit' || zoom === 'page' ? zoom : zoom === 1 ? '1' : null}
                  onPreset={(value) => requestZoom(value === '1' ? 1 : value as ZoomSetting)}
                  onStep={stepZoom}
                  canZoomOut={previewScale > ZOOM_MIN + 0.001}
                  canZoomIn={previewScale < ZOOM_MAX - 0.001}
                  scale={previewScale}
                  page={pageCountReady ? Math.min(viewPage, pageCount) : null}
                  pageCount={pageCountReady ? pageCount : null}
                />
              </div>
            )}
          </div>

          {/* 右侧栏（2026-12-10）：卷面设置、换篇轮流用这一栏，打开时纸往左让；窄屏是盖在纸上的抽屉。
              手机上没有：设置是底部标签，换篇是全屏的底部面板（下面 phoneSwapSheet）。 */}
          {!phone && (
          <SidePanel
            side="right"
            id={sidePanelMode === 'swap' ? 'draft-swap-panel' : sidePanelMode === 'add' ? 'draft-add-panel' : 'draft-settings-panel'}
            className={`draft-side-panel${swapSeedItem ? ' draft-paper-rail--swap' : ''}${panelCover.right ? ' is-covering' : ''}`}
            open={sidePanelOpen}
            title={swapSeedItem ? `换篇 · ${draftItemLabel(draftPaper.items, swapSeedItem)}` : sidePanelMode === 'add' ? '加题' : '卷面设置'}
            width={SIDE_PANEL_WIDTH}
            dockFrom={STRUCTURE_DOCK_FROM}
            stickyTop={DESK_STICKY_TOP}
            onClose={closeSidePanel}
            closeLabel={swapSeedItem ? '收起换篇' : sidePanelMode === 'add' ? '收起加题' : '收起卷面设置'}
            actions={swapSeedItem ? (
              <InfoButton question="怎么配的？" topic="相似篇章配法">
                <SimilarRecipeInfo summary={similarPassagesRecipeSummary(swapSeedItem.questionGroup?.groupType || 'reading')} />
              </InfoButton>
            ) : undefined}
          >
            {swapSeedItem && swapRequest ? (
              <DraftPaperSwapDrawer
                bare
                seedTitle={draftItemLabel(draftPaper.items, swapSeedItem)}
                recipeSummary={similarPassagesRecipeSummary(swapSeedItem.questionGroup?.groupType || 'reading')}
                request={swapRequest}
                existingGroupIds={draftGroupIds}
                questionGroupById={new Map([
                  ...questionGroupById,
                  ...(swapRequest.status === 'ready' ? swapRequest.data.groupCards ?? [] : [])
                    .map(card => [card.id, card] as const),
                ])}
                onCollapse={closeSidePanel}
                onRetry={handleSwapRetry}
                onReplace={(groupId) => void applySwapReplace(groupId)}
                onAdd={(groupId) => void applySwapAdd(groupId)}
              />
            ) : sidePanelMode === 'add' ? (
              <DraftAddPanel
                questionGroups={allQuestionGroups}
                existingGroupIds={draftGroupIds}
                draftPaperId={draftPaper.id}
                actions={panelAddActions}
              />
            ) : settingsBody}
          </SidePanel>
          )}
        </section>
      </main>

      {phone && (
        <>
          {phoneGroupSheet}
          {/* 手机换篇：共享 DockedSheet 的半屏 / 全屏两档，打开就是全屏；往下拖走、点收起都是收起换篇。 */}
          {swapSeedItem && swapRequest && (
            <DockedSheet
              key={`swap-${swapSeedItem.id}`}
              label={`换篇 · ${draftItemLabel(draftPaper.items, swapSeedItem)}`}
              className="draft-phone-swap-sheet draft-paper-rail--swap"
              snap={phoneSwapSnap}
              snaps={['half', 'full']}
              hints={{ half: '', full: '' }}
              onSnapChange={(next) => (next === 'peek' ? handleSwapCollapse() : setPhoneSwapSnap(next))}
              onDismiss={handleSwapCollapse}
              peek={(
                <div className="draft-phone-sheet-head">
                  <p className="draft-phone-sheet-title"><span className="draft-phone-sheet-name">换篇 · {draftItemLabel(draftPaper.items, swapSeedItem)}</span></p>
                  <InfoButton question="怎么配的？" topic="相似篇章配法">
                    <SimilarRecipeInfo summary={similarPassagesRecipeSummary(swapSeedItem.questionGroup?.groupType || 'reading')} />
                  </InfoButton>
                </div>
              )}
            >
              <DraftPaperSwapDrawer
                bare
                seedTitle={draftItemLabel(draftPaper.items, swapSeedItem)}
                recipeSummary={similarPassagesRecipeSummary(swapSeedItem.questionGroup?.groupType || 'reading')}
                request={swapRequest}
                existingGroupIds={draftGroupIds}
                questionGroupById={new Map([
                  ...questionGroupById,
                  ...(swapRequest.status === 'ready' ? swapRequest.data.groupCards ?? [] : [])
                    .map(card => [card.id, card] as const),
                ])}
                onCollapse={handleSwapCollapse}
                onRetry={handleSwapRetry}
                onReplace={(groupId) => void applySwapReplace(groupId)}
                onAdd={(groupId) => void applySwapAdd(groupId)}
              />
            </DockedSheet>
          )}
          <DraftPhoneTabs value={phoneTab} onChange={switchPhoneTab} />
        </>
      )}

      {/* 撤销、刚保存这类临时提示：共用构件 shared-ui/Toast（2026-11-15，原来是共用提示行的 floating 放法）。
          白底、e3、视口底部正中；一次只显示一条（新的一条顶掉旧的，旧的那条的撤销快照跟着清掉）；
          鼠标停在上面、焦点在里面时不消失。停留时长照原来：撤销 8 秒、刚加入 2.2 秒、刚保存 6 秒。
          类名 draft-undo-toast 留作脚本挂钩。 */}
      {/* C8 (trust-cracks) — 措辞：题组仍在题库里，撤销只是撤回本卷的移出动作，不说「删除」。 */}
      <Toast
        message={removedItem ? (removedEarlier.length > 0 ? `已移出 ${removedEarlier.length + 1} 组` : '题组已移出') : null}
        token={removedItem}
        kind="undo"
        duration={8000}
        className="draft-undo-toast"
        action={{ label: '撤销', icon: <RotateCcw size={16} aria-hidden="true" />, onClick: () => undoDelete() }}
        onClose={() => {
          setRemovedItem(null)
          setRemovedEarlier([])
        }}
      />
      {/* BUB-376 第 3 步：排版没成功、已退回卷面上那一版。不自己消失（Owner 2026-12-06），「重试」再做一遍。 */}
      <Toast
        message={rollbackToast ? '没排成，已恢复' : null}
        token={rollbackToast?.at}
        kind="error"
        duration={null}
        className="draft-undo-toast draft-rollback-toast"
        action={rollbackToast?.reverted ? { label: '重试', icon: <RotateCcw size={16} aria-hidden="true" />, onClick: retryRolledBack } : undefined}
        onClose={() => setRollbackToast(null)}
      />
      {/* 排序没存上（BUB-467）：整批退回，「重试」按原来那次再排一遍；不自己消失。 */}
      <Toast
        message={orderFailToast?.text ?? null}
        token={orderFailToast?.at}
        kind="error"
        duration={null}
        className="draft-undo-toast draft-order-fail-toast"
        action={orderFailToast ? { label: '重试', icon: <RotateCcw size={16} aria-hidden="true" />, onClick: () => {
          const problem = orderFailToast.problem
          setOrderFailToast(null)
          void retryOrder(problem)
        } } : undefined}
        onClose={() => setOrderFailToast(null)}
      />
      {/* 手机：每做一步的「已下移 阅读 B · 撤销」（BUB-467，见 recordHistory）。点撤销 = 撤销栈退一步。 */}
      <Toast
        message={formFailToast?.text ?? null}
        token={formFailToast?.at}
        kind="error"
        duration={6000}
        className="draft-undo-toast draft-form-fail-toast"
        onClose={() => setFormFailToast(null)}
      />
      <Toast
        message={stepToast?.text ?? null}
        token={stepToast?.at}
        kind="undo"
        duration={5000}
        className="draft-undo-toast draft-step-toast"
        action={{ label: '撤销', icon: <RotateCcw size={16} aria-hidden="true" />, onClick: () => {
          setStepToast(null)
          void runHistory('undo')
        } }}
        onClose={() => setStepToast(null)}
      />
      {/* 撤销 / 重做之后的一句（BUB-467）：「已撤销：下移 阅读 B」。共用 Toast，读屏也念；2.2 秒。 */}
      <Toast
        message={historyNote?.text ?? null}
        token={historyNote?.at}
        kind="success"
        duration={2200}
        className="draft-undo-toast draft-history-toast"
        onClose={() => setHistoryNote(null)}
      />
      {/* similar-workbench-swap (E7, plan.md "替换这篇...可撤销"). */}
      <Toast
        message={replaceUndoSnapshot ? '已替换这篇' : null}
        token={replaceUndoSnapshot}
        kind="undo"
        duration={8000}
        className="draft-undo-toast"
        action={{ label: '撤销', icon: <RotateCcw size={16} aria-hidden="true" />, onClick: () => void undoSwapReplace() }}
        onClose={() => setReplaceUndoSnapshot(null)}
      />
      {/* similar-workbench-swap (E7, plan.md "加入...沿用「已加入」语言，无撤销"). */}
      <Toast
        message={swapAddToast?.text ?? null}
        token={swapAddToast?.at}
        kind="success"
        duration={2200}
        className="draft-undo-toast"
        onClose={() => setSwapAddToast(null)}
      />
      <Toast
        message={savedToast?.text ?? null}
        token={savedToast?.at}
        kind="success"
        duration={6000}
        className="draft-undo-toast"
        action={(props.onOpenSavedPdfs ?? shellNav.onOpenMySpace) ? {
          label: '查看个人空间',
          onClick: () => {
            setSavedToast(null)
            ;(props.onOpenSavedPdfs ?? shellNav.onOpenMySpace)?.()
          },
        } : undefined}
        onClose={() => setSavedToast(null)}
      />
      {/* 构件厂 2026-11-14：换成共用 Dialog（shared-ui/Dialog.tsx）。开关、焦点、Esc、背后不能滚、入退场都在构件里；
          原来头上的「关闭」字键换成右上角的关闭键（读屏名字仍是「关闭」）。「取消」墨字、「保存」石板墨填充照旧
          （这一页的雾薄荷主键给了顶栏「导出」，DESIGN.md §2 每页一处）。「新建」是正文里的键，墨字带图标、大号 36。
          「学生卷/答案存到个人空间」选中后 Menu 先把焦点还给「导出」，对话框关上时回到那里。 */}
      <Dialog
        open={spaceDialogOpen}
        onClose={() => setSpaceDialogOpen(false)}
        title={`保存${DRAFT_PAPER_PRODUCTS[spaceProduct]}到个人空间`}
        closeLabel="关闭"
        className="draft-save-space-dialog"
        bodyClassName="draft-save-space-body"
        onSubmit={(event) => {
          event.preventDefault()
          void saveToMySpace()
        }}
        cancel={{ label: '取消' }}
        confirm={{
          // 保存中：键上的字不换、不变淡，用 Button busy（DESIGN.md §5 Waiting）。
          label: '保存',
          busy: spaceStatus === 'saving',
          disabled: draftPaper.items.length === 0,
        }}
      >
        {/* 字段构件（shared-ui/Field.tsx）：三个都是大号 36，和旁边「新建」大号键同高。「新建文件夹」原来只有读屏标签，照旧 hideLabel。 */}
        <TextField label="文件名" size="lg" value={spaceFileName} onChange={(event) => setSpaceFileName(event.target.value)} />
        {/* 在读文件夹（等待第七轮 2026-11-15，原来是表单下面一行「正在读取文件夹」，读完那行一收、对话框跟着变矮）：
            「文件夹」标签照旧，下拉的位置画一块灰（SkeletonOver 垫一个同款大号下拉撑出 36 高），门槛内只占位置不出灰。
            读屏念一句「正在读取文件夹」。读完灰块换成真下拉，同一个位置、同样高，对话框不动。 */}
        {spaceFoldersWaiting ? (
          <Field label="文件夹" labelledByControl>
            {() => (
              <>
                {/* 只给读屏的一句（.visually-hidden 绝对定位，不占 flex 的位置）。 */}
                <span className="visually-hidden" role="status">正在读取文件夹</span>
                <SkeletonOver show={spaceFoldersPhase === 'waiting'}>
                  <span className="eqb-field-select" data-size="lg"><select className="eqb-field-control" data-size="lg" tabIndex={-1} /></span>
                </SkeletonOver>
              </>
            )}
          </Field>
        ) : (
          <SelectField
            label="文件夹"
            size="lg"
            value={spaceFolderId}
            onChange={(event) => setSpaceFolderId(event.target.value)}
            options={[{ value: '', label: '未归档' }, ...spaceFolders.map((folder) => ({ value: folder.id, label: folder.name }))]}
          />
        )}
        <div className="draft-new-folder-row">
          <TextField
            label="新建文件夹"
            hideLabel
            size="lg"
            value={spaceNewFolderName}
            onChange={(event) => setSpaceNewFolderName(event.target.value)}
            placeholder="新建文件夹"
          />
          <Button
            tone="strong"
            size="lg"
            icon={<FolderPlus size={16} />}
            onClick={createFolderInDialog}
            disabled={!spaceNewFolderName.trim() || spaceStatus === 'saving'}
          >
            新建
          </Button>
        </div>
        {spaceStatus === 'error' && !spaceFoldersWaiting && <Notice kind="error" className="draft-error">{spaceMessage}</Notice>}
      </Dialog>
    </div>
    </>
  )
}
