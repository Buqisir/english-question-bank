import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Archive, ArrowLeft, DictionaryLookup, Headphones, PaperCheck, VocabularyNotebook, VocabularyReview, LogOut, Pencil, Settings } from '../icons'
import { Button } from '../shared-ui/Button.tsx'
import { FluidHoverList } from './FluidHoverList.tsx'
import { pageColumnProps, type PageWidth } from '../shared-ui/pageColumnProps.ts'

/* BRAND.md §3.1: the logo mark is drawn at 20px tall. On 1x screens the
   hand-placed 32-grid pixel version is crisper than the scaled-down vector;
   2x and above get the vector. Decorative: the site name beside it is the
   accessible label. */
function BrandMark(): ReactNode {
  return (
    <img
      className="topbar-brand-mark"
      src="/brand/mark-32.png"
      srcSet="/brand/mark-32.png 1x, /brand/mark.svg 2x"
      width={32}
      height={20}
      alt=""
      aria-hidden="true"
    />
  )
}

/* BRAND.md §3.1, 第 121 条: the home topbar's site name is the wordmark image.
   Same 1x / 2x split as the mark: 1x screens get the hand-drawn 15px pixel
   version, 2x and above the vector. Both sit in a 31×20 box as tall as the
   mark, so the glyphs land on whole pixels next to it. Sub pages keep the
   plain-text site name (muted 13px, the paper title leads there). */
function BrandWordmark(): ReactNode {
  return (
    <img
      className="topbar-brand-wordmark"
      src="/brand/wordmark-15.png"
      srcSet="/brand/wordmark-15.png 1x, /brand/wordmark.svg 2x"
      width={31}
      height={20}
      alt="獭石"
    />
  )
}

/* ui-shell-unify CR MF-1 disposition: the topbar deliberately does NOT
   carry page workspace tools. Tool-heavy pages (draft workbench) keep
   their own sticky tool card below the shell bar so tools stay near the
   content while scrolling; the shell bar stays uniform across pages.
   workbench-header-unify (2026-07-14): draft workbench retired that sticky
   tool card and moved into this bar instead — see `actionsSlot` /
   `pageTitleEditable` below. Both are opt-in props; every other sub page
   passes neither and renders byte-identical to before this cut. */

export type AppTopbarNav = {
  user: { username: string } | null
  onLogout: () => void
  onOpenVocabularyReview?: () => void
  onOpenVocabularyNotebook?: () => void
  onOpenMySpace?: () => void
  onOpenListeningNotebooks?: () => void
  /* 獭獭词典（BUB-332，Owner 2026-12-03 定进顶栏）。 */
  onOpenDictionary?: () => void
  /* 试卷审核（BUB-332）：只给管理账号传，别的账号顶栏上没有这一项。 */
  onOpenOpsReview?: () => void
  /* 当前在哪一页：这一项照样留在顶栏（不在自己页上消失），图标用实心、aria-current="page"（DESIGN §5 Navigation「激活项 variant="fill"」）。
     没传它的处理函数时点了不动；传了就照常走（比如从一张生词纸回到生词本列表）。 */
  currentNav?: 'vocabulary-notebook' | 'vocabulary-review' | 'my-space' | 'listening-notebooks' | 'dictionary'
  showAdmin?: boolean
  adminActive?: boolean
  onToggleAdmin?: () => void
}

