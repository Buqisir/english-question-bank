import { shortPaperTitle } from '../../../../shared/paper-title/shortPaperTitle.mjs'
import { useEffect, useState } from 'react'
import { Button } from '../../shared-ui/Button'
import { ChipToggle } from '../../shared-ui/Chip'
import { InfoButton } from '../../shared-ui/InfoButton'
import { Notice } from '../../shared-ui/Notice'
import { readSimilarMaterial, readSimilarMaterials, type SimilarCard, type SimilarFocus, type SimilarMaterial, type SimilarResult } from './api'
import { segmentHeading, type MaterialEntry } from './practiceUnits'

/**
 * 「再练同类」（Spec「听力题本 · 听后训练与相似推荐 Spec v2」第一刀，Owner 2026-12-08「开干」）：
 * 核对后有错题时，在题目下面给 3 段同类材料，直接在这里练，也可以加入题本。
 * 默认只推没做过的；「做过的」只在学生自己点时才出现。说明收进 ⓘ（DESIGN.md §5 Hints H4）。
 * 卡片只带离线快照里的信息；点「练这段 / 加入题本」时才取那一段的题和录音（服务器读一卷约 1 秒）。
 */

export type SimilarSeed = { paperId: string; questionId: string; choice: string | null }

type Mode = 'new' | 'seen'
type State = { key: string } & ({ status: 'error' } | { status: 'ready'; result: SimilarResult })

const isPlayableMaterial = (material: SimilarMaterial): material is SimilarMaterial & { entries: MaterialEntry[] } =>
  material.entries.length > 0 && material.entries.every(entry => entry.audio !== null)

const cardKey = (card: SimilarCard) => `${card.paperId}|${card.segmentId}`

// 同一类坑错到第 2 道时温和提示一次（Spec v2 第二刀「不打扰」）：每类坑在这台设备上只提示一回。
const NUDGE_KEY = 'eqb-listening-trap-nudge-v1'

function nudgedTraps(): string[] {
  try {
    const saved = JSON.parse(window.localStorage.getItem(NUDGE_KEY) ?? '[]')
    return Array.isArray(saved) ? saved.filter(item => typeof item === 'string') : []
  } catch { return [] }
}

function rememberNudge(trap: string) {
  try { window.localStorage.setItem(NUDGE_KEY, JSON.stringify([...new Set([...nudgedTraps(), trap])])) } catch { /* Storage may be off. */ }
}
type Opening = { key: string; action: 'practise' | 'add' }

