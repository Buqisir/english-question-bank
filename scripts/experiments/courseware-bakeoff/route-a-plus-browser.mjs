import { exportPptx, qrPngDataUrl } from '@openmaic/exporter/pptx';
import { normalizeSlide } from '@openmaic/dsl';
import { buildSlidesA } from './route-a-slides.mjs';
import { patchPptx } from './patch-pptx.mjs';
import deck from './out/deck.json';
export async function exportA() {
  const t0 = performance.now();
  const qr = await qrPngDataUrl(deck.meta.qrUrl);
  const { slides, notes, reveals } = buildSlidesA(deck, qr, { stack: true, uSpan: true });
  const raw = await exportPptx(slides.map(normalizeSlide), { speakerNotes: notes });
  const blob = await patchPptx(raw, reveals);
  return { blob, ms: Math.round(performance.now() - t0), slides: slides.length };
}
window.__routeAplus = { exportA };
