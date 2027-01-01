import { getSuggestedVocabularyMeaningRecall, getVocabularyMarkStates, getVocabularySetLibrary, VOCABULARY_WORD_LIMIT, type VocabularySetDto } from '../../services/vocabulary'
import { REVIEW_TITLE, isReviewSet, localDay, pickStubbornWords } from './reviewCycle.ts'

/** 最近词组只有 20 个，复习份单独找，免得隔久了的顽固生词漏掉。 */
export async function loadReviewSets(programId: string, studentId: string) {
  return (await getVocabularySetLibrary({ programId, studentId, query: REVIEW_TITLE, pageSize: 50 })).items.filter(isReviewSet)
}

/** 读这个学生的顽固生词。没复习过就没有，不多读。 */
export async function loadStubbornWords({ programId, studentId, sets }: {
  programId: string
  studentId: string
  sets: readonly VocabularySetDto[]
}) {
  const reviews = await loadReviewSets(programId, studentId)
  if (!reviews.length) return { total: 0, readyIds: [], carriedToday: 0 }
  const [words, { wrong }] = await Promise.all([
    getSuggestedVocabularyMeaningRecall(studentId, VOCABULARY_WORD_LIMIT, localDay(new Date()), programId),
    getVocabularyMarkStates(studentId, programId),
  ])
  const { all, ready, carriedToday } = pickStubbornWords({ words, reviews, sets, wrongIds: wrong.map(({ entryId }) => entryId), today: localDay(new Date()) })
  return { total: all.length, readyIds: ready.map(({ id }) => id), carriedToday }
}