export function SimilarSuggestions({ seed, focus = 'similar', onPractise, onAdd }: {
  seed: SimilarSeed
  /** trap：「我的错题」里的「同坑新题」，只推掉进同一类坑的材料。 */
  focus?: SimilarFocus
  onPractise: (material: SimilarMaterial & { entries: MaterialEntry[] }) => void
  onAdd: (material: SimilarMaterial, trigger: HTMLButtonElement) => void
}) {
  const [mode, setMode] = useState<Mode>('new')
  const [loaded, setLoaded] = useState<State | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [opening, setOpening] = useState<Opening | null>(null)
  const [failed, setFailed] = useState<ReadonlySet<string>>(new Set())
  const { paperId, questionId, choice } = seed
  const key = JSON.stringify([paperId, questionId, choice, mode, focus, attempt])
  // 换了种子题或范围，旧结果不算数，显示「正在挑」。
  const state = loaded?.key === key ? loaded : { status: 'loading' as const }

  useEffect(() => {
    const controller = new AbortController()
    readSimilarMaterials({ paperId, questionId, choice }, mode, controller.signal, focus)
      .then(result => setLoaded({ key, status: 'ready', result }))
      .catch(() => { if (!controller.signal.aborted) setLoaded({ key, status: 'error' }) })
    return () => controller.abort()
  }, [paperId, questionId, choice, mode, focus, key])

  // 这一刀第一次看到「这类坑掉过 2 次」时记下，以后同类坑不再提示。
  const trap = state.status === 'ready' ? state.result.seed?.trap ?? null : null
  const misses = state.status === 'ready' ? state.result.trapMisses ?? 0 : 0
  const [alreadyNudged] = useState(() => new Set(nudgedTraps()))
  const showNudge = focus === 'similar' && trap !== null && misses >= 2 && !alreadyNudged.has(trap.id)
  const nudgedTrap = showNudge ? trap.id : null
  useEffect(() => { if (nudgedTrap) rememberNudge(nudgedTrap) }, [nudgedTrap])

  // 这卷还没标好同类标签：整块不出现，不留空架子。
  if (state.status === 'ready' && !state.result.available) return null
  const materials = state.status === 'ready' ? state.result.materials : []

  async function open(card: SimilarCard, action: Opening['action'], trigger: HTMLButtonElement) {
    if (opening) return
    const key = cardKey(card)
    setOpening({ key, action })
    try {
      const material = await readSimilarMaterial(card)
      if (!isPlayableMaterial(material)) throw new Error('unplayable')
      if (action === 'practise') onPractise(material)
      else onAdd(material, trigger)
    } catch {
      setFailed(previous => new Set(previous).add(key))
    } finally {
      setOpening(null)
    }
  }

  return <section className="material-similar" aria-labelledby="material-similar-title">
    <header className="material-similar-head">
      <h3 id="material-similar-title">{focus === 'trap' ? '同坑新题' : '再练同类'}</h3>
      <InfoButton question="怎么挑的？" topic={focus === 'trap' ? '同坑新题' : '再练同类'}>
        {focus === 'trap'
          ? <p>只挑有题和这道一样、错项是同一类坑的材料；问法和话题也一样的排前面。</p>
          : <p>按你错的这道题挑：先看问法一样不一样（比如都问原因），再看你掉进的坑一样不一样，最后看话题和语速。</p>}
        <p>不推这套卷里的，也不推同一段录音在别的卷里的重复收录。默认只推你没做过的。</p>
      </InfoButton>
      <div className="material-similar-modes" role="group" aria-label="推荐范围">
        <ChipToggle pressed={mode === 'new'} onClick={() => setMode('new')}>新题</ChipToggle>
        <ChipToggle pressed={mode === 'seen'} onClick={() => setMode('seen')}>做过的</ChipToggle>
      </div>
    </header>
    {showNudge && trap && <Notice kind="info">{`「${trap.label}」这类坑你已经掉过 ${misses} 次，可以在「我的错题」里集中看。`}</Notice>}
    {state.status === 'loading' ? <Notice kind="waiting">正在挑同类材料</Notice>
      : state.status === 'error' ? <Notice kind="error" action={{ label: '重试', onClick: () => setAttempt(value => value + 1) }}>同类材料没取到。</Notice>
      : !materials.length ? <p className="notebook-muted">{mode === 'new' ? '暂时没有合适的新材料。' : '还没有做过的同类材料。'}</p>
      : <ul className="material-similar-list">
        {materials.map(card => {
          const key = cardKey(card)
          return <li key={key} className="material-similar-item">
            <div className="material-similar-text">
              <span className="material-similar-title">{card.paperTitle ? shortPaperTitle(card.paperId, card.paperTitle) : card.paperId}</span>
              <span className="notebook-muted">{[segmentHeading(card.segmentId, card.questionNumbers), card.topic.subtopic].filter(Boolean).join(' · ')}</span>
              {!!card.reasons.length && <span className="material-similar-reasons">{card.reasons.map(reason => reason.label).join(' · ')}</span>}
              {failed.has(key) && <span className="material-similar-failed" role="status">这段暂时打不开，换一段试试。</span>}
            </div>
            {!failed.has(key) && <div className="material-similar-actions">
              <Button tone="strong" size="sm" busy={opening?.key === key && opening.action === 'practise'}
                onClick={event => void open(card, 'practise', event.currentTarget)}>练这段</Button>
              <Button tone="subtle" size="sm" busy={opening?.key === key && opening.action === 'add'}
                onClick={event => void open(card, 'add', event.currentTarget)}>加入题本</Button>
            </div>}
          </li>
        })}
      </ul>}
  </section>
}
