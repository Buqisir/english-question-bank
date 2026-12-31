import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import { useCurrentUser } from '../../auth/AuthGate.tsx'
import { Folder, FolderPlus, Paper, Pencil, Save, Trash } from '../../icons'
import { DownloadFeedbackIcon } from '../../icons/MotionIcons'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { FluidHoverList } from '../../components/FluidHoverList'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { MySpaceArtifact, MySpaceFolder } from '../../domain/questionBank'
import {
  createMySpaceFolder, deleteMySpaceArtifact, deleteMySpaceFolder, downloadMySpaceArtifact,
  fetchMySpace, renameMySpaceFolder, updateMySpaceArtifact, type MySpaceSnapshot,
} from '../../services/mySpace'
import { ApiError } from '../../services/httpClient.ts'
import { mySpaceRenameTitle } from '../../../../shared/mySpaceFileName.mjs'
import { prepareFileSaveTarget, type FileSaveMode } from '../../services/fileDownload.ts'
import { describeError } from '../shared/errorCopy'
import { Button } from '../../shared-ui/Button.tsx'
import { Dialog } from '../../shared-ui/Dialog.tsx'
import { SelectField, TextField } from '../../shared-ui/Field.tsx'
import { EmptyState } from '../../shared-ui/EmptyState.tsx'
import { Menu } from '../../shared-ui/Menu.tsx'
import { Notice, type NoticeKind } from '../../shared-ui/Notice.tsx'
import { planFocusAfterRemoval, programmaticFocusTarget } from '../../shared-ui/focusAfterRemoval.ts'
import { Row, RowList } from '../../shared-ui/Row.tsx'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy.ts'
import { pageNavigationStartedAt } from '../../components/pageShellMotion.ts'
import { useRowReveal } from '../../shared-ui/useRowReveal.ts'
import { useScrollFade } from '../../shared-ui/useScrollFade.ts'
import { NotebookCollection } from '../listening-notebook/NotebookCollection'
import { MySpaceBackLink } from './MySpaceBackLink.tsx'
import { dayLabel, monthLabel } from '../../domain/dateLabel.ts'
import './MySpacePage.css'

export type MySpacePageProps = {
  onBackToWorkbench: () => void
  onReturnContentReady?: (state: 'pending' | 'ready' | 'unavailable') => void
  onOpenDraft: (draftPaperId: string) => void
  shellNav: AppTopbarNav
  notebookUser?: string
  showNotebooks?: boolean
  onOpenNotebook?: (id: string) => void
  /** 页题上方「‹ 个人空间」回首页（第一期：PDF 柜和听力题本是首页的子页）。 */
  onOpenHome?: () => void
}

type LoadState = 'loading' | 'loaded' | 'error'

// 页面上那一行提示（原来是手写的 <p className="my-space-message">）换成共用 Notice 以后要分种类：
// 出错（读取、下载、删除失败）、说明（原草稿卷已删除）、做完了（文件已删除）。字照原来。
type PageMessage = { kind: NoticeKind; text: string }

const OTHER_MONTH_GROUP_KEY = 'other'

type MonthGroup = {
  key: string
  label: string
  artifacts: MySpaceArtifact[]
}

