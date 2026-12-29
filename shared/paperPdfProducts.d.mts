export type PaperPdfEdition = 'largeComplete' | 'largeNoListening' | 'economy8' | 'answerOnly'
export const PAPER_PDF_PRODUCTS: Readonly<Record<PaperPdfEdition, string>>
export const PAPER_PDF_EDITIONS: readonly PaperPdfEdition[]
export type BlockPdfEdition = 'noListening8' | 'listening8' | 'listeningComfort'
export const BLOCK_PDF_PRODUCTS: Readonly<Record<BlockPdfEdition, string>>
export const BLOCK_PDF_EDITIONS: readonly BlockPdfEdition[]
export type FrozenPaperPdfEdition = PaperPdfEdition | 'analysis' | BlockPdfEdition
export const FROZEN_PAPER_PDF_PRODUCTS: Readonly<Record<FrozenPaperPdfEdition, string>>
export function requirePaperPdfEdition(edition: unknown): PaperPdfEdition
export type PdfPageCounts = Partial<Record<FrozenPaperPdfEdition, number>>
export function orderPaperPdfEditions(input: {
  editions: readonly PaperPdfEdition[]
  blockEditions?: readonly { edition: BlockPdfEdition; pageCount: number }[]
  analysisAvailable?: boolean
}): { editions: FrozenPaperPdfEdition[]; pageCounts: PdfPageCounts }
export type PdfBehind = { state: 'making' | 'stopped'; editions: readonly FrozenPaperPdfEdition[] }
export function pdfBehindText(behind: PdfBehind | null | undefined, editions: readonly FrozenPaperPdfEdition[]): string
export function pdfEditionLabel(edition: FrozenPaperPdfEdition, pageCounts?: PdfPageCounts): string
