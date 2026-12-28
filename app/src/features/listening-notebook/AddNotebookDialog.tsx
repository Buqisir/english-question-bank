import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Dialog } from '../../shared-ui/Dialog'
import { SelectField, TextField } from '../../shared-ui/Field'
import { Notice } from '../../shared-ui/Notice'
import { newIntent } from '../../services/createOnce.ts'
import { addNotebookItems, createNotebook, listNotebooks, NotebookError, notebookErrorCopy, validNotebookName, type AddQuestion, type Notebook, type NotebookEntry } from './api'
import './listeningNotebook.css'

export type NotebookSelection = Omit<AddQuestion, 'questionId'> & {
  questions: { questionId: string; questionNo: string; stem: string }[]
  /** 整段材料一起收（「再练同类」）：打开时题目都勾上。 */
  preselectAll?: boolean
  trigger: HTMLButtonElement | null
}

export function AddNotebookDialog({ selection, onClose, onAdded, defaultNotebookId, heldIn, onItemsAdded }: {
  selection: NotebookSelection
  onClose: () => void
  onAdded: (message: string) => void
  /** 打开时默认选中的题本（在题本里加，就默认加到这本）。 */
  defaultNotebookId?: string
  /** 已经收全这几道题的题本：排在后面，写明已收，不能再选。 */
  heldIn?: readonly string[]
  onItemsAdded?: (notebookId: string, items: NotebookEntry[], notebookName: string, /** 这段的题都收进去了。 */ whole: boolean) => void
}) {
  const [notebooks, setNotebooks] = useState<Notebook[] | null>(null)
  const [target, setTarget] = useState('')
  const [name, setName] = useState('')
  const [chosen, setChosen] = useState<string[]>(() => selection.preselectAll ? selection.questions.map(question => question.questionId) : [])
  const [attempt, setAttempt] = useState(0)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState<unknown>(null)
  const [stale, setStale] = useState(false)
  const [busy, setBusy] = useState(false)
  const [intent] = useState(newIntent)
  const active = useRef(false)

  useLayoutEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  const heldKey = JSON.stringify(heldIn ?? [])
  const isHeld = (id: string) => heldIn?.includes(id) ?? false
  useEffect(() => {
    let current = true
    const held = JSON.parse(heldKey) as string[]
    listNotebooks().then(result => {
      if (!current) return
      const open = result.notebooks.filter(item => !held.includes(item.id))
      setNotebooks([...open, ...result.notebooks.filter(item => held.includes(item.id))])
      setTarget((open.find(item => item.id === defaultNotebookId) ?? open[0])?.id ?? '')
    }).catch(reason => {
      if (current) setLoadError(notebookErrorCopy(reason, '读取题本'))
    })
    return () => { current = false }
  }, [attempt, defaultNotebookId, heldKey])

  function retryList() {
    setNotebooks(null)
    setError(null)
    setLoadError('')
    setAttempt(value => value + 1)
  }

  const missingTarget = error instanceof NotebookError && error.code === 'LISTENING_NOTEBOOK_NOT_FOUND'
  const canSubmit = !!notebooks && !!chosen.length && !stale && !missingTarget && (target !== '' || validNotebookName(name))
  async function submit() {
    if (!notebooks || !canSubmit || busy || !active.current) return
    setBusy(true)
    setError(null)
    try {
      let notebook = notebooks.find(item => item.id === target)
      if (!notebook) {
        ({ notebook } = await createNotebook(name, intent))
        if (!active.current) return
        // A retry of the add uses the notebook already created by this submission.
        const created = notebook
        setNotebooks(items => [created, ...(items ?? [])])
        setTarget(notebook.id)
      }
      const { paperId, groupId, sourceAssetVersion, publicationDigest } = selection
      const items = selection.questions.filter(question => chosen.includes(question.questionId)).map(({ questionId }) => ({
        paperId, groupId, sourceAssetVersion, publicationDigest, questionId,
      }))
      const { addedCount, items: addedItems } = await addNotebookItems(notebook.id, items)
      onItemsAdded?.(notebook.id, addedItems, notebook.name, items.length === selection.questions.length)
      if (!active.current) return
      const duplicates = items.length - addedCount
      onAdded(addedCount ? `已向「${notebook.name}」加入 ${addedCount} 题${duplicates ? `，${duplicates} 题已在本中` : ''}` : `「${notebook.name}」里本来就有这 ${duplicates} 题`)
      onClose()
    } catch (reason) {
      if (!active.current) return
      if (reason instanceof NotebookError && ['LISTENING_NOTEBOOK_SOURCE_CHANGED', 'LISTENING_NOTEBOOK_SOURCE_UNAVAILABLE', 'LISTENING_NOTEBOOK_QUESTION_INVALID'].includes(reason.code ?? '')) {
        setStale(true)
      }
      setError(reason)
    } finally {
      if (active.current) setBusy(false)
    }
  }

  return <Dialog open onClose={onClose} returnFocus={() => selection.trigger} title="加入题本" size="lg" busy={busy}
    cancel={{ label: '取消' }}
    confirm={{ label: chosen.length ? `加入 ${chosen.length} 题` : '加入所选题目', busy, disabled: !canSubmit }}
    onSubmit={event => { event.preventDefault(); void submit() }}
  >
    <div className="notebook-dialog-fields">
      <fieldset className="notebook-choices" disabled={busy || stale}>
        <legend>选择听力题</legend>
        <div className="notebook-pick-list">
          {selection.questions.map(question => <label className="notebook-choice" key={question.questionId}>
            <input type="checkbox" checked={chosen.includes(question.questionId)} onChange={event => {
              const checked = event.target.checked
              setChosen(ids => checked ? [...ids, question.questionId] : ids.filter(id => id !== question.questionId))
            }} />
            <span>第 {question.questionNo} 题</span>
            <span className="notebook-paper" lang="en">{question.stem}</span>
          </label>)}
        </div>
      </fieldset>
      {loadError ? <Notice kind="error" action={{ label: '重试', onClick: retryList }}>{loadError}</Notice>
        : !notebooks && <Notice kind="waiting">正在读取题本</Notice>}
      {!!notebooks?.length && <SelectField label="保存到" value={target} onChange={event => setTarget(event.target.value)} disabled={busy || stale}>
        {notebooks.map(notebook => <option value={notebook.id} key={notebook.id} disabled={isHeld(notebook.id)}>{notebook.name}（{isHeld(notebook.id) ? '已收' : `${notebook.itemCount} 题`}）</option>)}
        <option value="">新建题本</option>
      </SelectField>}
      {notebooks && !target && <TextField label="新题本名称" value={name}
        error={name.trim() && !validNotebookName(name) ? '题本名称最多 100 个字符。' : undefined}
        disabled={busy || stale} onChange={event => setName(event.target.value)} />}
      {error != null && <Notice kind="error" danger action={stale ? { label: '刷新整卷', onClick: () => window.location.reload() }
        : missingTarget ? { label: '刷新题本列表', onClick: retryList } : undefined}>{notebookErrorCopy(error, '加入题本')}</Notice>}
    </div>
  </Dialog>
}
