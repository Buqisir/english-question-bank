export function draftQuestionNumberById(questionIds: ReadonlyArray<string>, firstNumber: number): Map<string, number>
export function renumberDraftCanonicalGroup<T extends { groupType?: string; questions: ReadonlyArray<{ questionId: string; questionNo: number }> }>(
  group: T, numberById: ReadonlyMap<string, number>): T & { sourceLeadQuestionNo?: number }
export function renumberDraftOccurrence<T extends { familyContractId?: string; numbering: ReadonlyArray<{ questionId: string; number: number }> }>(
  occurrence: T, numberById: ReadonlyMap<string, number>): T & { sourceLeadQuestionNo?: number }
export function renumberDraftSelection<T extends { projectedOccurrences?: ReadonlyArray<unknown>; projectedOccurrenceDigests?: ReadonlyArray<{ groupId: string; digest: string }> }>(
  selection: T, numberById: ReadonlyMap<string, number>): T
