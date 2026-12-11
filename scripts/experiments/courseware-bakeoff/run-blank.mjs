import { createRequire } from 'node:module'; const { chromium } = createRequire(import.meta.url)('/opt/node-tools/node_modules/playwright');
import { readFileSync, writeFileSync } from 'node:fs';
const b = await chromium.launch(); const p = await b.newPage();
await p.setContent(`<html><head><meta charset=utf-8><style>.slide{width:1280px;height:720px;padding:40px;box-sizing:border-box;background:#fff}</style></head><body><div id=r></div></body></html>`);
await p.addScriptTag({ content: readFileSync('dist/blank-test.js','utf8'), type: 'module' });
await p.waitForFunction(() => window.__blank);
const b64 = await p.evaluate(() => window.__blank(document.getElementById('r')));
writeFileSync('out/blank-test.pptx', Buffer.from(b64, 'base64')); await b.close();
