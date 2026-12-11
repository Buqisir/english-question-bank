import { createRequire } from 'node:module'; const { chromium, webkit, devices } = createRequire(import.meta.url)('/opt/node-tools/node_modules/playwright');
import http from 'node:http';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { extname, join } from 'node:path';
const root = new URL('./dist/', import.meta.url).pathname;
const srv = http.createServer((q, r) => { try { const p = join(root, q.url === '/' ? 'index.html' : q.url.split('?')[0]); r.writeHead(200, { 'content-type': { '.html': 'text/html', '.js': 'text/javascript' }[extname(p)] || 'application/octet-stream' }); r.end(readFileSync(p)); } catch { r.writeHead(404); r.end(); } }).listen(8765);
mkdirSync('out/browser', { recursive: true });
const configs = [
  ['chromium-desktop', chromium, { viewport: { width: 1440, height: 900 } }],
  ['chromium-pixel7', chromium, devices['Pixel 7']],
  ['webkit-iphone14', webkit, devices['iPhone 14']],
  ['webkit-desktop', webkit, { viewport: { width: 1440, height: 900 } }],
  ['chromium-pixel7-cpu6x', chromium, devices['Pixel 7'], 6],
];
const only = process.env.ONLY;
const results = [];
for (const [name, type, ctxOpts, throttle] of configs) {
  if (only && !only.split(',').includes(name)) continue;
  const browser = await type.launch();
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  if (throttle) { const cdp = await ctx.newCDPSession(page); await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle }); }
  await page.goto('http://localhost:8765/');
  await page.waitForFunction(() => window.__ready);
  for (const route of ['A', 'A+', 'B']) {
    const runs = []; let b64 = null; let err = null; let slides = 0;
    for (let i = 0; i < 4; i++) {
      try {
        const r = await page.evaluate(async (route) => {
          const res = route === 'A' ? await window.__routeA.exportA() : route === 'A+' ? await window.__routeAplus.exportA() : await window.__routeB.exportB(document.getElementById('stage'));
          const buf = new Uint8Array(await res.blob.arrayBuffer());
          let s = ''; for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
          return { ms: res.ms, slides: res.slides, bytes: buf.length, b64: btoa(s) };
        }, route);
        runs.push(r.ms); b64 = r.b64; slides = r.slides;
      } catch (e) { err = e.message.slice(0, 300); break; }
    }
    if (b64) writeFileSync(`out/browser/${name}-route-${route}.pptx`, Buffer.from(b64, 'base64'));
    results.push({ browser: name, route, slides, ok: !!b64, msRuns: runs, bytes: b64 ? Buffer.from(b64, 'base64').length : null, err, pageErrors: errs.slice(0, 3) });
    console.log(JSON.stringify(results.at(-1)));
  }
  await browser.close();
}
writeFileSync(`out/browser/results${only ? '-' + only : ''}.json`, JSON.stringify(results, null, 1));
srv.close();
