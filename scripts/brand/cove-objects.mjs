#!/usr/bin/env node
// 小海湾（K2，2026-12-10）用的品牌生态物件：从定稿 design/brand-2026-10-13/mascot/objects/ 抽出图形部分，
// 写成 app/src/shared-ui/cove/coveObjects.ts。浏览器不能读 design/（vite fs.allow 只放 app/ 和 shared/），
// 所以生成一份；改了定稿就重跑：node scripts/brand/cove-objects.mjs。--check 只比对不写（CI 用）。
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const src = path.join(root, 'design/brand-2026-10-13/mascot/objects')
const out = path.join(root, 'app/src/shared-ui/cove/coveObjects.ts')
const OBJECTS = { stone: 'stone-otter.svg', scallop: 'scallop.svg', starfish: 'starfish.svg', clam: 'clam-open.svg', urchin: 'urchin.svg' }

const inner = (file) => readFileSync(path.join(src, file), 'utf8')
  .replace(/<!--[\s\S]*?-->/g, '').replace(/<title>[\s\S]*?<\/title>/, '')
  .replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')
  .split('\n').map((line) => line.trim()).filter(Boolean).join('')

const body = Object.entries(OBJECTS).map(([key, file]) => `  // ${file}\n  ${key}: ${JSON.stringify(inner(file))},`).join('\n')
const text = `// 生成文件，别手改：node scripts/brand/cove-objects.mjs（源 design/brand-2026-10-13/mascot/objects/，BRAND.md §7 第 113 条）。
// 每件都是 viewBox 0 0 240 240 里的平涂图形。
export const COVE_OBJECTS = {
${body}
} as const

export type CoveObjectKey = keyof typeof COVE_OBJECTS
`
if (process.argv.includes('--check')) {
  const current = readFileSync(out, 'utf8')
  if (current !== text) { console.error('FAIL coveObjects.ts 和品牌定稿不一致：重跑 node scripts/brand/cove-objects.mjs'); process.exit(1) }
  console.log('PASS coveObjects.ts matches brand objects')
} else {
  writeFileSync(out, text)
  console.log(`wrote ${path.relative(root, out)} ${text.length} bytes`)
}
