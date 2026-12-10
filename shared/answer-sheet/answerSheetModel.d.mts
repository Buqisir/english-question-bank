export type AnswerSheetListening = 'auto' | 'with' | 'without'
export interface AnswerSheetModel {
  paperId: string
  title: string
  layout: 'national' | 'guangdong'
  guangdong: boolean
  listening: 'paper' | 'standard' | 'none'
  listeningDefault: 'with' | 'without'
}
export function buildAnswerSheetModel(asset: unknown, options?: { region?: string, listening?: AnswerSheetListening }): AnswerSheetModel
export function isGuangdongPaper(paper?: { title?: string, source?: string }, region?: string): boolean
