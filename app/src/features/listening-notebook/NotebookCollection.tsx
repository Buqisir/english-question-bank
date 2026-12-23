import { useEffect, useRef, useState } from 'react'
import { Button } from '../../shared-ui/Button'
import { Dialog } from '../../shared-ui/Dialog'
import { EmptyState } from '../../shared-ui/EmptyState'
import { TextField } from '../../shared-ui/Field'
import { Menu } from '../../shared-ui/Menu'
import { Notice } from '../../shared-ui/Notice'
import { Row, RowChevron, RowList } from '../../shared-ui/Row'
import { RowListSkeleton } from '../../shared-ui/RowListSkeleton'
import { SkeletonGate } from '../../shared-ui/Skeleton'
import { planFocusAfterRemoval } from '../../shared-ui/focusAfterRemoval'
import { createNotebook, deleteNotebook, listNotebooks, notebookErrorCopy, notebookHref, readListeningSkills, readMistakes, renameNotebook, validNotebookName, type Notebook } from './api'
import { MISTAKES_NOTEBOOK_ID, mistakesHref } from './mistakesRoute'
import { readAttemptedKeys, readToday, replayHref, todayHref } from '../listening-today/api'
import { Headphones } from '../../icons'
import { ButtonLink } from '../../shared-ui/Button'
import { STEM_TYPES } from '../../../../shared/listening-rec/taxonomy.mjs'
import { ListeningFinder } from './phone/ListeningFinder'
import { ListeningHome } from './phone/ListeningHome'
import { MaterialScreen } from './phone/PracticeScreen'
import { useHistoryLayer, usePhone } from './phone/historyLayer'
import type { Today } from '../listening-today/api'
import type { FoundMaterial, MaterialLength, SkillCell } from './api'
import './phone/listeningPhone.css'
import './listeningNotebook.css'

type Edit = { kind: 'create' } | { kind: 'rename' | 'delete'; notebook: Notebook }

