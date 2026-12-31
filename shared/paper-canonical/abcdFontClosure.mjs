// Server and test only: the pinned renderer font closure carries the full
// glyph table and the 30 KB fallback character list. Browser bundles use the
// compact advance table in abcdLayout.mjs and must not import this module.
import metrics from '../papersurface/termes-source-han-metrics-v1.json' with { type: 'json' }

import {
  abcdLayoutRules as RULES,
  translateAbcdPlanToPointPlacement,
} from './abcdLayout.mjs'
import { digestJson, sha256 } from './stable.mjs'

if (digestJson(metrics) !== RULES.fontMetricsDigest) {
  const error = new Error('The compact A-D advance table differs from the bundled font metrics')
  error.code = 'ABCD_FONT_METRICS_DIGEST_MISMATCH'
  throw error
}

const VERIFIED_FONT_CLOSURES = new WeakSet()

function deeplyFreeze(value) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
  Object.freeze(value)
  for (const nested of Object.values(value)) deeplyFreeze(nested)
  return value
}

export const expectedAbcdRendererFontClosure = deeplyFreeze({
  primary: {
    fontFaceId: metrics.fontFaceId,
    fontFileSha256: metrics.fontFileSha256,
    fontVersion: metrics.fontVersion,
  },
  fallbacks: metrics.fallbacks.map((fallback) => ({ ...fallback })),
  fontMetricsDigest: RULES.fontMetricsDigest,
  shapingImplementationDigest: RULES.shapingImplementationDigest,
})

const EXPECTED_FONT_CLOSURE_DIGEST = digestJson(expectedAbcdRendererFontClosure)

export function resolveAbcdRendererFontClosure(candidate) {
  const primaryBytes = candidate?.primary?.fontBytes
  const fallbackCandidates = candidate?.fallbacks
  if (
    !(primaryBytes instanceof Uint8Array)
    || !Array.isArray(fallbackCandidates)
    || fallbackCandidates.some(({ fontBytes }) => !(fontBytes instanceof Uint8Array))
  ) {
    return {
      status: 'needs_review',
      reason: 'pinned_renderer_font_closure_unavailable',
    }
  }
  const measuredClosure = {
    primary: {
      fontFaceId: candidate.primary.fontFaceId,
      fontFileSha256: sha256(primaryBytes),
      fontVersion: candidate.primary.fontVersion,
    },
    fallbacks: fallbackCandidates.map((fallback) => ({
      fontFaceId: fallback.fontFaceId,
      characters: fallback.characters,
      fontFileSha256: sha256(fallback.fontBytes),
      fontVersion: fallback.fontVersion,
    })),
    fontMetricsDigest: candidate.fontMetricsDigest,
    shapingImplementationDigest: candidate.shapingImplementationDigest,
  }
  if (digestJson(measuredClosure) !== EXPECTED_FONT_CLOSURE_DIGEST) {
    return {
      status: 'needs_review',
      reason: 'pinned_renderer_font_closure_unavailable',
    }
  }
  const closure = deeplyFreeze(measuredClosure)
  VERIFIED_FONT_CLOSURES.add(closure)
  return { status: 'ready', closure }
}

function translateAbcdPlanToPointSurface(plan, fontClosure, renderer) {
  // The plan is checked first (translateAbcdPlanToPointPlacement asserts its
  // authority), then the closure, as before the split.
  const placement = translateAbcdPlanToPointPlacement(plan)
  if (!VERIFIED_FONT_CLOSURES.has(fontClosure)) {
    const error = new Error('The pinned renderer font closure is unavailable')
    error.code = 'ABCD_RENDERER_FONT_CLOSURE_UNAVAILABLE'
    throw error
  }
  return {
    renderer,
    ...placement,
    fontSizeHalfPoint: RULES.fontSizeHalfPoint,
    denseWhiteSpace: plan.mode === 'one_column' ? 'normal' : 'nowrap',
    clipping: 'forbidden',
    shrinkToFit: false,
  }
}

export function translateAbcdPlanToPaperSurface(plan, fontClosure) {
  return translateAbcdPlanToPointSurface(plan, fontClosure, 'paper_surface')
}

export function translateAbcdPlanToPrintPdf(plan, fontClosure) {
  return translateAbcdPlanToPointSurface(plan, fontClosure, 'print_pdf')
}