function monthGroupKey(generatedAt: string): string {
  if (!generatedAt) return OTHER_MONTH_GROUP_KEY
  const date = new Date(generatedAt)
  if (Number.isNaN(date.getTime())) return OTHER_MONTH_GROUP_KEY
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

function monthGroupLabel(key: string): string {
  if (key === OTHER_MONTH_GROUP_KEY) return '其他'
  const [year, month] = key.split('-')
  return monthLabel(Number(year), Number(month))
}

// Group saved artifacts locally; the fetch contract and server ordering stay unchanged.
function groupArtifactsByMonth(items: MySpaceArtifact[]): MonthGroup[] {
  const buckets = new Map<string, MySpaceArtifact[]>()
  for (const artifact of items) {
    const key = monthGroupKey(artifact.generatedAt)
    const bucket = buckets.get(key)
    if (bucket) bucket.push(artifact)
    else buckets.set(key, [artifact])
  }
  const keys = Array.from(buckets.keys()).sort((a, b) => {
    if (a === OTHER_MONTH_GROUP_KEY) return 1
    if (b === OTHER_MONTH_GROUP_KEY) return -1
    return b.localeCompare(a)
  })
  return keys.map((key) => ({
    key,
    label: monthGroupLabel(key),
    artifacts: (buckets.get(key) ?? []).slice().sort((a, b) => (b.generatedAt || '').localeCompare(a.generatedAt || '')),
  }))
}

const UNCLASSIFIED = 'unclassified'
const NEW_FOLDER = 'new-folder'

type SpaceAction =
  | { kind: 'rename-file' | 'move-file' | 'delete-file'; artifact: MySpaceArtifact }
  | { kind: 'rename-folder' | 'delete-folder'; folder: MySpaceFolder }
  | { kind: 'create-folder' }

function deletionKey(userId: string, action: SpaceAction | null) {
  if (action?.kind === 'delete-file') return JSON.stringify([userId, action.kind, action.artifact.id])
  if (action?.kind === 'delete-folder') return JSON.stringify([userId, action.kind, action.folder.id])
  return null
}

const ACTION_LABELS = {
  'rename-file': '改名',
  'move-file': '移动文件',
  'delete-file': '删除文件',
  'rename-folder': '文件夹改名',
  'delete-folder': '删除文件夹',
  'create-folder': '新建文件夹',
}

const EMPTY_SNAPSHOT: MySpaceSnapshot = { folders: [], artifacts: [] }

function ArtifactMenu({
  artifact,
  disabled,
  onSaveAs,
  onAction,
}: {
  artifact: MySpaceArtifact
  disabled: boolean
  onSaveAs: () => void
  onAction: (kind: 'rename-file' | 'move-file' | 'delete-file', trigger: HTMLButtonElement) => void
}) {
  return (
    <Menu
      label={`更多操作：${artifact.title || artifact.fileName}`}
      triggerClassName="my-space-row-menu-trigger"
      triggerDisabled={disabled}
      // 和同一行的「下载」「打开原草稿」一样高（36，窄屏 34 见 MySpacePage.css）。
      triggerSize="lg"
      // 原来的菜单就关掉了空隙点击：面板边上点一下不算点「删除文件」（第六页补回，见 Menu.tsx 头注释）。
      gapClick={false}
      items={[
        { key: 'save-as', label: '另存为…', icon: <Save size={16} aria-hidden="true" />, onSelect: () => onSaveAs() },
        { key: 'rename', label: '改名', icon: <Pencil size={16} />, restoreFocus: false,
          onSelect: (_event, trigger) => { if (trigger) onAction('rename-file', trigger) } },
        { key: 'move', label: '移到…', icon: <Folder size={16} />, restoreFocus: false,
          onSelect: (_event, trigger) => { if (trigger) onAction('move-file', trigger) } },
        { key: 'delete', label: '删除文件', icon: <Trash size={16} />, tone: 'danger', restoreFocus: false,
          onSelect: (_event, trigger) => { if (trigger) onAction('delete-file', trigger) } },
      ]}
    />
  )
}

// 文件列表在等时的灰块（等待第六轮，2026-11-15；原来是分区标题下面一行「正在读取个人空间」）。
// 照真列表画：月份那一行、板里 3 行文件（图标、标题、页数日期一行、右边三个键的字），用真列表同一套 class，
// 行高照真行（70，MySpacePage.css .my-space-file-row），灰块放在字的位置。整块对读屏隐藏，读屏那一句由 SkeletonGate 给。
const SKELETON_FILE_TITLE_WIDTHS = [96, 132, 112]

function MySpaceListSkeleton(): ReactNode {
  return (
    <section className="my-space-month-group my-space-list-skeleton" aria-hidden="true">
      <div className="my-space-month-head">
        <span className="my-space-month-label"><Skeleton inline width={88} height={10} /></span>
      </div>
      <RowList axis="y" className="my-space-file-list" itemSelector=".my-space-list-skeleton-none" gapClick={false}>
        {SKELETON_FILE_TITLE_WIDTHS.map((width, index) => (
          <Row className="my-space-file-row" padding="none" key={index}>
            <Skeleton width={24} height={24} />
            <div className="my-space-file-copy">
              <h3><Skeleton inline width={width} height={12} /></h3>
              <p><span><Skeleton inline width={88} height={10} /></span></p>
            </div>
            <div className="my-space-row-actions">
              <Skeleton width={48} height={12} />
              <Skeleton width={66} height={12} />
              <Skeleton width={16} height={12} />
            </div>
          </Row>
        ))}
      </RowList>
    </section>
  )
}

export function MySpacePage({ onBackToWorkbench, onOpenDraft, shellNav, notebookUser, showNotebooks, onOpenNotebook, onOpenHome, onReturnContentReady }: MySpacePageProps): ReactNode {
  const notebooksActive = Boolean(notebookUser && showNotebooks)
  const userId = useCurrentUser()?.id ?? 'local'
  const folderFade = useScrollFade()
  const [snapshot, setSnapshot] = useState(EMPTY_SNAPSHOT)
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null)
  const [loadState, setLoadState] = useState<LoadState>('loading')
  const [readError, setReadError] = useState('')
  const [message, setMessage] = useState<PageMessage | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const [action, setAction] = useState<SpaceAction | null>(null)
  const [editName, setEditName] = useState('')
  const [destination, setDestination] = useState('')
  const [actionError, setActionError] = useState('')
  const [actionBusy, setActionBusy] = useState(false)
  const [checkOutcome, setCheckOutcome] = useState<(() => Promise<void>) | null>(null)
  const [verifyDeletion, setVerifyDeletion] = useState(false)
  const pendingDeletions = useRef(new Set<string>())
  const submitting = useRef(false)
  const viewGeneration = useRef(0)
  const [previousSection, setPreviousSection] = useState(notebooksActive)
  if (previousSection !== notebooksActive) {
    setPreviousSection(notebooksActive)
    setAction(null)
    setCheckOutcome(null)
    setVerifyDeletion(false)
  }

  const { folders } = snapshot
  const selectedFolder = folders.find((folder) => folder.id === selectedFolderId)
  const sectionTitle = selectedFolder?.name || (selectedFolderId === UNCLASSIFIED ? '未分类' : '全部文件')
  const folderNames = useMemo(() => new Map(folders.map((folder) => [folder.id, folder.name])), [folders])
  const artifacts = useMemo(() => snapshot.artifacts.filter((artifact) =>
    !selectedFolderId || artifact.folderId === (selectedFolderId === UNCLASSIFIED ? null : selectedFolderId),
  ), [snapshot.artifacts, selectedFolderId])
  const visibleCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const artifact of snapshot.artifacts) {
      if (artifact.folderId) counts.set(artifact.folderId, (counts.get(artifact.folderId) || 0) + 1)
    }
    return counts
  }, [snapshot.artifacts])
  const monthGroups = useMemo(() => groupArtifactsByMonth(artifacts), [artifacts])

  // The same snapshot supplies all three views and the visible folder counts.
  const loadTokenRef = useRef(0)
  const snapshotAvailable = useRef(false)
  const pdfVisible = useRef(false)
  const replaceSnapshot = useCallback((next: MySpaceSnapshot) => {
    snapshotAvailable.current = true
    setSnapshot(next)
    setSelectedFolderId((id) => id && id !== UNCLASSIFIED && !next.folders.some((folder) => folder.id === id) ? null : id)
  }, [])
  const readSnapshot = useCallback((reportError = true) => {
    const token = ++loadTokenRef.current
    return fetchMySpace().then((next) => {
      if (loadTokenRef.current !== token) return
      replaceSnapshot(next)
      setLoadState('loaded')
      setReadError('')
      return next
    }, (error) => {
      if (loadTokenRef.current !== token) return
      if (!reportError) throw error
      setLoadState(snapshotAvailable.current ? 'loaded' : 'error')
      setReadError(describeError('加载个人空间', error))
      return null
    })
  }, [replaceSnapshot])

  useLayoutEffect(() => {
    pdfVisible.current = !notebooksActive
    return () => {
      pdfVisible.current = false
      viewGeneration.current += 1
      loadTokenRef.current += 1
    }
  }, [notebooksActive])

  useEffect(() => {
    if (!notebooksActive) void readSnapshot()
  }, [readSnapshot, notebooksActive])

  function load() {
    if (submitting.current) return
    if (!snapshotAvailable.current) setLoadState('loading')
    setReadError('')
    return readSnapshot()
  }

  async function downloadArtifact(artifact: MySpaceArtifact, mode: FileSaveMode = 'download') {
    setMessage(null)
    try {
      const target = await prepareFileSaveTarget({
        mode,
        suggestedName: artifact.fileName || '英语草稿卷.pdf',
        mimeType: 'application/pdf',
      })
      if (!target) return
      setBusyId(artifact.id)
      setDownloadingId(artifact.id)
      await downloadMySpaceArtifact(artifact, target)
    } catch (error) {
      setMessage({ kind: 'error', text: describeError(mode === 'save-as' ? '另存为 PDF' : '下载 PDF', error) })
    } finally {
      setBusyId(null)
      setDownloadingId(null)
    }
  }

  function openSourceDraft(artifact: MySpaceArtifact) {
    if (!artifact.sourceDraftExists) {
      setMessage({ kind: 'info', text: '原草稿卷已删除，PDF 仍可下载' })
      return
    }
    onOpenDraft(artifact.sourceDraftPaperId)
  }

  const restoreFocusRef = useRef<(() => HTMLElement | null) | null>(null)
  const sectionHeadingRef = useRef<HTMLHeadingElement>(null)
  const renameInputRef = useRef<HTMLInputElement>(null)
  const restoreInlineFocus = useRef(false)
  const fileListRef = useRef<HTMLElement>(null)
  const listPending = loadState === 'loading'
  const listPhase = useDelayedBusy(listPending, { pendingSince: pageNavigationStartedAt(), minVisibleFromMount: true })
  const listWaiting = listPending || listPhase === 'waiting'
  useEffect(() => {
    onReturnContentReady?.(listWaiting ? 'pending' : loadState === 'loaded' ? 'ready' : 'unavailable')
  }, [listWaiting, loadState, onReturnContentReady])
  useRowReveal(fileListRef, '.my-space-month-head, .my-space-file-row', !listWaiting && loadState === 'loaded' && artifacts.length > 0, { once: true })

  useLayoutEffect(() => {
    if (action?.kind === 'rename-file') {
      renameInputRef.current?.focus()
      renameInputRef.current?.select()
    } else if (restoreInlineFocus.current) {
      restoreInlineFocus.current = false
      restoreFocusRef.current?.()?.focus()
    }
  }, [action])

  function selectFolder(folderId: string | null) {
    if (submitting.current) return
    setAction(null)
    setSelectedFolderId(folderId)
    setMessage(null)
  }

  function requestAction(next: SpaceAction, trigger: HTMLElement) {
    if (submitting.current) return
    const key = deletionKey(userId, next)
    const pending = key !== null && pendingDeletions.current.has(key)
    setVerifyDeletion(pending)
    restoreFocusRef.current = () => trigger.isConnected ? trigger : programmaticFocusTarget(sectionHeadingRef.current)
    setCheckOutcome(null)
    setActionError(pending ? '上一次删除结果待核实。' : '')
    setMessage(null)
    setEditName(next.kind === 'rename-file' ? next.artifact.fileName
      : next.kind === 'rename-folder' ? next.folder.name : '')
    setDestination(next.kind === 'move-file' ? next.artifact.folderId || '' : '')
    setAction(next)
  }

  function closeAction() {
    if (action?.kind === 'rename-file') restoreInlineFocus.current = true
    setAction(null)
    setCheckOutcome(null)
    setVerifyDeletion(false)
  }

  function finishAction(text: string, focus?: () => HTMLElement | null) {
    if (focus) restoreFocusRef.current = focus
    closeAction()
    setMessage({ kind: 'success', text })
  }

  function fileRemovalFocus() {
    const trigger = restoreFocusRef.current?.()
    const fallback = () => programmaticFocusTarget(sectionHeadingRef.current)
    return trigger ? planFocusAfterRemoval(trigger, {
      item: '.my-space-file-row',
      key: 'data-artifact-id',
      control: '.my-space-row-menu-trigger',
      fallback,
    }) : fallback
  }

  async function runAction(
    write: (commit: (apply: () => void, refresh?: boolean) => Promise<void>) => Promise<void>,
    confirmOutcome: (next: MySpaceSnapshot) => boolean,
    onConfirmed: () => void,
  ) {
    if (submitting.current) return
    submitting.current = true
    setActionBusy(true)
    setActionError('')
    const generation = viewGeneration.current
    const isCurrent = () => generation === viewGeneration.current
    const key = deletionKey(userId, action)
    const refreshVisiblePdf = async () => {
      while (pdfVisible.current) {
        // A section change may invalidate this read. If PDF is already
        // visible again, keep the write locked through a current response.
        if (await readSnapshot() !== undefined) break
      }
    }
    const commit = async (apply: () => void, refresh = false) => {
      if (key) pendingDeletions.current.delete(key)
      const current = isCurrent()
      if (current) {
        loadTokenRef.current += 1
        apply()
      }
      // A late receipt still changes the active shelf. Keep batched folder
      // migrations under this submission lock until their full read settles.
      if (refresh || !current) await refreshVisiblePdf()
    }
    const verify = async () => {
      if (!isCurrent()) return refreshVisiblePdf()
      const next = await readSnapshot(false).catch(() => undefined)
      if (!isCurrent()) return refreshVisiblePdf()
      if (next && confirmOutcome(next)) {
        if (key) pendingDeletions.current.delete(key)
        setCheckOutcome(null)
        onConfirmed()
        return
      }
      const missingFile = next && action?.kind === 'delete-file'
        && !next.artifacts.some((item) => item.id === action.artifact.id)
      setActionError(missingFile
        ? '当前列表中已没有此文件，无法确认删除结果。'
        : '暂时无法确认操作结果，请核实结果。')
      if (key) setVerifyDeletion(true)
      else setCheckOutcome(() => verify)
    }
    try {
      if (key && pendingDeletions.current.has(key)) {
        await verify()
      } else if (checkOutcome) {
        await checkOutcome()
      } else {
        if (key) pendingDeletions.current.add(key)
        try {
          await write(commit)
        } catch (error) {
          if (!(error instanceof ApiError) || error.status === 0 || error.status === 408
            || error.status >= 500 || (error.status === 404 && key)) {
            await verify()
          } else {
            if (key) pendingDeletions.current.delete(key)
            if (!isCurrent()) return
            const text = describeError(action ? ACTION_LABELS[action.kind] : '保存', error)
            if (key) {
              setMessage({ kind: 'error', text })
              closeAction()
            } else {
              setActionError(text)
            }
          }
        }
      }
    } finally {
      submitting.current = false
      setActionBusy(false)
    }
  }

  function storeArtifact(artifact: MySpaceArtifact) {
    setSnapshot((current) => ({
      ...current,
      artifacts: current.artifacts.map((item) => item.id === artifact.id ? artifact : item),
    }))
  }

  function storeFolder(folder: MySpaceFolder) {
    setSnapshot((current) => ({
      ...current,
      folders: [folder, ...current.folders.filter((item) => item.id !== folder.id)],
    }))
  }

  function submitAction() {
    if (!action) return
    if (action.kind === 'rename-file') {
      const { artifact } = action
      const title = mySpaceRenameTitle(editName)
      if (!checkOutcome && title === null) {
        setActionError('请输入有效的文件名。')
        return
      }
      const finish = () => finishAction('文件已改名。')
      void runAction(async (commit) => {
        const updated = await updateMySpaceArtifact(artifact.id, { fileName: editName })
        await commit(() => { storeArtifact(updated); finish() })
      }, (next) => next.artifacts.some((item) => item.id === artifact.id && item.fileName === `${title}.pdf`), finish)
    } else if (action.kind === 'move-file' && destination !== NEW_FOLDER) {
      const { artifact } = action
      const folderId = destination || null
      const focus = selectedFolderId && artifact.folderId !== folderId ? fileRemovalFocus() : undefined
      const finish = () => finishAction('文件已移动。', focus)
      void runAction(async (commit) => {
        const updated = await updateMySpaceArtifact(artifact.id, { folderId })
        await commit(() => { storeArtifact(updated); finish() })
      }, (next) => next.artifacts.some((item) => item.id === artifact.id && item.folderId === folderId), finish)
    } else if (action.kind === 'delete-file') {
      const { artifact } = action
      const focus = fileRemovalFocus()
      const finish = () => finishAction('文件已删除。', focus)
      void runAction(async (commit) => {
        await deleteMySpaceArtifact(artifact.id)
        await commit(() => {
          setSnapshot((current) => ({ ...current, artifacts: current.artifacts.filter((item) => item.id !== artifact.id) }))
          finish()
        })
      }, () => false, finish)
    } else if (action.kind === 'delete-folder') {
      const { folder } = action
      const finish = () => {
        setSelectedFolderId(UNCLASSIFIED)
        finishAction('文件夹已删除，文件已归入未分类。', () => programmaticFocusTarget(sectionHeadingRef.current))
      }
      void runAction(async (commit) => {
        await deleteMySpaceFolder(folder.id)
        await commit(() => {
          setSnapshot((current) => ({
            folders: current.folders.filter((item) => item.id !== folder.id),
            artifacts: current.artifacts.map((item) => item.folderId === folder.id ? { ...item, folderId: null } : item),
          }))
          finish()
        }, true)
      }, (next) => !next.folders.some((item) => item.id === folder.id), finish)
    } else {
      const name = editName.trim().replace(/\s+/g, ' ')
      if (!name && !checkOutcome) {
        setActionError('请输入文件夹名称。')
        return
      }
      const folderId = action.kind === 'rename-folder' ? action.folder.id : undefined
      let resolvedFolder: MySpaceFolder | undefined
      const finish = () => {
        if (action.kind === 'move-file' && resolvedFolder) {
          setDestination(resolvedFolder.id)
          setEditName('')
          return
        }
        if (!folderId && resolvedFolder) setSelectedFolderId(resolvedFolder.id)
        finishAction(folderId ? '文件夹已改名。' : '文件夹已新建。')
      }
      void runAction(async (commit) => {
        const saved = folderId ? await renameMySpaceFolder(folderId, name) : await createMySpaceFolder(name)
        resolvedFolder = saved
        await commit(() => { storeFolder(saved); finish() })
      }, (next) => {
        resolvedFolder = next.folders.find((folder) => folder.name === name
          && (folderId ? folder.id === folderId : !folders.some((previous) => previous.id === folder.id)))
        return Boolean(resolvedFolder)
      }, finish)
    }
  }

  const moveAction = action?.kind === 'move-file'
  const deleteFile = action?.kind === 'delete-file' ? action.artifact : null
  const deleteFolder = action?.kind === 'delete-folder' ? action.folder : null
  const deleting = !!(deleteFile || deleteFolder)
  const dialogOpen = action !== null && action.kind !== 'rename-file'
  const newDestination = moveAction && destination === NEW_FOLDER
  const unchangedDestination = action?.kind === 'move-file' && (destination || null) === action.artifact.folderId
  const dialogAction = checkOutcome || verifyDeletion ? '核实结果' : deleteFile ? '删除 PDF' : deleteFolder ? '删除文件夹'
    : newDestination ? '新建文件夹' : moveAction ? '移动' : '保存'
  const deleteFolderCount = deleteFolder ? visibleCounts.get(deleteFolder.id) || 0 : 0
  const dialogDescription = deleteFile
    ? `删除「${deleteFile.title || deleteFile.fileName}」？PDF 文件会一并删除，此操作不可恢复。原草稿不受影响。`
    : deleteFolder
      ? `删除「${deleteFolder.name}」？当前显示 ${deleteFolderCount} 份文件。文件夹内的文件将保留在未分类，文件夹无法恢复。`
      : moveAction ? `移动「${action.artifact.title || action.artifact.fileName}」` : undefined

  return (
    <div className="my-space-page">
      <AppTopbar {...shellNav} onBack={onBackToWorkbench} pageWidth="wide" />
      <div {...pageColumnProps('wide', 'my-space-shell')}>
        {/* 用 div 不用 header：它在 <main> 外面，header 会成第二个 banner（顶栏已经是 banner；Impeccable audit 2026-11-20）。 */}
        {/* 第一期：个人空间首页上线后，这一页是它的子页。原来页题「个人空间」下的两个分页（已保存的 PDF / 听力题本）去掉，
            页题直接写这一页是什么；听力题本是首页的一块板，旧地址 spaceSection=listening-notebooks 仍落到这里的听力题本。 */}
        <div className="my-space-heading">
          {onOpenHome && <MySpaceBackLink onOpenHome={onOpenHome} />}
          {notebooksActive ? <h1 className="visually-hidden">听力题本</h1> : <h1>已保存的 PDF</h1>}
        </div>

        {notebookUser && notebooksActive && onOpenNotebook && <NotebookCollection key={notebookUser} userId={notebookUser} onOpen={onOpenNotebook} />}
        {/* 页面提示行换成共用 Notice（构件收尾，2026-11-15）：一行次要灰字加 16px 图标；出错读屏马上念（role=alert）。
            位置照原来（.my-space-message 的外边距）。 */}
        {!notebooksActive && message && loadState !== 'error' && <Notice kind={message.kind} className="my-space-message">{message.text}</Notice>}

        {!notebooksActive && loadState === 'loaded' && readError && (
          <Notice kind="error" className="my-space-message"
            action={actionBusy ? undefined : { label: '重新读取文件', onClick: () => void load() }}>
            {readError}
          </Notice>
        )}

        <div hidden={notebooksActive} className="my-space-workspace">
          <aside className="my-space-rail" aria-label="文件夹导航">
              <FluidHoverList as="div" ref={folderFade} axis="xy" itemSelector=".my-space-folder-button" className="my-space-folders" gapClick={false}>
                <button type="button" className={`my-space-folder-button${!selectedFolderId ? ' is-selected' : ''}`} aria-pressed={!selectedFolderId} onClick={() => selectFolder(null)}>
                  <Paper size={20} variant={!selectedFolderId ? 'fill' : 'line'} aria-hidden="true" /><span>全部文件</span>
                </button>
                <button type="button" className={`my-space-folder-button${selectedFolderId === UNCLASSIFIED ? ' is-selected' : ''}`}
                  aria-pressed={selectedFolderId === UNCLASSIFIED} onClick={() => selectFolder(UNCLASSIFIED)}>
                  <Folder size={20} variant={selectedFolderId === UNCLASSIFIED ? 'fill' : 'line'} aria-hidden="true" /><span>未分类</span>
                </button>
                <p className="my-space-rail-label">文件夹</p>
                {folders.map((folder) => (
                  <button
                    key={folder.id}
                    type="button"
                    className={`my-space-folder-button${selectedFolderId === folder.id ? ' is-selected' : ''}`}
                    aria-pressed={selectedFolderId === folder.id}
                    onClick={() => selectFolder(folder.id)}
                  >
                    <Folder size={20} variant={selectedFolderId === folder.id ? 'fill' : 'line'} aria-hidden="true" />
                    <span title={folder.name}>{folder.name}</span>
                    <span className="my-space-folder-count">{visibleCounts.get(folder.id) || 0}</span>
                  </button>
                ))}
              </FluidHoverList>
              <Button className="my-space-new-folder" size="lg" tone="strong" icon={<FolderPlus size={16} />}
                disabled={loadState !== 'loaded' || actionBusy}
                onClick={(event) => requestAction({ kind: 'create-folder' }, event.currentTarget)}>
                新建文件夹
              </Button>
          </aside>

          <main className="my-space-main" ref={fileListRef}>
            <div className="my-space-section-head">
              <div>
                {/* 删完最后一份文件时焦点落在这里（programmaticFocusTarget 临时给 tabindex=-1，Tab 不停）。 */}
                <h2 ref={sectionHeadingRef}>{sectionTitle}</h2>
                {/* 读取中这一行小字也画灰块，分区标题那块一样高（42 → 43.4），下面的灰块和真行同位。 */}
                {listWaiting
                  ? <span aria-hidden="true"><Skeleton inline width={84} height={10} /></span>
                  : loadState === 'loaded' && <span>{artifacts.length} 份已保存文件</span>}
              </div>
              {selectedFolder && (
                <Menu
                  label={`管理文件夹：${selectedFolder.name}`}
                  triggerDisabled={actionBusy}
                  triggerSize="lg"
                  gapClick={false}
                  items={[
                    { key: 'rename-folder', label: '改名', icon: <Pencil size={16} />, restoreFocus: false,
                      onSelect: (_event, trigger) => { if (trigger) requestAction({ kind: 'rename-folder', folder: selectedFolder }, trigger) } },
                    { key: 'delete-folder', label: '删除文件夹', icon: <Trash size={16} />, tone: 'danger', restoreFocus: false,
                      onSelect: (_event, trigger) => { if (trigger) requestAction({ kind: 'delete-folder', folder: selectedFolder }, trigger) } },
                  ]}
                />
              )}
            </div>

            {/* 读取失败换成共用 Notice（构件收尾，2026-11-15），字照原来。读取中原来也是一行 Notice，等待第六轮换成灰块。 */}
            {listWaiting && (
              <SkeletonGate pending={listPending} phase={listPhase} label="正在读取个人空间" skeleton={<MySpaceListSkeleton />} />
            )}
            {!listWaiting && loadState === 'error' && (
              <EmptyState className="my-space-empty-placed" scene="offline" role="alert" action={{ label: '重试', onClick: () => void load() }}>
                {readError || '个人空间读取失败。'}
              </EmptyState>
            )}
            {!listWaiting && loadState === 'loaded' && artifacts.length === 0 && (
              // 个人空间空态用坐石獭獭（BRAND.md §7 第 118、133 条）。
              <EmptyState className="my-space-empty-placed" scene="saved" action={{ label: '去找题', onClick: onBackToWorkbench }}>
                试卷导出为 PDF 后，可以保存在这里。
              </EmptyState>
            )}
            {!listWaiting && loadState === 'loaded' && artifacts.length > 0 && monthGroups.map((group) => (
              <section className="my-space-month-group" key={group.key} aria-label={group.label}>
                <div className="my-space-month-head">
                  <span className="my-space-month-label">{group.label}</span>
                  <span className="my-space-month-count">{group.artifacts.length} 份</span>
                </div>
                {/* 文件列表是共用构件 shared-ui/Row（2026-11-15）：<ul> + 每份文件一个 <li>（原来 div + article），
                    板、行间分隔线由 RowList 给。文件行不可点（不给 action），三个键各自是键。
                    滑块悬停照原来留在文件行上（itemSelector 指名 .my-space-file-row）：Row 的规矩是不可点的行不加悬停，
                    但 Owner 2026-11-14 决定 #4 说过滑块停在这一行时键自己垫底，去不去要 Owner 定，见设计记录。 */}
                <RowList
                  axis="y"
                  className="my-space-file-list"
                  itemSelector=".my-space-file-row"
                  gapClick={false}
                  aria-label={sectionTitle}
                >
                  {group.artifacts.map((artifact) => {
                    const title = artifact.title || artifact.fileName
                    const renaming = action?.kind === 'rename-file' && action.artifact.id === artifact.id
                    const dateLabel = dayLabel(artifact.generatedAt)
                    const folderName = artifact.folderId ? folderNames.get(artifact.folderId) : null
                    return (
                      <Row className="my-space-file-row" padding="none" key={artifact.id} data-artifact-id={artifact.id}>
                        <Paper className="my-space-file-icon" size={24} aria-hidden="true" />
                        <div className="my-space-file-copy">
                          {renaming ? (
                            <form className="my-space-inline-rename"
                              onSubmit={(event) => { event.preventDefault(); submitAction() }}
                              onKeyDown={(event) => {
                                if (event.key === 'Escape' && !actionBusy) { event.preventDefault(); closeAction() }
                              }}>
                              <TextField label="文件名" hideLabel ref={renameInputRef} value={editName}
                                readOnly={actionBusy || Boolean(checkOutcome)}
                                onChange={(event) => { setEditName(event.target.value); setActionError('') }} error={actionError} announce />
                              <div className="my-space-rename-actions">
                                <Button type="submit" tone="strong" busy={actionBusy}>{checkOutcome ? '核实结果' : '保存'}</Button>
                                <Button tone="subtle" disabled={actionBusy} onClick={closeAction}>取消</Button>
                              </div>
                            </form>
                          ) : <h3 title={title}>{title}</h3>}
                          <p>
                            {folderName && <span>{folderName}</span>}
                            <span>{artifact.pageCount || 1} 页</span>
                            {dateLabel && <span>{dateLabel}</span>}
                            {artifact.sourceDraftStudentLabel && <span className="my-space-student-label">学生：{artifact.sourceDraftStudentLabel}</span>}
                          </p>
                        </div>
                        <div className="my-space-row-actions">
                          <Button
                            tone="subtle"
                            size="lg"
                            disabled={busyId === artifact.id}
                            icon={<DownloadFeedbackIcon size={16} working={downloadingId === artifact.id} />}
                            onClick={() => void downloadArtifact(artifact)}
                          >
                            下载
                          </Button>
                          <Button tone="subtle" size="lg" onClick={() => openSourceDraft(artifact)}>打开原草稿</Button>
                          <ArtifactMenu
                            artifact={artifact}
                            disabled={busyId === artifact.id || actionBusy}
                            onSaveAs={() => void downloadArtifact(artifact, 'save-as')}
                            onAction={(kind, trigger) => requestAction({ kind, artifact }, trigger)}
                          />
                        </div>
                      </Row>
                    )
                  })}
                </RowList>
              </section>
            ))}
          </main>
        </div>
      </div>

      <Dialog
        tone={deleting ? 'alert' : 'dialog'}
        open={dialogOpen}
        onClose={closeAction}
        busy={actionBusy}
        className={deleteFile ? 'my-space-confirm-dialog' : undefined}
        title={deleteFile ? '删除草稿卷 PDF' : action ? ACTION_LABELS[action.kind] : ''}
        description={dialogDescription}
        returnFocus={() => restoreFocusRef.current?.()}
        cancel={{ label: '取消' }}
        confirm={{ label: dialogAction, className: deleteFile ? 'my-space-delete-confirm' : undefined, busy: actionBusy,
          disabled: Boolean(!checkOutcome && unchangedDestination),
          ...(deleting && { onClick: submitAction }) }}
        onSubmit={deleting ? undefined : (event) => { event.preventDefault(); submitAction() }}
      >
        {moveAction && <SelectField label="移到" size="lg" value={destination} disabled={actionBusy || Boolean(checkOutcome)}
          onChange={(event) => { setDestination(event.target.value); setActionError('') }}
          options={[
            { value: '', label: '未分类' },
            ...folders.map((folder) => ({ value: folder.id, label: folder.name })),
            { value: NEW_FOLDER, label: '新建文件夹…' },
          ]} />}
        {(newDestination || action?.kind === 'rename-folder' || action?.kind === 'create-folder') &&
          <TextField label="文件夹名称" size="lg" value={editName} readOnly={actionBusy || Boolean(checkOutcome)}
            onChange={(event) => setEditName(event.target.value)} />}
        {actionError && <Notice kind="error">{actionError}</Notice>}
      </Dialog>
    </div>
  )
}
