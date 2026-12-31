export type CopybookFontKey = 'gel' | 'pen'
export interface CopybookFont {
  readonly key: CopybookFontKey
  readonly family: string
  readonly file: string
  readonly label: string
}
export const COPYBOOK_FONTS: Readonly<Record<CopybookFontKey, CopybookFont>>
export const DEFAULT_COPYBOOK_FONT: CopybookFontKey
export const COPYBOOK_FONT_URL_PREFIX: string
export const COPYBOOK_FALLBACK_STACK: string
export function normalizeCopybookText(text: unknown): string
export function copybookFontStack(key?: CopybookFontKey): string
