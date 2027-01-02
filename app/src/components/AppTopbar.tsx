import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Armchair, ArrowLeft, OtterDictionary, PaperCheck, LogOut, Pencil, QuestionBank, Settings } from '../icons'
import { Button, ButtonLink } from '../shared-ui/Button.tsx'
import { inAppLinkClick } from '../shared-ui/linkClick.ts'
import { programmaticFocusTarget } from '../shared-ui/focusAfterRemoval.ts'
import { Menu, type MenuEntry } from '../shared-ui/Menu.tsx'
import { FluidHoverList } from './FluidHoverList.tsx'
import { backLabel, readBackOrigin } from './backOrigin.ts'
import { pageColumnProps, type PageWidth } from '../shared-ui/pageColumnProps.ts'

/* BRAND.md §3.1: the logo mark is drawn at 20px tall. On 1x screens the
   hand-placed 32-grid pixel version is crisper than the scaled-down vector;
   2x and above get the vector. Decorative: the site name beside it is the
   accessible label. */
function BrandMark(): ReactNode {
  // 画成背景图，不用 <img>（全站过渡一期 BUB-499，Fable 验收 A）：换页时顶栏会跟着新页重挂，新挂的 <img>
  // 哪怕图在缓存里也要空一帧（手机胶片 843ms 标志和头像都没了）；背景图在缓存里时第一帧就画上。1x / 2x 照旧，见 AppTopbar.css。
  return <span className="topbar-brand-mark" aria-hidden="true" />
}

/* BRAND.md §3.1, 第 121 条: the home topbar's site name is the wordmark image.
   Same 1x / 2x split as the mark: 1x screens get the hand-drawn 15px pixel
   version, 2x and above the vector. Both sit in a 31×20 box as tall as the
   mark, so the glyphs land on whole pixels next to it. Sub pages keep the
   plain-text site name (muted 13px, the paper title leads there). */
function BrandWordmark(): ReactNode {
  return <span className="topbar-brand-wordmark" role="img" aria-label="獭石" />
}

/** 标志和「獭石」合成一个回首页的真链接（BUB-803）；已经在首页（没传 onGoHome）时只是标志，不能点。 */
function BrandHome({ onGoHome, children }: { onGoHome?: () => void; children: ReactNode }): ReactNode {
  if (!onGoHome) return children
  return <a className="topbar-home" href="/" aria-label="獭石，回首页" onClick={inAppLinkClick(onGoHome)}>{children}</a>
}

