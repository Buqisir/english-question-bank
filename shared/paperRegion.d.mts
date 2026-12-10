export const PAPER_REGION_MAX_LENGTH: number
export function displayPaperRegion(value: unknown): string
export const IMPORT_NOTE_MAX_LENGTH: number
export function isImportNote(value: unknown): boolean
export function paperSourceLabel(paper?: { year?: unknown, region?: unknown, paperName?: unknown }): string
export function paperShortLabel(paper?: { year?: unknown, region?: unknown, paperName?: unknown, realExam?: boolean }): string
