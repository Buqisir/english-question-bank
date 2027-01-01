import { useEffect, useState } from 'react'
import { Button } from '../../shared-ui/Button.tsx'
import { Checkbox } from '../../shared-ui/Checkbox.tsx'
import { VOCABULARY_WORD_LIMIT, getSuggestedVocabularyMeaningRecall, getVocabularyMarkStates, listVocabularySets, type VocabularyMeaningRecallRecordDto, type VocabularyMeaningSuggestionDto, type VocabularySetDto, type VocabularySetLibraryItemDto } from '../../services/vocabulary'
import { isReviewSet, localDay, stubbornInSet } from '../vocabulary-review/reviewCycle.ts'
import { loadReviewSets } from '../vocabulary-review/stubbornWords.ts'
import { isOncePlan, pickTodayCheck, readPlanChoice } from '../vocabulary-review/weekPlan.ts'

const today = () => localDay(new Date())

/** 学生来了直接查：按背到哪天自动挑好，不用勾词组（BUB-793）。 */
export function TodayCheck({ programId, studentId, records, busy, onStart }: {
  programId: string
  studentId: string
  /** 查完一轮记录会变，跟着重算。 */
  records: readonly VocabularyMeaningRecallRecordDto[]
  busy: boolean
  onStart: (entries: VocabularyMeaningSuggestionDto[]) => void
}) {
  const [source, setSource] = useState<{ words: VocabularyMeaningSuggestionDto[]; sets: VocabularySetDto[]; reviews: readonly VocabularySetLibraryItemDto[]; wrongIds: string[] } | null>(null)
  const [failed, setFailed] = useState(false)
  const [wholeChecked, setWholeSet] = useState(false)
  useEffect(() => {
    let cancelled = false
    Promise.all([
      getSuggestedVocabularyMeaningRecall(studentId, VOCABULARY_WORD_LIMIT, today(), programId),
      listVocabularySets(programId, studentId),
      getVocabularyMarkStates(studentId, programId),
      readPlanChoice(studentId).reviewEvery ? loadReviewSets(programId, studentId) : [],
    ]).then(([words, sets, { wrong }, reviews]) => {
      if (cancelled) return
      setSource({ words, sets, reviews, wrongIds: wrong.map(({ entryId }) => entryId) })
      setFailed(false)
    }).catch(() => { if (!cancelled) setFailed(true) })
    return () => { cancelled = true }
  }, [programId, studentId, records])

  const choice = readPlanChoice(studentId)
  const once = isOncePlan(choice)
  const wholeSet = once || wholeChecked
  const latestSet = source?.sets.filter((set) => localDay(set.createdAt) < today()).reduce<VocabularySetDto | null>((latest, set) => !latest || set.createdAt > latest.createdAt ? set : latest, null)
  const reviewSet = Boolean(latestSet && isReviewSet(latestSet))
  // 同一天收的几组是一份，都算。
  const stubbornIds = choice.reviewEvery && source && latestSet
    ? new Set(source.sets.filter((set) => localDay(set.createdAt) === localDay(latestSet.createdAt)).flatMap((set) => [...stubbornInSet(set, source.reviews)])) : undefined
  const pick = source && pickTodayCheck({ ...source, choice, today: today(), wholeSet, stubbornIds })
  const entries = pick ? [...pick.missed, ...pick.learned, ...pick.wrong, ...pick.fading] : []
  const parts = pick ? [
    pick.missed.length > 0 && `缺课没查的 ${pick.missed.length} 个`,
    pick.learned.length > 0 && `${!wholeSet && pick.dayName ? `背到${pick.dayName}的` : reviewSet ? '复习份的' : '这组的'} ${pick.learned.length} 个`,
    pick.wrong.length > 0 && `上次错的 ${pick.wrong.length} 个`,
    pick.fading.length > 0 && `快忘的 ${pick.fading.length} 个`,
  ].filter(Boolean).join('，') : ''
  return (
    <section className="meaning-recall-today" aria-label="今天该查的词">
      <div>
        <strong>{failed ? '没读到今天该查的词' : !pick ? '正在挑今天该查的词' : entries.length ? `今天查 ${entries.length} 个` : '今天没有要查的词'}</strong>
        {parts && <span>{parts}</span>}
      </div>
      {pick && !once && (wholeSet || pick.learned.length < pick.wholeCount) && (
        <Checkbox checked={wholeSet} disabled={busy} onChange={(event) => setWholeSet(event.target.checked)}>{`整组都查（${pick.wholeCount} 个）`}</Checkbox>
      )}
      <Button tone="primary" size="lg" disabled={busy || !entries.length} onClick={() => onStart(entries)}>开始看词说义</Button>
    </section>
  )
}
