import type { CanonicalReadingSurfaceFigureBlock } from '../paper-normalization/canonicalPaperGroupSurfaceAdapter.mjs'

export function resolveFigureTextRegion(
  reference: { figureId?: string; mediaId?: string; regionId: string; quote?: string },
  figures: ReadonlyArray<CanonicalReadingSurfaceFigureBlock>,
): { readonly id: string; readonly text: string }
