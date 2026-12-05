import { readFileSync } from 'node:fs'
import { chromium } from '/opt/node-tools/node_modules/playwright/index.mjs'
const [file, ...groups] = process.argv.slice(2)
const payload = JSON.parse(readFileSync(file, 'utf8')); const id = payload.paperId
const browser = await chromium.launch(); const page = await browser.newPage(); await page.goto('http://127.0.0.1:5309/')
const out = await page.evaluate(async ({ id, payload, groups }) => {
  const P = await import('/src/features/paper-browse/PaperBrowsePage.tsx')
  const { projectPaperSliceAsset } = await import('/src/features/paper-browse/paperSheetComposite.ts')
  const { parseScreenConsumption } = await import('/src/features/paper-intelligence/canonicalConsumptionClient.ts')
  const { sliceOpenPayload } = await import('/@fs/home/user/english-question-bank/shared/paper-browse/paperSlice.mjs')
  const base = p => ({ sourceAsset: p.asset, canonicalConsumption: p.consumption, resolvedBase: p.assetBase, loadedFigures: p.figures, readingAnalysis: null, sevenChoicesAnalysis: null })
  const full = structuredClone(payload); full.consumption = parseScreenConsumption(full.consumption, id)
  const a = P.buildPaperSheetModels(base(full)).models
  const copy = structuredClone(payload)
  const s = sliceOpenPayload({ consumption: copy.consumption, asset: copy.asset, figures: copy.figures }, groups)
  const b = P.buildPaperSheetModels({ ...base(copy), sourceAsset: s.asset, canonicalConsumption: s.consumption, loadedFigures: s.figures }, projectPaperSliceAsset).models
  const diffs = []
  const walk = (x, y, path) => {
    if (diffs.length > 8) return
    if (JSON.stringify(x) === JSON.stringify(y)) return
    if (x && y && typeof x === 'object' && typeof y === 'object') {
      for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) walk(x[k], y[k], path + '.' + k)
    } else diffs.push([path, JSON.stringify(x)?.slice(0, 160), JSON.stringify(y)?.slice(0, 160)])
  }
  for (const g of groups) walk(a[g], b[g], g)
  return diffs
}, { id, payload, groups })
for (const d of out) console.log(d.join('\n   '))
await browser.close()
