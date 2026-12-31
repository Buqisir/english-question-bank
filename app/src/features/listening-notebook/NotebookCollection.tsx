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
import { newIntent } from '../../services/createOnce.ts'
import { createNotebook, deleteNotebook, foundKey, listNotebooks, notebookErrorCopy, notebookHref, readListeningSkills, readMistakes, renameNotebook, validNotebookName, type Notebook } from './api'
import { MISTAKES_NOTEBOOK_ID, mistakesHref } from './mistakesRoute'
import { readAttemptedKeys, readToday, replayHref, todayHref } from '../listening-today/api'
import { pendingRecords } from '../../services/studyOutbox.ts'
import { Headphones } from '../../icons'
import { ButtonLink } from '../../shared-ui/Button'
import { STEM_TYPES } from '../../../../shared/listening-rec/taxonomy.mjs'
import { ListeningFinder } from './phone/ListeningFinder'
import { ListeningHome } from './phone/ListeningHome'
import { MaterialScreen } from './phone/PracticeScreen'
import { nextLesson, readStarter, type Lesson, type Starter } from './phone/starter'
import { useHistoryLayer, usePhone } from './phone/historyLayer'
import type { Today } from '../listening-today/api'
import type { FoundMaterial, SkillCell } from './api'
import './phone/listeningPhone.css'
import './listeningNotebook.css'

type Edit = { kind: 'create'; intent: string } | { kind: 'rename' | 'delete'; notebook: Notebook }

export function NotebookCollection({ userId, onOpen }: { userId: string; onOpen: (id: string) => void }) {
  const phone = usePhone()
  const find = useHistoryLayer('find')
  const practice = useHistoryLayer('find-practice')
  const [skills, setSkills] = useState<SkillCell[]>([])
  const [stem, setStem] = useState('detail')
  const [found, setFound] = useState<FoundMaterial | null>(null)
  const [practised, setPractised] = useState<ReadonlySet<string>>(new Set())
  const [notebooks, setNotebooks] = useState<Notebook[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [mistakes, setMistakes] = useState<number | null>(null)
  const [today, setToday] = useState<Today | null>(null)
  const [canReplay, setCanReplay] = useState(false)
  /** 一段都没做过的新学生：首页最上面给一段马上能听的。 */
  const [starter, setStarter] = useState<Starter | null>(null)
  const [lesson, setLesson] = useState<Lesson | null>(null)
  const [edit, setEdit] = useState<Edit | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const returnFocus = useRef<() => HTMLElement | null>(() => null)

  // 刷新后历史里还留着「在做题」，但手上没有题：照首页算。
  const inPractice = practice.open && (lesson !== null || found !== null)
  // 找题里会加进题本、会新建题本：回到首页重读一次，读不到就留着手上这份。
  const away = phone && (find.open || inPractice)
  const listed = useRef(false)
  useEffect(() => {
    if (away) return
    let active = true
    listNotebooks().then(result => {
      if (!active) return
      listed.current = true
      setNotebooks(result.notebooks)
    }).catch(reason => {
      if (active && !listed.current) setLoadError(notebookErrorCopy(reason, '读取题本'))
    })
    return () => { active = false }
  }, [attempt, away])

  // 我的错题（Spec v2 第二刀）放在题本列表最上面；读不到就不出这一行，不挡题本。
  // 找题里练完一段退回来再读一次：错题、今日听力、连着听都会变。
  useEffect(() => {
    if (inPractice) return
    const controller = new AbortController()
    readMistakes(controller.signal).then(result => setMistakes(result.total)).catch(() => {})
    // 今日听力（听力题本后续规划 E 部分）：放在我的错题上面；今天没东西可做或读不到就不出这一行。
    const today = readToday(userId, controller.signal)
    // 连着听只放核对过的材料；一题都没核对过就不出这个键。
    const first = readAttemptedKeys(controller.signal).then(async keys => {
      setCanReplay(keys.size > 0)
      setStarter(phone && !keys.size && !pendingRecords(userId).some(item => item.kind === 'attempt') ? await readStarter(controller.signal) : null)
    }).catch(() => {})
    // 新学生那张卡定下来再出今日听力，不让两张卡换来换去。
    Promise.all([today, first]).then(([result]) => setToday(result.total ? result : null)).catch(() => {})
    readListeningSkills(controller.signal).then(result => setSkills(result.stem ?? [])).catch(() => {})
    return () => controller.abort()
  }, [phone, inPractice, userId])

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
        const { notebook } = edit.kind === 'create' ? await createNotebook(name, edit.intent) : await renameNotebook(edit.notebook.id, name)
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
  const practising = practice.open && !lesson && found !== null
  const onChecked = (key: string) => setPractised(value => new Set(value).add(key))
  if (phone && practice.open && lesson) {
    const next = nextLesson(lesson, practised)
    return <MaterialScreen key={foundKey(lesson.card)} card={lesson.card} entries={lesson.entries} userId={userId} title="短对话"
      finish={next ? { label: '再听一段', onClick: () => { setLesson(next); window.scrollTo({ top: 0 }) } } : { label: '回到听力首页', onClick: practice.leave }}
      onChecked={() => onChecked(foundKey(lesson.card))} onExit={practice.leave} />
  }
  if (phone && (find.open || practising)) return <>
    <ListeningFinder stem={stem} order={order} onStem={setStem} practised={practised} hidden={practising}
      onOpen={material => { setLesson(null); setFound(material); practice.enter() }} />
    {practising && <MaterialScreen key={foundKey(found)} card={found} userId={userId} title={STEM_TYPES[stem as keyof typeof STEM_TYPES]}
      onChecked={() => onChecked(foundKey(found))} onExit={practice.leave} />}
  </>
  return <main className={phone ? 'notebook-collection lphone' : 'notebook-collection'} aria-labelledby="notebook-collection-heading">
    <div className="notebook-heading">
      <h2 id="notebook-collection-heading" ref={heading} tabIndex={-1}>听力题本</h2>
      <span className="notebook-controls">
        {!phone && canReplay && <ButtonLink tone="quiet" icon={<Headphones size={16} />} href={replayHref()}>连着听</ButtonLink>}
        {!phone && !!notebooks?.length && <Button tone="primary" onClick={event => openEdit({ kind: 'create', intent: newIntent() }, event.currentTarget)}>新建题本</Button>}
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
    {/* 手机上一本题本都没有也先能找题练；新建题本就在书架上。 */}
    {!phone && notebooks?.length === 0 && <EmptyState scene="listening" action={{
      label: '新建题本', onClick: () => openEdit({ kind: 'create', intent: newIntent() }, document.activeElement as HTMLElement | null),
    }}>还没有听力题本。</EmptyState>}
    {phone && notebooks && <ListeningHome notebooks={notebooks} today={today} mistakes={mistakes} canReplay={canReplay} skills={skills}
      starter={starter && !practised.has(foundKey(starter.card)) ? starter : null} onStart={() => { setLesson(starter); practice.enter() }}
      renderMenu={notebookMenu} onOpen={onOpen} onOpenMistakes={() => onOpen(MISTAKES_NOTEBOOK_ID)}
      onCreate={trigger => openEdit({ kind: 'create', intent: newIntent() }, trigger)} onFind={id => { setStem(id); find.enter() }} />}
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
