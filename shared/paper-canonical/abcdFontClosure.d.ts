// Server and test only (see abcdFontClosure.mjs).
import type { SelectedAbcdLayoutPlan } from './abcdLayout'

export type AbcdRendererFontClosure = {
  readonly primary: {
    readonly fontFaceId: string
    readonly fontFileSha256: string
    readonly fontVersion: string
  }
  readonly fallbacks: readonly {
    readonly fontFaceId: string
    readonly characters: string
    readonly fontFileSha256: string
    readonly fontVersion: string
  }[]
  readonly fontMetricsDigest: string
  readonly shapingImplementationDigest: string
}

export type VerifiedAbcdRendererFontClosure = AbcdRendererFontClosure
export type AbcdRendererFontMaterial = {
  readonly primary: {
    readonly fontFaceId: string
    readonly fontVersion: string
    readonly fontBytes: Uint8Array
  }
  readonly fallbacks: readonly {
    readonly fontFaceId: string
    readonly characters: string
    readonly fontVersion: string
    readonly fontBytes: Uint8Array
  }[]
  readonly fontMetricsDigest: string
  readonly shapingImplementationDigest: string
}

export const expectedAbcdRendererFontClosure: AbcdRendererFontClosure
export function resolveAbcdRendererFontClosure(
  candidate: AbcdRendererFontMaterial,
):
  | { readonly status: 'ready'; readonly closure: VerifiedAbcdRendererFontClosure }
  | {
      readonly status: 'needs_review'
      readonly reason: 'pinned_renderer_font_closure_unavailable'
    }
export function translateAbcdPlanToPaperSurface(
  plan: SelectedAbcdLayoutPlan,
  fontClosure: VerifiedAbcdRendererFontClosure,
): object
export function translateAbcdPlanToPrintPdf(
  plan: SelectedAbcdLayoutPlan,
  fontClosure: VerifiedAbcdRendererFontClosure,
): object
