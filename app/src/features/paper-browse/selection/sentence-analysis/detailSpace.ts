import { coverage, difficulties, difficultyBubble, restoreSummary, unitBubble, unitDisplayLabel, unitText, voiceLine } from '../../../../../../shared/sentence-analysis/derive.mjs'
import type { BubbleModel, SentenceAnalysisV1 } from '../../../../../../shared/sentence-analysis/types.d.mts'
import { unitFormPart } from '../../../../../../shared/sentence-analysis/enums.mjs'
import { CRUX_TITLE } from './sentenceCardView'
import { canEnterUnit, capsuleLabel, hasPersistentLabel, outgoingRelations, relationDisplay, relationFallback } from './sentencePresentation'

type Piece = { className: string; text: string }

// 三行：手机上最长的一句讲解加两枚键也放得下，不出现切掉一半的字。
const MAX_HEIGHT = 74
const MIN_HEIGHT = 32
const ENTER: Piece = { className: 'sa-bubble-action sa-layer-btn sa-enter-action', text: '看内部 →' }

function restorePieces(model: BubbleModel): Piece[] {
  if (!model.restore) return []
  const labels = [model.restore.label, model.restore.kindLabel === '代入先行词' ? '收起代入' : '看原句']
  return [{ className: 'sa-bubble-action', text: labels.sort((a, b) => b.length - a.length)[0] }]
}

/**
 * Every explanation line this sentence can show, each at its fullest (title,
 * body, every action that may join it), across all reading layers. Erring
 * long only costs space; erring short would let a selection overflow.
 */
export function detailCandidates(analysis: SentenceAnalysisV1): Piece[][] {
  const lines: Piece[][] = []
  if (analysis.crux) lines.push([{ className: 'sa-bubble-title', text: CRUX_TITLE }, { className: 'sa-bubble-body', text: analysis.crux.textZh }])
  for (const flag of difficulties(analysis)) {
    const model = difficultyBubble(analysis, flag)
    lines.push([
      ...(model.uncertain ? [{ className: 'sa-bubble-unsure', text: '不确定' }] : []),
      ...(model.body ? [{ className: 'sa-bubble-body', text: model.body }] : []),
      ...restorePieces(model),
    ])
  }
  for (const unit of analysis.units) {
    if (!coverage(analysis, unit.id).size) continue
    const model = unitBubble(analysis, unit.id)
    // The line names a unit only when no capsule already does; a numbered
    // member's capsule only says ②.
    const named = !hasPersistentLabel(analysis, unit) || capsuleLabel(analysis, unit, false) !== capsuleLabel(analysis, unit, true)
    const title = named ? [{ className: 'sa-bubble-title', text: unitDisplayLabel(analysis, unit) || '' }]
      : unitFormPart(unit) ? [{ className: 'sa-bubble-title sa-bubble-form', text: unitFormPart(unit) }] : []
    const relations = outgoingRelations(analysis, unit.id)
    // Only drawable relations fall back to text, and only when no route fits.
    const fallback = model?.body ? [] : [...new Set(relations.filter(relation => relationDisplay(analysis, relation) !== 'hidden')
      .flatMap(relation => relation.to.map(target => relationFallback(analysis, relation.kind, target))).filter(Boolean))]
      .map(text => ({ className: 'sa-bubble-body', text }))
    const subject = voiceLine(analysis, unit) ? '' : analysis.units.filter(item => relations.some(relation => relation.kind === 'logical-subject'
      && relation.certainty === 'certain' && relation.to.includes(item.id)) && coverage(analysis, item.id).size)
      .map(item => unitText(analysis, item)).join('、')
    const actions = [
      ...(subject ? [{ className: 'sa-bubble-action sa-subject-action', text: `逻辑主语：${subject}` }] : []),
      ...(canEnterUnit(analysis, unit.id) ? [ENTER] : []),
    ]
    // Fallback text appears only when a route fails; otherwise the relation
    // line may take its place, so both variants are measured.
    const relation = model?.relation && !subject ? [{ className: 'sa-bubble-body', text: model.relation }] : []
    const texts: Piece[][] = model?.body ? [[{ className: 'sa-bubble-body', text: model.body }]] : [fallback, relation]
    for (const text of texts) {
      lines.push([
        ...title,
        ...(model?.uncertain ? [{ className: 'sa-bubble-unsure', text: '不确定' }] : []),
        ...text,
        ...(model ? restorePieces(model) : []),
        ...actions,
      ])
    }
    const restoreId = model?.restore?.id
    const summary = restoreId ? restoreSummary(analysis, restoreId) : null
    if (model && restoreId) {
      const restored = analysis.restores.find(item => item.id === restoreId)?.kind === 'antecedent' ? '框里是代入以后的从句，框外还是原文' : summary
      if (restored) lines.push([...title, { className: 'sa-bubble-body', text: restored }, ...restorePieces(model)])
    }
  }
  return lines.filter(line => line.some(piece => piece.text))
}

/**
 * Height of the explanation slot: the tallest line this sentence can show.
 * The caller shows every legend item while measuring (data-measuring), so the
 * slot is at its narrowest and the line fits in every reading layer.
 */
export function measureDetailHeight(row: HTMLElement, slot: HTMLElement, lines: Piece[][]) {
  if (!lines.length) return MIN_HEIGHT
  const probe = document.createElement('div')
  probe.className = 'sa-detail-slot'
  probe.setAttribute('aria-hidden', 'true')
  probe.style.cssText = `position:absolute;left:0;top:0;display:block;height:auto;overflow:visible;visibility:hidden;pointer-events:none;width:${slot.clientWidth}px`
  for (const line of lines) {
    const holder = probe.appendChild(document.createElement('div'))
    holder.className = 'sa-detail-strip sa-detail-probe-line'
    const bubble = holder.appendChild(document.createElement('div'))
    bubble.className = 'sa-bubble sa-bubble-docked'
    bubble.dataset.placed = ''
    for (const piece of line) {
      const node = bubble.appendChild(document.createElement('span'))
      node.className = piece.className
      if (piece.className !== 'sa-bubble-body') { node.textContent = piece.text; continue }
      for (const half of piece.text.split(/(?<=；)/)) {
        const part = node.appendChild(document.createElement('span'))
        part.className = 'sa-bubble-half'
        part.textContent = half
      }
    }
  }
  row.appendChild(probe)
  // Layout height, not the painted rect: the card may still be scaling in.
  const tallest = Math.max(...[...probe.querySelectorAll<HTMLElement>('.sa-detail-probe-line')].map(node => node.offsetHeight))
  probe.remove()
  return Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(tallest)))
}
