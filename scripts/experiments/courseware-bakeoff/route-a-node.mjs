import { exportPptx, qrPngDataUrl } from '@openmaic/exporter/pptx';
import { normalizeSlide } from '@openmaic/dsl';
import { readFileSync, writeFileSync } from 'node:fs';
import { buildSlidesA } from './route-a-slides.mjs';
const deck = JSON.parse(readFileSync('out/deck.json', 'utf8'));
const runs = [];
let buf;
for (let i = 0; i < 6; i++) {
  const t0 = performance.now();
  const qr = await qrPngDataUrl(deck.meta.qrUrl);
  const { slides, notes } = buildSlidesA(deck, qr);
  const blob = await exportPptx(slides.map(normalizeSlide), { speakerNotes: notes, onWarning: (m) => i === 0 && console.log('WARN', m) });
  buf = Buffer.from(await blob.arrayBuffer());
  runs.push(Math.round(performance.now() - t0));
  if (i === 0) console.log('slides', slides.length);
}
writeFileSync('out/route-a-openmaic.pptx', buf);
console.log(JSON.stringify({ route: 'A-node', bytes: buf.length, msRuns: runs }));
