#!/usr/bin/env node
// 颜色词例外（Owner 2026-12-18 02:45 PT）：按 data/vocabulary/word-books/image-prompts/color-word-fills-v1.json
// 给颜色义项的 v3 线稿的主物体填一种颜色。原线稿从 git 取（--from 指定提交，默认 HEAD），输出覆盖 eqb-original-svg-v2 里的同名文件。
// 只在出图时手动跑，不进 CI；要 playwright（渲染 PNG）和 python 包 potracer、Pillow、numpy。
//   node scripts/word-books/color-words/run.mjs [--from <commit>]   已上过色的自动跳过
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const DIR = 'app/public/vocabulary-assets/gaokao-frequency-v1/visuals/eqb-original-svg-v2'
const from = process.argv.includes('--from') ? process.argv[process.argv.indexOf('--from') + 1] : 'HEAD'
const plan = JSON.parse(readFileSync(join(root, 'data/vocabulary/word-books/image-prompts/color-word-fills-v1.json'), 'utf8'))
const work = mkdtempSync(join(tmpdir(), 'color-words-'))
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1024, height: 768 } })
for (const item of plan.items) {
  const original = execFileSync('git', ['show', `${from}:${DIR}/${item.file}`], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 })
  // 已上过色的跳过（分批登记时只给新加的上色）；要重做旧的，用 --from 指到上色前的提交。
  if (original.includes('data-color-word')) { console.log(item.file, '已上过色，跳过'); continue }
  const svg = join(work, item.file)
  writeFileSync(svg, original)
  await page.setContent(`<body style="margin:0;background:#fff">${original.replace('<svg ', '<svg width="1024" height="768" ')}</body>`)
  await page.screenshot({ path: `${svg}.png` })
  const { color, seeds, senseId, file, ...opts } = item
  const out = execFileSync('python3', [join(root, 'scripts/word-books/color-words/fill.py'), svg, `${svg}.png`, color, JSON.stringify(seeds), join(root, DIR, file), `${svg}.mask.png`, JSON.stringify(opts)], { encoding: 'utf8' })
  console.log(file, out.trim())
}
await browser.close()
