import { useEffect, useState } from 'react'
import { shortPaperTitle } from '../../../../../shared/paper-title/shortPaperTitle.mjs'
import { STEM_TYPES, STEM_TYPE_HINTS } from '../../../../../shared/listening-rec/taxonomy.mjs'
import { Button } from '../../../shared-ui/Button'
import { ChipToggle } from '../../../shared-ui/Chip'
import { EmptyState } from '../../../shared-ui/EmptyState'
import { ScrollRow } from '../../../shared-ui/ScrollRow'
import { RowListSkeleton } from '../../../shared-ui/RowListSkeleton'
import { SkeletonGate } from '../../../shared-ui/Skeleton'
import { Toast } from '../../../shared-ui/Toast'
import { AddNotebookDialog, type NotebookSelection } from '../AddNotebookDialog'
import { findListeningMaterials, readSimilarMaterial, type FoundMaterial, type MaterialLength } from '../api'

const LENGTHS: { id: MaterialLength; label: string }[] = [
  { id: 'short', label: '短对话' }, { id: 'long', label: '长对话' }, { id: 'talk', label: '独白' },
]

/**
 * 找想练的题：先选问法（按自己最常错的排在前面），再按长短、话题收窄，点开就练。
 * 练完退出来，选过的条件还在。
 */
export function ListeningFinder({ stem, order, onStem, length, onLength, onOpen }: {
  stem: string
  /** 问法从弱到强。 */
  order: readonly string[]
  onStem: (id: string) => void
  length: MaterialLength | null
  onLength: (value: MaterialLength | null) => void
  onOpen: (material: FoundMaterial) => void
}) {
  const [found, setFound] = useState<{ stem: string; materials: FoundMaterial[] } | null>(null)
  const [failed, setFailed] = useState(false)
  const [theme, setTheme] = useState<string | null>(null)
  const [adding, setAdding] = useState<NotebookSelection | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [added, setAdded] = useState<string | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    findListeningMaterials(stem, controller.signal).then(({ materials }) => { setFailed(false); setFound({ stem, materials }) })
      .catch(() => { if (!controller.signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [stem])
  const ready = found?.stem === stem ? found.materials : null
  const byLength = ready?.filter(item => !length || item.length === length) ?? []
  const themes = [...new Set(byLength.flatMap(item => item.topic.themeGroup ? [item.topic.themeGroup] : []))]
  const activeTheme = theme && themes.includes(theme) ? theme : null
  const shown = byLength.filter(item => !activeTheme || item.topic.themeGroup === activeTheme)

  async function add(item: FoundMaterial, trigger: HTMLButtonElement) {
    setBusy(`${item.paperId}|${item.segmentId}`)
    try {
      const { entries } = await readSimilarMaterial(item)
      const [lead] = entries
      setAdding({ paperId: item.paperId, groupId: lead.source.groupId, sourceAssetVersion: lead.publication.sourceAssetVersion,
        publicationDigest: lead.publication.publicationDigest, preselectAll: true, trigger,
        questions: entries.map(entry => ({ questionId: entry.source.questionId, questionNo: String(entry.question.questionNo), stem: entry.question.stem })) })
    } catch { setAdded('这段没取到，稍后再试。') } finally { setBusy(null) }
  }

  return <div className="lphone lphone-find">
    <header className="lphone-head"><h2>找想练的题</h2></header>
    <div className="lphone-filters">
      <ScrollRow className="lphone-chips" role="group" aria-label="问法">
        {order.map(id => <ChipToggle key={id} pressed={id === stem} onClick={() => onStem(id)}>{STEM_TYPES[id as keyof typeof STEM_TYPES]}</ChipToggle>)}
      </ScrollRow>
      <ScrollRow className="lphone-chips" role="group" aria-label="长短和话题">
        {LENGTHS.map(item => <ChipToggle key={item.id} pressed={length === item.id}
          onClick={() => onLength(length === item.id ? null : item.id)}>{item.label}</ChipToggle>)}
        {themes.length > 1 && <i className="lphone-chip-gap" aria-hidden="true" />}
        {themes.length > 1 && themes.map(item => <ChipToggle key={item} pressed={activeTheme === item}
          onClick={() => setTheme(activeTheme === item ? null : item)}>{item}</ChipToggle>)}
      </ScrollRow>
    </div>
    <p className="lphone-hint">{stem === 'detail' ? '问录音里直接说到的事实，比如买了什么、谁来接。' : STEM_TYPE_HINTS[stem as keyof typeof STEM_TYPE_HINTS].split('例：')[0]}</p>
    <SkeletonGate pending={!ready && !failed} label="正在找题" skeleton={<RowListSkeleton rows={4} detail />}>
      {failed ? <EmptyState scene="offline" role="alert">题没找到，稍后再试。</EmptyState>
        : ready && !shown.length ? <EmptyState scene="listening" action={{ label: '不限长短和话题', onClick: () => { onLength(null); setTheme(null) } }}>这样选没有题。</EmptyState>
        : <ul className="lphone-finds">
          {shown.map(item => <li key={`${item.paperId}|${item.segmentId}`} className="lphone-find-card">
            <button type="button" className="lphone-find-open" onClick={() => onOpen(item)}>
              <span className="lphone-find-title">{item.topic.subtopic ?? item.topic.themeGroup ?? '听力材料'}</span>
              <span className="notebook-muted">{[LENGTHS.find(entry => entry.id === item.length)?.label, `${item.questionNumbers.length} 题`,
                item.paperTitle && shortPaperTitle(item.paperId, item.paperTitle)].filter(Boolean).join(' · ')}</span>
            </button>
            <Button tone="strong" size="lg" busy={busy === `${item.paperId}|${item.segmentId}`}
              onClick={event => void add(item, event.currentTarget)}>加入题本</Button>
          </li>)}
        </ul>}
    </SkeletonGate>
    {adding && <AddNotebookDialog selection={adding} onClose={() => setAdding(null)} onAdded={setAdded} />}
    <Toast message={added} token={added} duration={4000} onClose={() => setAdded(null)} />
  </div>
}
