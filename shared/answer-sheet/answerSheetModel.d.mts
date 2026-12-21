export interface AnswerSheetGiven { top: { role: string, text: string }[], bottom: { role: string, text: string }[], drawing?: string | null }
export type AnswerSheetListening = 'auto' | 'with' | 'without'
export interface AnswerSheetModel {
  paperId: string
  title: string
  layout: 'national' | 'guangdong'
  guangdong: boolean
  listening: 'paper' | 'standard' | 'none'
  listeningDefault: 'with' | 'without'
  color: 'ink' | 'red'
}
export function buildAnswerSheetModel(asset: unknown, options?: { region?: string, listening?: AnswerSheetListening, color?: 'ink' | 'red', applicationGiven?: Record<string, AnswerSheetGiven> }): AnswerSheetModel
export function isGuangdongPaper(paper?: { title?: string, source?: string }, region?: string): boolean
