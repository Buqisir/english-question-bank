export const WISH_SENTENCE_MAX: number
export type PickableSentence = { key: string; sentence: string; groupId: string; streamId: string; start: number; end: number }
export function pickableSentences(source: { streams: ReadonlyArray<{ streamId: string; text: string; role: string; groupId: string | null
  leaves: ReadonlyArray<{ kind: string; id: string; start: number; end: number; blanks?: ReadonlyArray<{ start: number; end: number }> }> }> },
onlyGroupId?: string | null): PickableSentence[]
