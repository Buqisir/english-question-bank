import { difficultyBubble, unitBubble, restoreSummary, restoreText, focusView, unitText, unitDisplayLabel } from '../../../../../../shared/sentence-analysis/derive.mjs'
import type { Difficulty, SentenceAnalysisV1, BubbleModel } from '../../../../../../shared/sentence-analysis/types.d.mts'
import { legendLabel } from './sentencePresentation.ts'
import type { interactionView } from './sentenceInteraction'

export type SentenceBubble = { key: string; model: BubbleModel; unitId: string; flagId: string | null; restored: boolean }

export function sentenceCardView(ready: SentenceAnalysisV1 | null, flags: Difficulty[], view: ReturnType<typeof interactionView>) {
  const { open, focus, restored, selectedRole, mainActive } = view
  const activeRestore = ready?.restores.find(item => item.id === restored)
  const flagIndex = open?.kind === 'flag' ? flags.findIndex((flag) => flag.id === open.id) : -1
  const bubble: SentenceBubble | null = (() => {
    if (!ready || !open) return null
    if (open.kind === 'flag') {
      const flag = flags[flagIndex]
      if (!flag) return null
      return { key: `flag:${flag.id}`, model: difficultyBubble(ready, flag), unitId: flag.unitId, flagId: flag.id, restored: false }
    }
    const model = unitBubble(ready, open.unitId)
    return model ? { key: `unit:${open.unitId}`, model, unitId: open.unitId, flagId: null, restored: false } : null
  })()
  if (bubble) bubble.restored = Boolean(bubble.model.restore && bubble.model.restore.id === restored)
  if (ready && bubble?.restored && restored) {
    const summary = restoreSummary(ready, restored)
    if (summary) bubble.model = { ...bubble.model, body: activeRestore?.kind === 'antecedent' ? '框内为局部还原，外围保留原文' : summary }
  }

  const announcement = (() => {
    if (!ready) return ''
    if (restored) {
      const restore = ready.restores.find((item) => item.id === restored)
      return restore ? `${restore.kind === 'antecedent' ? '局部代入' : '已还原'}：${restoreText(ready, restore)}` : ''
    }
    const relationOnly = bubble && !bubble.flagId && !bubble.model.body && !bubble.model.restore && !bubble.model.uncertain
    if (bubble && !relationOnly) return `${bubble.model.title}${bubble.model.uncertain ? '（不确定）' : ''}：${bubble.model.body}`
    if (selectedRole && focus.kind === 'main') return `查看${legendLabel(ready, selectedRole)}`
    if (focus.kind === 'unit') {
      const unit = ready.units.find(item => item.id === focus.unitId)
      if (!unit) return ''
      const subjects = focusView(ready, unit.id).relations.filter(relation => relation.kind === 'logical-subject' && relation.from === unit.id)
        .flatMap(relation => relation.to.map(id => ready.units.find(item => item.id === id)))
        .filter((item): item is NonNullable<typeof item> => Boolean(item))
      const relation = !subjects.length && relationOnly && bubble.unitId === unit.id ? bubble.model.relation : ''
      return [unitDisplayLabel(ready, unit), ...subjects.map(subject => `逻辑主语是 ${unitText(ready, subject)}`), ...(relation ? [relation] : [])].join('，')
    }
    return mainActive ? '主句' : '句子结构'
  })()
  return { flagIndex, bubble, announcement, activeRestore }
}