export type AppTopbarProps = AppTopbarNav & {
  variant?: 'home' | 'sub'
  /* Sub pages: current page context shown next to the wordmark
     (e.g. 草稿卷 / 个人空间 / 卷名 · 题组名). */
  pageTitle?: string
  /* Sub pages: navigate back to the find-questions home. The label is
     fixed to 返回找题 across the whole app; the wordmark uses the same
     handler. */
  onBack?: () => void
  /* home-blank 硬契约 — 词标: the home list view (静止/浏览态, both) moves
     the wordmark into ConciergeDesk's centered stage and hides this bar's
     left brand block instead. Detail view and every sub page pass this as
     false/undefined — zero visual change there. */
  hideBrand?: boolean
  /* workbench-header-unify Locked Decision 2: opts pageTitle into
     click-to-edit (hover reveals a pencil hint, click swaps to an input,
     blur/Enter commits via onPageTitleChange, Escape cancels). AppTopbar
     only owns the uncommitted edit buffer — it holds zero business logic
     about what a "title" means or how it persists; the caller's callback
     is the existing save path (e.g. draft workbench's `updateTitle`). */
  pageTitleEditable?: boolean
  onPageTitleChange?: (nextTitle: string) => void
  /** Editable titles: called when an edit is committed empty (the title stays as it was). */
  onPageTitleEmpty?: () => void
  /** A short line beside the title, e.g. 「卷名不能空」 after an empty edit. */
  pageTitleHint?: string
  /** Editable titles: most characters an edit keeps. */
  pageTitleMaxLength?: number
  /** Optional document status, kept beside its title rather than in a menu. */
  pageStatus?: ReactNode
  /* workbench-header-unify Locked Decision 2/5: page-owned action controls
     (e.g. draft workbench's ⋯ menu / 学生版·教师版 / A4·A3 / 导出), rendered
     verbatim in the actions row before the global actions with a divider.
     AppTopbar does not interpret this content. undefined (every page but
     the draft workbench) = no divider, no extra markup, zero change. */
  actionsSlot?: ReactNode
  /* 版心（DESIGN.md §5「版心」，Owner 2026-12-07 定）：顶栏和本页正文栏同宽同左边线，传和正文 PageColumn 同一档。
     不传 = 铺满整页、左右各 24：只给纸面页（整卷、草稿卷、生词本打开的那张纸）。 */
  pageWidth?: PageWidth
  /* 任务模式（Owner 2026-12-07 定「任务中收起」）：进了一件连续的事（过词进行中、趣味练习），顶栏只留
     「← 退出 · 任务名 · 进度」，主导航、头像和「退出登录」都收起来；回到入口页时照常显示。
     不做鼠标移上去再出（平板、手机没有鼠标，一闪一闪更打扰），出去只走这个明确的退出键。
     调研：Moodle 安全窗口 secure 布局、Monkeytype 专注模式、Anki 复习态顶栏、Open edX 课程顶栏。 */
  task?: AppTopbarTask
}

export type AppTopbarTask = {
  /** 退出键的字，比如「退出过词」「返回生词组」。 */
  exitLabel: string
  onExit: () => void
  exitDisabled?: boolean
  /** 任务名，比如「过生词」。 */
  title: string
  /** 任务名后面的一小段位置，比如「默认学生 · Day 1」。 */
  detail?: ReactNode
  /** 靠右的进度，比如「第 12 词」。 */
  progress?: ReactNode
}

