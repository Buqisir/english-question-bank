export type DraftPaperProduct = 'student' | 'answerOnly'
export const DRAFT_PAPER_PRODUCTS: Readonly<Record<DraftPaperProduct, string>>
export const DRAFT_PAPER_PRODUCT_IDS: readonly DraftPaperProduct[]
export function requireDraftPaperProduct(product: unknown): DraftPaperProduct
