// For every Group of every payload: models built from the full open (paper-page
// path) must equal models built from a slice (sheet path). Also an all-groups
// slice and adjacent pairs. Runs the real app modules in the browser (Vite dev).
// Usage: node sliceequiv.mjs <dir-of-payload-json> [local]
import { readdirSync, readFileSync } from 'node:fs'
import { chromium } from '/opt/node-tools/node_modules/playwright/index.mjs'
const [dir, mode] = process.argv.slice(2)
const WEB = 'http://127.0.0.1:5309'
const payloads = []
if (mode === 'local') {
  const API = 'http://127.0.0.1:9922'
  const r = await fetch(API + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'member1', password: 'bub325-member-pw-1' }) })
  const headers = { cookie: r.headers.getSetCookie().map(c => c.split(';')[0]).join('; '), 'accept-encoding': 'identity' }
  for (const line of readFileSync(dir, 'utf8').trim().split('\n')) {
    const id = line.split(' ')[0]
    const res = await fetch(`${API}/api/paper-browse/open?paperId=${id}`, { headers })
    if (!res.ok || !(res.headers.get('content-type') || '').includes('json')) { console.log('skip', id, res.status); continue }
    payloads.push([id, await res.json()])
  }
} else for (const f of readdirSync(dir)) payloads.push([f.replace(/\.json$/, ''), JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'))])

const browser = await chromium.launch()
const page = await browser.newPage()
await page.goto(WEB + '/')
let total = 0, bad = 0
for (const [id, payload] of payloads) {
  const out = await page.evaluate(async ({ id, payload }) => {
    const page = await import('/src/features/paper-browse/PaperBrowsePage.tsx')
    const { projectPaperSliceAsset } = await import('/src/features/paper-browse/paperSheetComposite.ts')
    const { parseScreenConsumption } = await import('/src/features/paper-intelligence/canonicalConsumptionClient.ts')
    const { sliceOpenPayload, assertScreenSlice } = await import('/@fs/home/user/english-question-bank/shared/paper-browse/paperSlice.mjs')
    const base = p => ({ sourceAsset: p.asset, canonicalConsumption: p.consumption, resolvedBase: p.assetBase, loadedFigures: p.figures,
      readingAnalysis: p.legacyAnalysis['reading-choice-analysis-v1.json'] ?? null,
      sevenChoicesAnalysis: p.legacyAnalysis['seven-choices-analysis-v1.json'] ?? null })
    const full = structuredClone(payload)
    full.consumption = parseScreenConsumption(full.consumption, id)
    const fullModels = page.buildPaperSheetModels(base(full)).models
    const all = payload.consumption.selections.flatMap(s => s.groupIds)
    const sets = [...all.map(g => [g]), all, ...all.slice(1).map((g, i) => [all[i], g])]
    const results = []
    for (const groups of sets) {
      try {
        const copy = structuredClone(payload)
        const s = sliceOpenPayload({ consumption: copy.consumption, asset: copy.asset, figures: copy.figures }, groups)
        assertScreenSlice(s.consumption, id, groups)
        const models = page.buildPaperSheetModels({ ...base(copy), sourceAsset: s.asset, canonicalConsumption: s.consumption, loadedFigures: s.figures },
          projectPaperSliceAsset).models
        // Known: report.generatedAt is a build timestamp. A continuation Group
        // sliced without its paper's application Group carries the writing part
        // heading (first writing Group of the plan); nothing else may differ.
        const norm = m => JSON.stringify(m, (k, v) => k === 'generatedAt' ? undefined : v)
        const headed = (a, b) => {
          const x = a?.model?.pageModel?.blocks, y = b?.model?.pageModel?.blocks
          if (!Array.isArray(x) || !Array.isArray(y) || y.length !== x.length + 1 || y[0]?.kind !== 'partHeading') return false
          const strip = m => ({ ...m, model: { ...m.model, pageModel: { ...m.model.pageModel, blocks: null } } })
          return norm(y.slice(1)) === norm(x) && norm(strip(a)) === norm(strip(b))
        }
        const expected = []
        const diff = groups.filter(g => {
          if (norm(models[g]) === norm(fullModels[g])) return false
          if (headed(fullModels[g], models[g]) && !groups.some(o => o.endsWith('writing-application'))) { expected.push(g); return false }
          return true
        })
        const extra = Object.keys(models).filter(g => !groups.includes(g))
        const media = (s.consumption.mediaArtifacts || []).length
        results.push({ groups: groups.length === all.length ? ['ALL'] : groups, diff, extra, media, expected,
          kinds: groups.map(g => models[g]?.kind) })
      } catch (error) { results.push({ groups, error: String(error?.message || error) }) }
    }
    return { mv: payload.consumption.authorityRef?.manifestVersion, kinds: Object.fromEntries(Object.entries(fullModels).map(([g, m]) => [g, m.kind])), results }
  }, { id, payload })
  const fails = out.results.filter(r => r.error || r.diff.length || r.extra.length)
  total += out.results.length; bad += fails.length
  const mediaNote = out.results.filter(r => r.media).map(r => `${r.groups.join('+')}:${r.media}`).join(' ')
  const expectedNote = out.results.filter(r => r.expected?.length).length
  console.log(id, 'mv', out.mv, 'cases', out.results.length, 'fail', fails.length, 'writing-heading', expectedNote, mediaNote ? 'media ' + mediaNote : '',
    Object.values(out.kinds).filter(k => k === 'error').length ? 'FULL-ERROR-MODELS ' + JSON.stringify(out.kinds) : '')
  for (const f of fails.slice(0, 4)) console.log('   ', JSON.stringify(f).slice(0, 400))
}
console.log('TOTAL', total, 'FAIL', bad)
await browser.close()
