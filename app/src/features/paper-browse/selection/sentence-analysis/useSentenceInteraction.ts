import { useReducer } from 'react'
import type { SentenceAnalysisV1 } from '../../../../../../shared/sentence-analysis/types.d.mts'
import { canEscape, initialInteraction, interactionView, reduceInteraction } from './sentenceInteraction'
import type { SentenceAction } from './sentenceInteraction'

export function useSentenceInteraction(analysis: SentenceAnalysisV1 | null) {
  const [state, send] = useReducer((current, action: SentenceAction) => reduceInteraction(current, action, analysis), undefined, initialInteraction)
  const toggleRestore = (id: string | undefined) => {
    if (id) send({ type: 'restore', to: state.restored === id ? null : id })
  }
  const escape = () => {
    if (!canEscape(state)) return false
    send({ type: 'escape' })
    return true
  }
  return { state, ...interactionView(state), send, toggleRestore, escape }
}
