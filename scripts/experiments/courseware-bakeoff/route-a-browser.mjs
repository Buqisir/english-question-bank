import { exportPptx, qrPngDataUrl } from '@openmaic/exporter/pptx';
import { normalizeSlide } from '@openmaic/dsl';
import { buildSlidesA } from './route-a-slides.mjs';
import deck from './out/deck.json';
export async function exportA() {
  const t0 = performance.now();
  const qr = await qrPngDataUrl(deck.meta.qrUrl);
  const { slides, notes } = buildSlidesA(deck, qr);
  const blob = await exportPptx(slides.map(normalizeSlide), { speakerNotes: notes });
  return { blob, ms: Math.round(performance.now() - t0), slides: slides.length };
}
window.__routeA = { exportA };
