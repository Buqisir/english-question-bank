// 开始页（规格第 1 节第 2 条）：这组题能生成的页面类型，勾选和页数，「生成 N 页课件」，「从空白开始」；
// 讲评和原文、答案对不上的地方折在按钮上面，生成前先看一眼。
import { useMemo, useState } from 'react'
import { ChevronDown } from '../../icons'
import { Button } from '../../shared-ui/Button.tsx'
import { Checkbox } from '../../shared-ui/Checkbox.tsx'
import { FoldSection } from '../../shared-ui/FoldSection.tsx'
import { Surface } from '../../shared-ui/Surface.tsx'
import { Toast } from '../../shared-ui/Toast.tsx'
import { deckPageKindOptions } from '../../../../shared/deck/generate.mjs'
import type { DeckPageKind } from '../../../../shared/deck/recipe.d.mts'
import type { DeckSource } from '../../../../shared/deck/source.d.mts'
import { deckMeasure, knownDeckQrImage } from './deckRecipe.ts'

export type DeckStartPageProps = {
  source: DeckSource
  onGenerate: (kinds: DeckPageKind[]) => Promise<void>
  onBlank: () => void
}

export function DeckStartPage({ source, onGenerate, onBlank }: DeckStartPageProps) {
  const options = useMemo(() => deckPageKindOptions(source, { measure: deckMeasure(), qrImage: knownDeckQrImage(source) }), [source])
  const [generating, setGenerating] = useState(false)
  const [failed, setFailed] = useState(0)
  const [selected, setSelected] = useState<ReadonlySet<DeckPageKind>>(
    () => new Set(options.filter(option => option.defaultSelected).map(option => option.kind)),
  )
  const chosen = options.filter(option => selected.has(option.kind))
  const pageCount = chosen.reduce((sum, option) => sum + option.pageCount, 0)
  const toggle = (kind: DeckPageKind, on: boolean) => setSelected(current => {
    const next = new Set(current)
    if (on) next.add(kind)
    else next.delete(kind)
    return next
  })

  return (
    <div className="deck-start-body">
      <header className="deck-start-head">
        <h1>{source.groupTitle}</h1>
        <p className="deck-start-meta">
          {source.paperTitle}
          <span aria-hidden="true"> · </span>
          第 {source.questionRange.from}–{source.questionRange.to} 题
        </p>
      </header>
      <Surface variant="board" padding="md" className="deck-start-kinds">
        <fieldset>
          <legend className="visually-hidden">要哪几类页</legend>
          <ul>
            {options.map(option => (
              <li key={option.kind}>
                <Checkbox
                  checked={selected.has(option.kind)}
                  onChange={event => toggle(option.kind, event.currentTarget.checked)}
                  data-deck-kind={option.kind}
                >
                  <span className="deck-start-kind-label">{option.label}</span>
                  <span className="deck-start-kind-count">{option.pageCount} 页</span>
                </Checkbox>
              </li>
            ))}
          </ul>
        </fieldset>
      </Surface>
      {source.unplaced.length ? (
        <FoldSection className="deck-start-check" summaryClassName="deck-start-check-title"
          summary={open => <>讲评有 {source.unplaced.length} 处要核对<ChevronDown size={16} aria-hidden="true" data-open={open ? '' : undefined} /></>}>
          <ul>{source.unplaced.map((item, index) => <li key={index}>{item}</li>)}</ul>
        </FoldSection>
      ) : null}
      <div className="deck-start-actions">
        <Button tone="primary" size="lg" disabled={pageCount === 0} busy={generating} onClick={() => {
          setGenerating(true)
          onGenerate(chosen.map(option => option.kind)).catch(() => { setGenerating(false); setFailed(count => count + 1) })
        }}>
          {`生成 ${pageCount} 页课件`}
        </Button>
        <Button tone="quiet" size="lg" onClick={onBlank}>从空白开始</Button>
      </div>
      <Toast message={failed ? '没生成出来，再试一次' : null} token={failed} kind="error" duration={6000} onClose={() => setFailed(0)} />
    </div>
  )
}
