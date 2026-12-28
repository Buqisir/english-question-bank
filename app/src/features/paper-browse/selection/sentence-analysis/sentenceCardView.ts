import { difficultyBubble, unitBubble, restoreSummary, restoreText, focusView, unitText, unitDisplayLabel } from '../../../../../../shared/sentence-analysis/derive.mjs'
import type { Difficulty, SentenceAnalysisV1, BubbleModel } from '../../../../../../shared/sentence-analysis/types.d.mts'
import { shortenNote, shortenSteps, shortenText } from '../../../../../../shared/sentence-analysis/shorten.mjs'
import { legendLabel } from './sentencePresentation.ts'
import type { interactionView } from './sentenceInteraction'

/** 打开卡片时讲解位置上的名字。 */
export const CRUX_TITLE = '难点'

export type SentenceBubble = { key: string; model: BubbleModel; unitId: string; flagId: string | null; restored: boolean; resting?: boolean }

/** whole 是整句的分析；ready 是眼前这句的（收短后只剩看得见的成分）。 */
export function sentenceCardView(whole: SentenceAnalysisV1 | null, ready: SentenceAnalysisV1 | null, flags: Difficulty[], view: ReturnType<typeof interactionView>) {
  const { open, focus, restored, selectedRole, mainActive, shortened, scopeId } = view
  const activeRestore = ready?.restores.find(item => item.id === restored)
  const flagIndex = open?.kind === 'flag' ? flags.findIndex((flag) => flag.id === open.id) : -1
  const bubble: SentenceBubble | null = (() => {
    if (!ready) return null
    if (whole && shortened && !open && !mainActive && !selectedRole && !scopeId) {
      return { key: `shorten:${shortened}`, unitId: '', flagId: null, restored: false, resting: true,
        model: { title: '', body: shortenNote(whole, shortened), relation: '', relationTargetId: null, uncertain: false,
          // 收到主干时卡头那枚键就是「放回」，这里不再重复。
          restore: shortened < shortenSteps(whole).length ? { id: '', label: '放回', kindLabel: '' } : null } }
    }
    // 什么都没点时，讲解的位置先说这句的难点；点了别的就让位，再点空白又回来。
    if (ready.crux && !open && !mainActive && !selectedRole && !scopeId && !shortened && !restored && focus.kind === 'main') {
      return { key: 'crux', unitId: '', flagId: null, restored: false, resting: true,
        model: { title: CRUX_TITLE, body: ready.crux.textZh, relation: '', relationTargetId: null, uncertain: false, restore: null } }
    }
    if (!open) return null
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
    if (summary) bubble.model = { ...bubble.model, body: activeRestore?.kind === 'antecedent' ? '框里是代入以后的从句，框外还是原文' : summary }
  }

  const announcement = (() => {
    if (!ready) return ''
    if (restored) {
      const restore = ready.restores.find((item) => item.id === restored)
      return restore ? `${restore.kind === 'antecedent' ? '局部代入' : '已还原'}：${restoreText(ready, restore)}` : ''
    }
    const relationOnly = bubble && !bubble.flagId && !bubble.model.body && !bubble.model.restore && !bubble.model.uncertain
    if (whole && bubble?.resting && shortened) return `${shortened >= shortenSteps(whole).length ? '主干' : '收短后'}：${shortenText(whole, shortened)}`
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
