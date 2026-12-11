#!/usr/bin/env node
// 课件台代码块的体积和隔离（BUB-474，规格第 9 节第 4 条）：构建一次，按 Vite manifest 查
// 1) 首页入口和题组详情页的静态依赖里没有编辑器、导出代码（课件台按需加载）；
// 2) 编辑器代码块（课件台在课件页之外多下载的部分）gzip ≤ 350 KB；
// 3) 导出代码块（点「导出 PPT」才加载的部分）gzip ≤ 220 KB。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const appDir = path.join(root, 'app')
const { build } = await import(path.join(appDir, 'node_modules/vite/dist/node/index.js'))
const outDir = mkdtempSync(path.join(tmpdir(), 'eqb-deck-bundle-'))
const EDITOR_LIMIT = 350 * 1024
const EXPORT_LIMIT = 220 * 1024

try {
  await build({ root: appDir, logLevel: 'error', build: { outDir, emptyOutDir: true, manifest: true } })
  const manifest = JSON.parse(readFileSync(path.join(outDir, '.vite/manifest.json'), 'utf8'))
  const byFile = new Map(Object.entries(manifest).map(([key, chunk]) => [chunk.file, { key, ...chunk }]))
  const keyOf = suffix => {
    const keys = Object.keys(manifest).filter(key => key.endsWith(suffix))
    assert.equal(keys.length, 1, `manifest 里找不到唯一的 ${suffix}`)
    return keys[0]
  }
  // 静态依赖闭包（chunk 文件名）。
  const closure = (keys, seen = new Set()) => {
    for (const key of keys) {
      const chunk = manifest[key]
      if (!chunk || seen.has(chunk.file)) continue
      seen.add(chunk.file)
      closure(chunk.imports ?? [], seen)
    }
    return seen
  }
  const gz = files => [...files].reduce((sum, file) => sum + gzipSync(readFileSync(path.join(outDir, file))).length, 0)
  const contains = (files, needle) => [...files].filter(file => readFileSync(path.join(outDir, file), 'utf8').includes(needle))

  const entry = Object.keys(manifest).find(key => manifest[key].isEntry)
  const home = closure([entry, keyOf('src/App.tsx')])
  const detail = closure([keyOf('src/features/question-detail/QuestionGroupDetailView.tsx')], new Set(home))
  const paperBrowse = closure([keyOf('src/features/paper-browse/PaperBrowsePage.tsx')], new Set(home))
  const deckPage = closure([keyOf('src/features/deck/DeckPage.tsx')], new Set(home))
  const workbench = closure([keyOf('src/features/deck/DeckWorkbench.tsx')], new Set(deckPage))
  const workbenchOwn = [...workbench].filter(file => !deckPage.has(file))
  const exportKeys = (manifest[keyOf('src/features/deck/DeckWorkbench.tsx')].dynamicImports ?? [])
    .concat(...[...workbench].map(file => byFile.get(file)?.dynamicImports ?? []))
    .filter(key => /@openmaic\/(exporter|dsl)|jszip/.test(key))
  assert.ok(exportKeys.length >= 1, '课件台没有按需加载导出库')
  const exporting = [...closure(exportKeys)].filter(file => !workbench.has(file))

  // 编辑器的特征字串：它的浮动工具条类名前缀。
  const marker = 'maic-editing-ui'
  assert.deepEqual(contains(home, marker), [], '首页入口带上了编辑器代码')
  assert.deepEqual(contains(detail, marker), [], '题组详情页带上了编辑器代码')
  assert.deepEqual(contains(deckPage, marker), [], '课件页（开始页、窄屏预览）带上了编辑器代码')
  assert.ok(contains(workbenchOwn, marker).length > 0, '编辑器代码不在课件台代码块里')
  // 整卷页只引 shared/deck/groupKind.mjs；source.mjs（连带讲评分句）只该在课件页里。特征字串是它的指纹前缀。
  const sourceMarker = 'deck-source-v1'
  assert.deepEqual(contains([...home, ...paperBrowse, ...detail], sourceMarker), [], '首页、整卷页或详情页带上了 shared/deck/source.mjs')
  assert.ok(contains(deckPage, sourceMarker).length > 0, 'source.mjs 不在课件页代码块里')

  const editorBytes = gz(workbenchOwn)
  const exportBytes = gz(exporting)
  console.log(`编辑器代码块 gzip ${(editorBytes / 1024).toFixed(1)} KB（${workbenchOwn.length} 个文件），导出 gzip ${(exportBytes / 1024).toFixed(1)} KB（${exporting.length} 个文件）`)
  assert.ok(editorBytes <= EDITOR_LIMIT, `编辑器代码块 gzip ${editorBytes} 超过 ${EDITOR_LIMIT}`)
  assert.ok(exportBytes <= EXPORT_LIMIT, `导出代码块 gzip ${exportBytes} 超过 ${EXPORT_LIMIT}`)
  console.log('PASS verify-deck-bundle')
} finally {
  rmSync(outDir, { recursive: true, force: true })
}
