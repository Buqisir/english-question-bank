export type FillBlankKind = 'cloze' | 'grammarFill' | 'sevenChoices'
export function grammarAnswerText(raw: unknown): string
export function fillBlankText(input: {
  kind: FillBlankKind
  paragraphs: string[]
  blanks: Array<{ questionNo: number; answer: string }>
}): { ok: true; text: string; answerWords: number[] } | { ok: false; reason: string }
export function transcriptText(material: { transcript?: string; sentences?: Array<{ speaker?: string; en?: string }> } | null | undefined): string
export function alignIndexes(oldItems: string[], newItems: string[], indexes: number[] | null | undefined): { indexes: number[]; dropped: number }
export function wordCores(text: unknown): string[]