/** 键盘第一站「跳到正文」（BUB-803）：平时看不见，Tab 到它才浮在左上角；按下去焦点进这一页的 main，跳过整条顶栏。 */
function SkipToMain(): ReactNode {
  return (
    <a className="topbar-skip" href="#main" onClick={inAppLinkClick(() => {
      programmaticFocusTarget(document.querySelector<HTMLElement>('main, [role="main"]'))?.focus()
    })}>
      跳到正文
    </a>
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
  /* 点标志回首页（BUB-803）。首页自己不传：已经在首页时标志不做成链接。 */
  onGoHome?: () => void
  /* 顶栏的个人入口只有「个人空间」一个（个人空间方案一期，Owner 2026-12-10 定「顶栏合并」）：
     生词本、过生词、听力题本从个人空间首页进，不再各占顶栏一格。 */
  onOpenMySpace?: () => void
  /** onOpenMySpace 去的不是个人空间首页时给它的地址：中键开的和普通点击去的是同一处。 */
  mySpaceHref?: string
  /* 返回键没有站内来处时退到个人空间用的：replace，不推新记录（不传就退回 onOpenMySpace）。 */
  onReturnToMySpace?: () => void
  /* 獭獭词典（BUB-332，Owner 2026-12-03 定进顶栏）。 */
  onOpenDictionary?: () => void
  /* 试卷审核（BUB-332）：只给管理账号传，别的账号顶栏上没有这一项。 */
  onOpenOpsReview?: () => void
  /* 当前在哪一页：这一项照样留在顶栏（不在自己页上消失），图标用实心（DESIGN §5 Navigation「激活项 variant="fill"」）。
     生词本、过生词、听力题本归在个人空间下面：在这几页时顶栏「个人空间」点亮，aria-current="true"（在这一区里）；
     只有个人空间首页本身是 aria-current="page"；首页下面的子页（PDF 文件柜、草稿卷列表）传 'my-space-section'。没传 onOpenMySpace 时点了不动。 */
  currentNav?: 'vocabulary-notebook' | 'vocabulary-review' | 'my-space' | 'my-space-section' | 'listening-notebooks' | 'dictionary'
  showAdmin?: boolean
  adminActive?: boolean
  onToggleAdmin?: () => void
}

/* 归在「个人空间」这一区下面的页：在这些页上顶栏「个人空间」点亮。 */
const MY_SPACE_SECTION: ReadonlySet<NonNullable<AppTopbarNav['currentNav']>> = new Set([
  'my-space', 'my-space-section', 'vocabulary-notebook', 'vocabulary-review', 'listening-notebooks',
])

/** 手机上子页标题最长几个字还和「个人空间」「獭獭词典」的字一起放得下（390 宽）；更长的让位给标题，导航只留图标。 */
const PHONE_TITLE_MAX = 5

/** 顶栏对齐的版心档：全站固定宽档 1200（D3，BUB-499），换页时顶栏不横移。 */
const TOPBAR_COLUMN: PageWidth = 'wide'

export type AppTopbarProps = AppTopbarNav & {
  variant?: 'home' | 'sub'
  /* Sub pages: current page context shown next to the wordmark
     (e.g. 草稿卷 / 个人空间 / 卷名 · 题组名). */
  pageTitle?: string
  /* Sub pages: 返回键回到来处（backOrigin.ts，Owner 2026-12-10）。站内推进来的这一页，键上写「返回<来处>」，点了 history.back()；
     直接打开、新标签、分享链接进来的（没有来处），退到层级上一级：个人空间一区的页（生词本、过生词、听力题本……）回个人空间
     （onOpenMySpace），其他页走这里的 onBack，回找题。 */
  onBack?: () => void
  /* 页面自己管返回的时候传：返回键照旧调 onBack，字用这里的，不走 history.back()。用在两种页：
     自己记着来处、回去要恢复滚动位置的（草稿卷的 draftReturnOrigin）；页里还开着一层的（生词本打开了一张卷的词表、
     错题打开了一道题、听写要先存完再走），这时返回是先退回页里上一层。 */
  backLabel?: string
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
  /* 版心（DESIGN.md §5「版心」）：传了 = 顶栏在版心里；不传 = 铺满整页、左右各 24，只给纸面页（整卷、草稿卷、生词本打开的那张纸）。
     顶栏一律对齐宽档 1200，不跟本页正文栏走（全站过渡 D3，Owner 2026-12-11 定）：标准页（1040）和宽页之间换页时顶栏不横移。
     值仍照本页正文栏的档写（检查 verify-page-width 认它），只是不再改顶栏的宽度。 */
  pageWidth?: PageWidth
  /* 任务模式（Owner 2026-12-07 定「任务中收起」）：进了一件连续的事（过词进行中、趣味练习），顶栏只留
     「← 退出 · 任务名 · 进度」，主导航、头像和「退出登录」都收起来；回到入口页时照常显示。
     不做鼠标移上去再出（平板、手机没有鼠标，一闪一闪更打扰），出去只走这个明确的退出键。
     调研：Moodle 安全窗口 secure 布局、Monkeytype 专注模式、Anki 复习态顶栏、Open edX 课程顶栏。 */
  task?: AppTopbarTask
  /** 电脑上也把试卷审核、管理、退出收进头像菜单，顶栏排成一行（整卷页，Owner 2026-12-28，BUB-739）。手机上哪页都这样。 */
  accountMenu?: boolean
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
  const inMySpace = props.currentNav !== undefined && MY_SPACE_SECTION.has(props.currentNav)
  const backOrigin = readBackOrigin()
  const upToMySpace = inMySpace && props.currentNav !== 'my-space' && props.onOpenMySpace !== undefined
  const back = props.backLabel !== undefined
    ? { label: props.backLabel, onClick: props.onBack }
    : backOrigin
    ? { label: backLabel(backOrigin.label), onClick: () => window.history.back() }
    : upToMySpace
      ? { label: '返回个人空间', onClick: props.onReturnToMySpace ?? props.onOpenMySpace }
      : { label: '返回找题', onClick: props.onBack }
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
      <header {...(props.pageWidth ? pageColumnProps(TOPBAR_COLUMN, taskClass) : { className: taskClass })}>
        <SkipToMain />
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

  // 手机上导航写全名（BUB-523，Owner 2026-12-23 同意）：放得下的页才写——首页，和标题短、自己不往顶栏塞控件的子页。
  // 卷面页（整卷、草稿卷）和长标题的页把地方让给标题，导航照旧只留图标。
  const phoneLabels = !props.actionsSlot && (variant === 'home' || (props.pageWidth !== undefined && (props.pageTitle ?? '').length <= PHONE_TITLE_MAX))
  // 手机：管理、试卷审核、退出收进头像菜单，顶栏只留两个人人都用的入口。
  // 回首页排第一：手机草稿卷页的标志让给了标题，从这里回（BUB-803，Owner 2027-01-02 选定）。
  const accountItems: MenuEntry[] = [
    ...(props.onGoHome ? [{ key: 'home', label: '回首页', icon: <QuestionBank size={16} />, onSelect: props.onGoHome }] : []),
    ...(props.onOpenOpsReview ? [{ key: 'review', label: '试卷审核', icon: <PaperCheck size={16} />, onSelect: props.onOpenOpsReview }] : []),
    ...(props.showAdmin && props.onToggleAdmin
      ? [{ key: 'admin', label: props.adminActive ? '退出管理' : '管理', icon: <Settings size={16} />, onSelect: props.onToggleAdmin }] : []),
    { key: 'logout', label: '退出登录', description: props.user?.username, icon: <LogOut size={16} />, onSelect: props.onLogout },
  ]

  const topbarClass = `topbar${variant === 'home' ? '' : ' topbar-sub'}${props.accountMenu ? ' topbar-account-menu' : ''}`
  return (
    <header {...(props.pageWidth ? pageColumnProps(TOPBAR_COLUMN, topbarClass) : { className: topbarClass })}
      data-phone-labels={phoneLabels || undefined}
      // 标题和亮着的导航同名（獭獭词典）：手机上只留导航那一个。
      data-phone-title-repeats={(phoneLabels && props.currentNav === 'dictionary' && props.pageTitle === '獭獭词典') || undefined}>
      <SkipToMain />
      <div className="topbar-brand">
        {props.onBack && variant === 'sub' && (
          <Button className="topbar-back" tone="subtle" size="sm" icon={<ArrowLeft size={16} />} onClick={back.onClick}>
            {back.label}
          </Button>
        )}
        {variant === 'home' ? (
          !props.hideBrand && (
            <div className="topbar-identity">
              <BrandHome onGoHome={props.onGoHome}>
                <BrandMark />
                <BrandWordmark />
              </BrandHome>
            </div>
          )
        ) : (
          <div className="topbar-identity">
            <BrandHome onGoHome={props.onGoHome}>
              <BrandMark />
              <span className="topbar-brand-title">獭石</span>
            </BrandHome>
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
        {/* 去别的页的几项是真链接（BUB-803）：中键、⌘ 点开新标签，普通点击照旧走站内过渡。 */}
        <nav className="topbar-nav" aria-label="主导航">
          {/* 「管理」只在首页出现，放在导航最左（全站过渡一期 BUB-499）：离开首页它消失时，右边的键不跟着横移。 */}
          {props.showAdmin && props.onToggleAdmin && (
            <Button
              className="topbar-desk-only"
              size={navSize}
              icon={<Settings size={16} variant={props.adminActive ? 'fill' : 'line'} />}
              selected={Boolean(props.adminActive)}
              onClick={props.onToggleAdmin}
              aria-pressed={props.adminActive}
            >
              {props.adminActive ? '退出管理' : '管理'}
            </Button>
          )}
          {(props.onOpenMySpace || inMySpace) && (
            <ButtonLink
              size={navSize}
              href={props.mySpaceHref ?? '/?view=my-space'}
              icon={<Armchair size={16} variant={inMySpace ? 'fill' : 'line'} />}
              selected={inMySpace}
              onClick={inAppLinkClick(props.onOpenMySpace)}
              aria-current={props.currentNav === 'my-space' ? 'page' : inMySpace ? 'true' : undefined}
            >
              个人空间
            </ButtonLink>
          )}
          {(props.onOpenDictionary || props.currentNav === 'dictionary') && (
            <ButtonLink
              size={navSize}
              href="/?view=word"
              icon={<OtterDictionary size={16} variant={props.currentNav === 'dictionary' ? 'fill' : 'line'} />}
              selected={props.currentNav === 'dictionary'}
              onClick={inAppLinkClick(props.onOpenDictionary)}
              aria-current={props.currentNav === 'dictionary' ? 'page' : undefined}
            >
              獭獭词典
            </ButtonLink>
          )}
          {props.onOpenOpsReview && (
            <ButtonLink className="topbar-desk-only" size={navSize} href="/?view=ops-review" icon={<PaperCheck size={16} />} onClick={inAppLinkClick(props.onOpenOpsReview)}>
              试卷审核
            </ButtonLink>
          )}
        </nav>
        {props.user && (
          <span className="topbar-user-group">
            {/* BRAND.md §7 第 105 条：默认头像是獭獭，不再用深薄荷底的首字母。 */}
            <span className="topbar-avatar topbar-desk-only" aria-hidden="true" />
            <span className="topbar-username">{props.user.username}</span>
            <span className="topbar-phone-only">
              <Menu label="账号" items={accountItems} renderTrigger={(trigger) => (
                <button type="button" {...trigger} className="topbar-avatar-button" aria-label={`账号：${props.user?.username ?? ''}`}>
                  <span className="topbar-avatar" aria-hidden="true" />
                </button>
              )} />
            </span>
            <Button className="topbar-desk-only" size={navSize} icon={<LogOut size={16} />} onClick={props.onLogout}>
              退出
            </Button>
          </span>
        )}
      </FluidHoverList>
    </header>
  )
}
