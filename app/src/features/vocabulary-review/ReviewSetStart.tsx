import { useEffect, useState } from 'react'
import { getSuggestedVocabularyMeaningRecall, getVocabularyMarkStates, VOCABULARY_WORD_LIMIT, type VocabularyMeaningSuggestionDto, type VocabularySetDto } from '../../services/vocabulary'
import { Button } from '../../shared-ui/Button.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { describeError } from '../shared/errorCopy.ts'
import { WordCountField } from '../vocabulary-dictation-workbench/WordCountField.tsx'
import { localDay, pickReviewWords } from './reviewCycle.ts'
import type { PlanChoice } from './weekPlan.ts'

/** 到了复习那份：先把上一组查完，再挑好这一轮的错词，老师看一眼就能生成；也可以先不复习（BUB-797）。 */
export function ReviewSetStart({ programId, studentId, sets, first, lessons, choice, busy, onCheck, onCreate, onSkip }: {
  programId: string
  studentId: string
  /** 这一轮发过的词组。 */
  sets: readonly VocabularySetDto[]
  /** 以前没有复习过。 */
  first: boolean
  lessons: number
  choice: PlanChoice
  busy: boolean
  onCheck: () => void
  onCreate: (entryIds: string[]) => void
  onSkip?: () => void
}) {
  const [source, setSource] = useState<{ words: VocabularyMeaningSuggestionDto[]; wrongIds: string[] } | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [checkSkipped, setCheckSkipped] = useState(false)
  const [chosenCount, setChosenCount] = useState<number | null>(null)
  useEffect(() => {
    let cancelled = false
    Promise.all([
      getSuggestedVocabularyMeaningRecall(studentId, VOCABULARY_WORD_LIMIT, localDay(new Date()), programId),
      getVocabularyMarkStates(studentId, programId),
    ]).then(([words, { wrong }]) => {
      if (!cancelled) setSource({ words, wrongIds: wrong.map(({ entryId }) => entryId) })
    }).catch((nextError: unknown) => { if (!cancelled) setError(describeError('挑要复习的词', nextError)) })
    return () => { cancelled = true }
  }, [programId, studentId, attempt])

  const pick = source && pickReviewWords({ ...source, sets, first, choice })
  const count = pick ? Math.min(pick.ordered.length, chosenCount ?? pick.suggested) : 0
  const chosen = pick?.ordered.slice(0, count) ?? []
  const missed = Math.min(count, pick?.missed ?? 0)
  const unchecked = Math.min(count - missed, pick?.unchecked ?? 0)
  const fading = count - missed - unchecked
  const parts = [missed > 0 && `错过的 ${missed} 个`, unchecked > 0 && `还没查过的 ${unchecked} 个`, fading > 0 && `快忘的 ${fading} 个`].filter(Boolean).join('，')
  if (pick && pick.unchecked > 0 && !checkSkipped) return (
    <>
      <p className="vocabulary-plan-sum">已背 {lessons} 份，还有 {pick.unchecked} 个没查。查完再挑错词</p>
      <div className="vocabulary-inline-actions vocabulary-home-actions">
        <Button tone="primary" size="lg" disabled={busy} onClick={onCheck}>去看词说义</Button>
        <Button tone="quiet" size="lg" disabled={busy} onClick={() => setCheckSkipped(true)}>不查了，直接挑</Button>
        {onSkip && <Button tone="quiet" size="lg" disabled={busy} onClick={onSkip}>先不复习，过新词</Button>}
      </div>
    </>
  )
  return (
    <>
      <p className="vocabulary-plan-sum" aria-live="polite">
        {!pick ? !error && '正在挑要复习的词'
          : pick.ordered.length ? `已背 ${lessons} 份。${parts}` : `已背 ${lessons} 份，没有要复习的词`}
      </p>
      {error && <Notice kind="error" action={{ label: '重试', onClick: () => { setError(''); setAttempt(attempt + 1) } }}>{error}</Notice>}
      {chosen.length > 0 && <>
        <p className="vocabulary-review-words" lang="en">{chosen.map(({ headword }) => headword).join(', ')}</p>
        <WordCountField className="vocabulary-week-count" label="复习几个" size="lg" value={count} max={pick!.ordered.length} disabled={busy} onValueChange={setChosenCount} />
      </>}
      <div className="vocabulary-inline-actions vocabulary-home-actions">
        <Button tone="primary" size="lg" disabled={busy || !chosen.length} onClick={() => onCreate(chosen.map(({ id }) => id))}>生成复习词组</Button>
        {onSkip && <Button tone="quiet" size="lg" disabled={busy} onClick={onSkip}>先不复习，过新词</Button>}
      </div>
    </>
  )
}