export function AppTopbar(props: AppTopbarProps): ReactNode {
  const variant = props.variant ?? 'sub'
  // 导航键全站一个大小（Owner 2026-11-16 定顶栏统一 48）：原来首页找题台单独用 lg（高 36），由 navSize 参数传进来，已拿掉。
  const navSize = 'sm'
  const [editingTitle, setEditingTitle] = useState(false)
  // Uncommitted edit buffer — only meaningful while editingTitle is true.
  // Seeded from props.pageTitle at the moment editing starts (startTitleEdit
  // below), not synced continuously, so this never needs a setState-in-effect
  // to stay caught up with an external prop (react-hooks/set-state-in-effect).
  const [titleDraft, setTitleDraft] = useState('')
  const titleInputRef = useRef<HTMLInputElement | null>(null)
  const originalTitleRef = useRef('')

  useEffect(() => {
    if (!editingTitle) return
    // 点进去就全选（Chakra UI Editable 的 selectAllOnFocus）：改名多半是整个换掉，直接打字就替换。
    titleInputRef.current?.focus()
    titleInputRef.current?.select()
  }, [editingTitle])

  function startTitleEdit() {
    const original = props.pageTitle ?? ''
    originalTitleRef.current = original
    setTitleDraft(original)
    setEditingTitle(true)
  }

  function commitTitleEdit() {
    const next = titleDraft.trim().replace(/\s+/g, ' ')
    setEditingTitle(false)
    if (!next) {
      props.onPageTitleEmpty?.()
      return
    }
    if (next !== originalTitleRef.current.trim() && next !== props.pageTitle) {
      props.onPageTitleChange?.(next)
    }
  }

  function cancelTitleEdit() {
    setEditingTitle(false)
  }

  if (props.task) {
    const task = props.task
    const taskClass = 'topbar topbar-sub topbar-task'
    return (
      <header {...(props.pageWidth ? pageColumnProps(props.pageWidth, taskClass) : { className: taskClass })}>
        <div className="topbar-brand">
          <Button className="topbar-task-exit" tone="subtle" size="sm" icon={<ArrowLeft size={16} />}
            onClick={task.onExit} disabled={task.exitDisabled}>
            {task.exitLabel}
          </Button>
          <div className="topbar-identity topbar-task-identity">
            <span className="topbar-page-title">{task.title}</span>
            {task.detail && (
              <>
                <span className="topbar-page-sep" aria-hidden="true">·</span>
                <span className="topbar-task-detail">{task.detail}</span>
              </>
            )}
          </div>
        </div>
        {task.progress && <span className="topbar-task-progress">{task.progress}</span>}
      </header>
    )
  }

  return (
    <header {...(props.pageWidth
      ? pageColumnProps(props.pageWidth, variant === 'home' ? 'topbar' : 'topbar topbar-sub')
      : { className: variant === 'home' ? 'topbar' : 'topbar topbar-sub' })}>
      <div className="topbar-brand">
        {props.onBack && variant === 'sub' && (
          <Button className="topbar-back" tone="subtle" size="sm" icon={<ArrowLeft size={16} />} onClick={props.onBack}>
            返回找题
          </Button>
        )}
        {variant === 'home' ? (
          !props.hideBrand && (
            <div className="topbar-identity">
              <BrandMark />
              <BrandWordmark />
            </div>
          )
        ) : (
          <div className="topbar-identity">
            <BrandMark />
            <span className="topbar-brand-title">獭石</span>
            {props.pageTitleEditable ? (
              editingTitle ? (
                <>
                  {props.pageTitle && <span className="topbar-page-sep" aria-hidden="true">·</span>}
                  {/* 输入框和平时的字同一个大小、同一个位置（Atlassian Inline edit：看的样子和改的样子一样大）；
                      宽度跟着字走：隐形的同字 span 和输入框叠在同一格里，格子按 span 撑开。 */}
                  <span className="topbar-page-title-field" data-value={titleDraft || ' '}>
                  <input
                    ref={titleInputRef}
                    className="topbar-page-title-input"
                    value={titleDraft}
                    maxLength={props.pageTitleMaxLength}
                    size={1}
                    onChange={(event) => setTitleDraft(event.target.value)}
                    onBlur={commitTitleEdit}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        commitTitleEdit()
                      } else if (event.key === 'Escape') {
                        event.preventDefault()
                        cancelTitleEdit()
                      }
                    }}
                    aria-label="草稿卷标题"
                  />
                  </span>
                </>
              ) : (
                props.pageTitle && (
                  <>
                    <span className="topbar-page-sep" aria-hidden="true">·</span>
                    <button
                      type="button"
                      className="topbar-page-title topbar-page-title-editable"
                      onClick={startTitleEdit}
                      title="点击改卷名"
                      aria-label={`卷名：${props.pageTitle}，点击修改`}
                    >
                      <span className="topbar-page-title-text">{props.pageTitle}</span>
                      <Pencil aria-hidden="true" className="topbar-page-title-pencil" size={12} />
                    </button>
                  </>
                )
              )
            ) : (
              props.pageTitle && (
                <>
                  <span className="topbar-page-sep" aria-hidden="true">·</span>
                  <span className="topbar-page-title">{props.pageTitle}</span>
                </>
              )
            )}
            {props.pageTitleHint && <span className="topbar-page-title-hint" role="status">{props.pageTitleHint}</span>}
            {props.pageStatus}
          </div>
        )}
      </div>
      {/* 页面塞进来的按钮（actionsSlot）还是 .ghost-button，等那些页面迁移时再换；
          所以悬停灰块两种都认。「管理」和「退出」中间隔着头像和用户名：鼠标在它们上面时灰块淡出，
          不留在旁边的键上（gapMax，键之间平常只空 4–10px）。 */}
      <FluidHoverList as="div" axis="x" className="topbar-actions" itemSelector=".ghost-button, .eqb-button" gapClick={false} gapMax={16}>
        {props.actionsSlot && (
          <>
            <span className="topbar-actions-page">{props.actionsSlot}</span>
            <span aria-hidden="true" className="topbar-actions-divider" />
          </>
        )}
        {(props.onOpenVocabularyNotebook || props.currentNav === 'vocabulary-notebook') && (
          <Button
            size={navSize}
            icon={<VocabularyNotebook size={16} variant={props.currentNav === 'vocabulary-notebook' ? 'fill' : 'line'} />}
            onClick={props.onOpenVocabularyNotebook}
            aria-current={props.currentNav === 'vocabulary-notebook' ? 'page' : undefined}
          >
            生词本
          </Button>
        )}
        {(props.onOpenVocabularyReview || props.currentNav === 'vocabulary-review') && (
          <Button
            size={navSize}
            icon={<VocabularyReview size={16} variant={props.currentNav === 'vocabulary-review' ? 'fill' : 'line'} />}
            onClick={props.onOpenVocabularyReview}
            aria-current={props.currentNav === 'vocabulary-review' ? 'page' : undefined}
          >
            过生词
          </Button>
        )}
        {(props.onOpenMySpace || props.currentNav === 'my-space') && (
          <Button
            size={navSize}
            icon={<Archive size={16} variant={props.currentNav === 'my-space' ? 'fill' : 'line'} />}
            onClick={props.onOpenMySpace}
            aria-current={props.currentNav === 'my-space' ? 'page' : undefined}
          >
            个人空间
          </Button>
        )}
        {(props.onOpenListeningNotebooks || props.currentNav === 'listening-notebooks') && (
          <Button
            size={navSize}
            icon={<Headphones size={16} variant={props.currentNav === 'listening-notebooks' ? 'fill' : 'line'} />}
            onClick={props.onOpenListeningNotebooks}
            aria-current={props.currentNav === 'listening-notebooks' ? 'page' : undefined}
          >
            听力题本
          </Button>
        )}
        {(props.onOpenDictionary || props.currentNav === 'dictionary') && (
          <Button
            size={navSize}
            icon={<DictionaryLookup size={16} variant={props.currentNav === 'dictionary' ? 'fill' : 'line'} />}
            onClick={props.onOpenDictionary}
            aria-current={props.currentNav === 'dictionary' ? 'page' : undefined}
          >
            獭獭词典
          </Button>
        )}
        {props.onOpenOpsReview && (
          <Button size={navSize} icon={<PaperCheck size={16} />} onClick={props.onOpenOpsReview}>
            试卷审核
          </Button>
        )}
        {props.showAdmin && props.onToggleAdmin && (
          <Button
            size={navSize}
            icon={<Settings size={16} variant={props.adminActive ? 'fill' : 'line'} />}
            onClick={props.onToggleAdmin}
            aria-pressed={props.adminActive}
          >
            {props.adminActive ? '退出管理' : '管理'}
          </Button>
        )}
        {props.user && (
          <span className="topbar-user-group">
            {/* BRAND.md §7 第 105 条：默认头像是獭獭，不再用深薄荷底的首字母。 */}
            <img className="topbar-avatar" src="/brand/avatar.svg" alt="" aria-hidden="true" />
            <span className="topbar-username">{props.user.username}</span>
            <Button size={navSize} icon={<LogOut size={16} />} onClick={props.onLogout}>
              退出
            </Button>
          </span>
        )}
      </FluidHoverList>
    </header>
  )
}