export function NotebookCollection({ onOpen, userId }: { onOpen: (id: string) => void; userId?: string }) {
  const phone = usePhone()
  const find = useHistoryLayer('find')
  const practice = useHistoryLayer('find-practice')
  const [skills, setSkills] = useState<SkillCell[]>([])
  const [stem, setStem] = useState('detail')
  const [length, setLength] = useState<MaterialLength | null>(null)
  const [found, setFound] = useState<FoundMaterial | null>(null)
  const [notebooks, setNotebooks] = useState<Notebook[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [mistakes, setMistakes] = useState<number | null>(null)
  const [today, setToday] = useState<Today | null>(null)
  const [canReplay, setCanReplay] = useState(false)
  const [edit, setEdit] = useState<Edit | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const returnFocus = useRef<() => HTMLElement | null>(() => null)

  useEffect(() => {
    let active = true
    listNotebooks().then(result => {
      if (active) setNotebooks(result.notebooks)
    }).catch(reason => {
      if (active) setLoadError(notebookErrorCopy(reason, '读取题本'))
    })
    return () => { active = false }
  }, [attempt])

  // 我的错题（Spec v2 第二刀）放在题本列表最上面；读不到就不出这一行，不挡题本。
  useEffect(() => {
    const controller = new AbortController()
    readMistakes(controller.signal).then(result => setMistakes(result.total)).catch(() => {})
    // 今日听力（听力题本后续规划 E 部分）：放在我的错题上面；今天没东西可做或读不到就不出这一行。
    readToday(controller.signal).then(result => setToday(result.total ? result : null)).catch(() => {})
    // 连着听只放核对过的材料；一题都没核对过就不出这个键。
    readAttemptedKeys(controller.signal).then(keys => setCanReplay(keys.size > 0)).catch(() => {})
    readListeningSkills(controller.signal).then(result => setSkills(result.stem ?? [])).catch(() => {})
    return () => controller.abort()
  }, [])

  function openEdit(next: Edit, trigger: HTMLElement | null) {
    returnFocus.current = () => trigger?.isConnected ? trigger : heading.current
    setName(next.kind === 'rename' ? next.notebook.name : '')
    setError('')
    setEdit(next)
  }

  async function save() {
    if (!edit || busy || (edit.kind !== 'delete' && !validNotebookName(name))) return
    setBusy(true)
    setError('')
    try {
      if (edit.kind === 'delete') {
        const trigger = returnFocus.current()
        const nextFocus = trigger && planFocusAfterRemoval(trigger, {
          item: '[data-notebook-id]', key: 'data-notebook-id', control: '.notebook-menu-trigger',
          fallback: () => heading.current,
        })
        await deleteNotebook(edit.notebook.id)
        if (nextFocus) returnFocus.current = nextFocus
        setNotebooks(items => items?.filter(item => item.id !== edit.notebook.id) ?? null)
      } else {
        const { notebook } = edit.kind === 'create' ? await createNotebook(name) : await renameNotebook(edit.notebook.id, name)
        setNotebooks(items => [notebook, ...(items ?? []).filter(item => item.id !== notebook.id)])
      }
      setEdit(null)
    } catch (reason) {
      setError(notebookErrorCopy(reason, edit.kind === 'delete' ? '删除题本' : '保存题本'))
    } finally {
      setBusy(false)
    }
  }

  const deleting = edit?.kind === 'delete'
  const order = [...skills.map(cell => cell.key).filter(id => Object.hasOwn(STEM_TYPES, id)), ...Object.keys(STEM_TYPES)]
    .filter((id, index, all) => all.indexOf(id) === index)
  const notebookMenu = (notebook: Notebook) => <Menu label={`${notebook.name}的更多操作`} triggerClassName="notebook-menu-trigger" gapClick={false} items={[
    { key: 'rename', label: '重命名', restoreFocus: false, onSelect: (_, trigger) => openEdit({ kind: 'rename', notebook }, trigger) },
    { key: 'delete', label: '删除题本', tone: 'danger', restoreFocus: false, onSelect: (_, trigger) => openEdit({ kind: 'delete', notebook }, trigger) },
  ]} />
  if (phone && practice.open && found) return <MaterialScreen key={`${found.paperId}|${found.segmentId}`} card={found} userId={userId}
    title={STEM_TYPES[stem as keyof typeof STEM_TYPES]} onExit={practice.leave} />
  if (phone && find.open) return <ListeningFinder stem={stem} order={order} onStem={setStem} length={length} onLength={setLength}
    onOpen={material => { setFound(material); practice.enter() }} />
  return <main className={phone ? 'notebook-collection lphone' : 'notebook-collection'} aria-labelledby="notebook-collection-heading">
    <div className="notebook-heading">
      <h2 id="notebook-collection-heading" ref={heading} tabIndex={-1}>听力题本</h2>
      <span className="notebook-controls">
        {!phone && canReplay && <ButtonLink tone="quiet" icon={<Headphones size={16} />} href={replayHref()}>连着听</ButtonLink>}
        {!phone && !!notebooks?.length && <Button tone="primary" onClick={event => openEdit({ kind: 'create' }, event.currentTarget)}>新建题本</Button>}
      </span>
    </div>
    {/* 今日听力在上；没有错题就不出「我的错题」（有了第一道再出现）。 */}
    {!phone && (!!mistakes || today) && <RowList aria-label="今日听力和我的错题" className="notebook-mistakes-entry">
      {today && <Row action={{ kind: 'link', href: todayHref(), label: '今日听力' }}>
        <span className="notebook-row-title">今日听力</span>
        <span className="notebook-muted">{today.remaining ? `还剩 ${today.remaining} 项` : '做完了'}</span>
        <RowChevron />
      </Row>}
      {!!mistakes && <Row action={{ kind: 'link', href: mistakesHref(), label: '我的错题', onNavigate: () => onOpen(MISTAKES_NOTEBOOK_ID) }}>
        <span className="notebook-row-title">我的错题</span>
        <span className="notebook-muted">{mistakes} 道</span>
        <RowChevron />
      </Row>}
    </RowList>}
    <SkeletonGate pending={!notebooks && !loadError} label="正在读取听力题本" skeleton={<RowListSkeleton />}>
    {loadError && <EmptyState scene="offline" role="alert" action={{ label: '重试', onClick: () => {
      setLoadError('')
      setAttempt(value => value + 1)
    } }}>{loadError}</EmptyState>}
    {notebooks?.length === 0 && <EmptyState scene="listening" action={{
      label: '新建题本', onClick: () => openEdit({ kind: 'create' }, document.activeElement as HTMLElement | null),
    }}>还没有听力题本。</EmptyState>}
    {phone && !!notebooks?.length && <ListeningHome notebooks={notebooks} today={today} mistakes={mistakes} canReplay={canReplay} skills={skills}
      renderMenu={notebookMenu} onOpen={onOpen} onOpenMistakes={() => onOpen(MISTAKES_NOTEBOOK_ID)}
      onCreate={trigger => openEdit({ kind: 'create' }, trigger)} onFind={id => { setStem(id); find.enter() }} />}
    {!phone && !!notebooks?.length && <RowList aria-labelledby="notebook-collection-heading">
      {notebooks.map(notebook => <Row key={notebook.id} data-notebook-id={notebook.id} action={{
        kind: 'link', href: notebookHref(notebook.id), label: notebook.name, onNavigate: () => onOpen(notebook.id),
      }}>
        <span className="notebook-row-title">{notebook.name}</span>
        <span className="notebook-muted">{notebook.itemCount} 题</span>
        {notebookMenu(notebook)}
      </Row>)}
    </RowList>}
    </SkeletonGate>
    <Dialog
      open={edit !== null} onClose={() => setEdit(null)} busy={busy} size={deleting ? 'sm' : 'md'}
      tone={deleting ? 'alert' : 'dialog'} returnFocus={() => returnFocus.current()}
      title={deleting ? `删除「${edit.notebook.name}」？` : edit?.kind === 'rename' ? '重命名题本' : '新建题本'}
      description={deleting ? (edit.notebook.itemCount ? `题本及其中的 ${edit.notebook.itemCount} 道题将永久删除。` : '题本将永久删除。') : undefined}
      cancel={{ label: '取消' }}
      confirm={{ label: deleting ? '删除题本' : edit?.kind === 'rename' ? '保存名称' : '创建题本',
        busy, disabled: !deleting && !validNotebookName(name) }}
      onSubmit={event => { event.preventDefault(); void save() }}
    >
      {!deleting && <TextField label="题本名称" value={name}
        error={name.trim() && !validNotebookName(name) ? '题本名称最多 100 个字符。' : undefined}
        disabled={busy} onChange={event => setName(event.target.value)} />}
      {error && <Notice kind="error" danger>{error}</Notice>}
    </Dialog>
  </main>
}
