/** Whether an objective analysis file says anything about this group: a file covers a paper group by group. */
export function analysisCoversGroup(analysis, groupId, questionIds = []) {
  if (analysis?.groups?.[groupId]) return true
  return questionIds.some(questionId => analysis?.blanks?.[questionId] || analysis?.questions?.[questionId])
}
