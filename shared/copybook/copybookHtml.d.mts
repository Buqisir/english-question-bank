import type { CopybookLayoutResult } from './copybookLayout.mjs'
import type { CopybookFont, CopybookRecipe } from './copybookRecipe.mjs'

export const COPYBOOK_FONT_URLS: Readonly<Record<CopybookFont, string>>
export const COPYBOOK_COLORS: Readonly<Record<'ink' | 'grey' | 'red' | 'greyFaint' | 'redFaint' | 'blank' | 'guide' | 'guideWeak' | 'muted', string>>
export const COPYBOOK_CSS: string
export function copybookFontFaceCss(fontUrls?: Partial<Record<CopybookFont, string>>): string
export function copybookSourceLine(recipe: CopybookRecipe): string
export function renderCopybookPagesHtml(layout: CopybookLayoutResult, options?: { student?: { displayName?: string } | null }): string
export function renderCopybookBookletHtml(layout: CopybookLayoutResult, options?: { student?: { displayName?: string } | null }): string
export function renderCopybookDocumentHtml(recipe: unknown, options?: {
  students?: Array<{ id?: string; displayName?: string }> | null
  fontUrls?: Partial<Record<CopybookFont, string>>
  paperFontCss?: string
}): string
