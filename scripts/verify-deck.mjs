#!/usr/bin/env node
// 课件台一期 A（BUB-473）：shared/deck 的配方、生成、导出，以及接清华编辑器的边界。只在 Node 里跑，不开浏览器。
//
// 1. 边界：全站只有 app/src/features/deck/openmaic/ 能 import @openmaic/*；依赖版本写死；编辑器样式不带 preflight、
//    带 source(none)、不引站外字体；别的 CSS 没有 Tailwind 指令；shared/deck 不 import 第三方包。
// 2. 生成：测试夹具 paper-zj-2024-jan 的阅读 B 篇和语法填空，所有元素在画布内、生成块不重叠（装饰除外）、
//    答案元素在页上且整份非空、配方通过校验；重新生成保留页 id；讲评取不到时不抛错。
// 3. 配方校验：元素 id 放宽（非空、≤ 64 字、同页唯一）、页数和大小上限、人话提示。
// 4. 导出：页数、每页有备注、文本框自动换行且没有硬换行、有答案的页带点击出现、语法页空位是带下划线的文字、
//    DEFLATE 打包；对形状的硬规矩：调过层级、两个答案框几何相同、表格当答案、旋转过、删了答案框、
//    一个元素出两个形状、形状数对不上——对不上的答案直接显示并报警告，绝不挂到别的形状上。
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const appModules = path.join(rootDir, 'app/node_modules')

const { validateDeckRecipe, revealSteps, generatedElementId, parseGeneratedElementId, DECK_CANVAS, DECK_LIMITS, missingAnswerElements } = await import('../shared/deck/recipe.mjs')
const { deckSourceFromPaper, deckGroupKind } = await import('../shared/deck/source.mjs')
const { deckPageKindOptions, generateDeckRecipe, generatePagesOfKind, regenerateDeckPage, createTextPage, createBlankPage, DECK_DECORATION_ROLES } = await import('../shared/deck/generate.mjs')
const { exportDeckPptx, addClickReveal, slideShapes, matchRevealShapes } = await import('../shared/deck/export.mjs')
// 导出库从 app/node_modules 直接按文件取（包是纯 ESM 且 exports 不含 require 条件；shared/deck 本身不 import 它们）。
const { exportPptx } = await import(path.join(appModules, '@openmaic/exporter/dist/pptx.js'))
const { normalizeSlide } = await import(path.join(appModules, '@openmaic/dsl/dist/index.js'))
const { default: JSZip } = await import(path.join(appModules, 'jszip/lib/index.js'))

let passed = 0
let failed = 0
function check(name, condition, details = '') {
  if (condition) { passed += 1; console.log(`PASS ${name}`) } else { failed += 1; console.error(`FAIL ${name}${details ? `\n  ${details}` : ''}`) }
}

// —— 1. 边界 ——

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue
    const file = path.join(dir, name)
    if (statSync(file).isDirectory()) walk(file, out)
    else if (/\.(?:[cm]?[jt]sx?|d\.mts|css)$/u.test(name)) out.push(file)
  }
  return out
}
const ADAPTER = path.join(rootDir, 'app/src/features/deck/openmaic') + path.sep
const sourceFiles = ['app/src', 'shared', 'server', 'scripts'].flatMap(dir => walk(path.join(rootDir, dir)))
const OPENMAIC_IMPORT = /(?:from\s*|import\s*\(\s*|import\s+|@import\s+|@source\s+)['"][^'"]*@openmaic\//u
const offenders = sourceFiles.filter(file => !file.startsWith(ADAPTER) && file !== fileURLToPath(import.meta.url)
  && OPENMAIC_IMPORT.test(readFileSync(file, 'utf8')))
check('只有 app/src/features/deck/openmaic/ import @openmaic/*', offenders.length === 0, offenders.map(file => path.relative(rootDir, file)).join(', '))

const deckShared = walk(path.join(rootDir, 'shared/deck')).filter(file => /\.mjs$/u.test(file))
const bareImports = deckShared.flatMap(file => [...readFileSync(file, 'utf8').matchAll(/(?:from|import\()\s*['"]([^'"./][^'"]*)['"]/gu)]
  .map(match => `${path.relative(rootDir, file)}: ${match[1]}`))
check('shared/deck 不 import 第三方包（导出库由调用方注入）', bareImports.length === 0, bareImports.join(', '))

const appPackage = JSON.parse(readFileSync(path.join(rootDir, 'app/package.json'), 'utf8'))
const pinned = ['@openmaic/editor', '@openmaic/dsl', '@openmaic/renderer', '@openmaic/exporter', 'motion', 'jszip', 'tailwindcss', '@tailwindcss/vite']
const loose = pinned.filter(name => {
  const version = appPackage.dependencies?.[name] ?? appPackage.devDependencies?.[name]
  return !version || !/^\d+\.\d+\.\d+$/u.test(version)
})
check('编辑器相关依赖版本写死（不带 ^ 或 ~）', loose.length === 0, loose.join(', '))
check('没有引入导入旧 PPT 的包（一期不做）', !appPackage.dependencies?.['@openmaic/importer'])

const editorCss = readFileSync(path.join(ADAPTER, 'deck-editor.css'), 'utf8')
const cssCode = editorCss.replace(/\/\*[\s\S]*?\*\//gu, '')
check('编辑器样式只引 theme.css 和 utilities.css（不带 preflight）',
  /@import\s+"tailwindcss\/theme\.css"/u.test(cssCode) && /@import\s+"tailwindcss\/utilities\.css"[^;]*source\(none\)/u.test(cssCode)
  && !/preflight|@import\s+"tailwindcss"\s*;|@import\s+["']tailwindcss["']/u.test(cssCode))
check('编辑器样式只扫两个 @openmaic 包', [...cssCode.matchAll(/@source\s+"([^"]+)"/gu)].map(match => match[1].replace(/^.*node_modules\//u, '')).sort().join(',') === '@openmaic/editor/dist,@openmaic/renderer/dist')
const withoutComments = text => text.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:])\/\/.*$/gmu, '$1')
const fontsCss = sourceFiles.filter(file => /@openmaic\/renderer\/fonts\.css|file\.maic\.chat/u.test(withoutComments(readFileSync(file, 'utf8'))) && file !== fileURLToPath(import.meta.url))
check('不引 @openmaic/renderer/fonts.css（站外字体）', fontsCss.length === 0, fontsCss.map(file => path.relative(rootDir, file)).join(', '))
const tailwindElsewhere = sourceFiles.filter(file => file.endsWith('.css') && !file.startsWith(ADAPTER)
  && /@import\s+["']tailwindcss|@tailwind\b|@source\b|@theme\b|@apply\b/u.test(readFileSync(file, 'utf8')))
check('别的 CSS 没有 Tailwind 指令（产物不变的前提）', tailwindElsewhere.length === 0, tailwindElsewhere.map(file => path.relative(rootDir, file)).join(', '))
const viteConfig = readFileSync(path.join(rootDir, 'app/vite.config.ts'), 'utf8')
check('Vite 配置接了 @tailwindcss/vite', /from '@tailwindcss\/vite'/u.test(viteConfig) && /tailwindcss\(\)/u.test(viteConfig))
const editorEntry = readFileSync(path.join(ADAPTER, 'DeckEditorCanvas.tsx'), 'utf8')
check('编辑画布设了 elementIdPrefix、只开四种插入、元素 id 走 userElementId',
  /elementIdPrefix=\{DECK_EDITOR_ELEMENT_ID_PREFIX\}/u.test(editorEntry) && /INSERT_ITEMS = \['text', 'table', 'line', 'background'\]/u.test(editorEntry)
  && /createElementId: \(\) => userElementId\(\)/u.test(editorEntry))

// —— 2. 生成 ——

const fixtureDir = path.join(rootDir, 'test-fixtures/retired-paper-assets/paper-zj-2024-jan/latest')
const readFixture = file => JSON.parse(readFileSync(path.join(fixtureDir, file), 'utf8'))
const asset = readFixture('paper-asset.json')
const readingAnalysis = readFixture('analyses/reading-choice-analysis-v1.json')
const grammarFillAnalysis = readFixture('analyses/grammar-fill-analysis-v1.json')
const READING = 'group-zj-2024-jan-reading-b'
const GRAMMAR = 'group-zj-2024-jan-grammar-fill'
const sourceOf = (groupId, extra = {}) => deckSourceFromPaper({ asset, groupId, paperTitle: '2024 年 1 月浙江卷', readingAnalysis, grammarFillAnalysis, qrUrl: 'https://eqbank.cc/', ...extra })

check('只有阅读和语法填空能做课件', deckGroupKind(asset, READING) === 'reading' && deckGroupKind(asset, GRAMMAR) === 'grammar-fill'
  && deckGroupKind(asset, 'group-zj-2024-jan-cloze') === null && deckGroupKind(asset, 'group-zj-2024-jan-seven-choices') === null
  && deckSourceFromPaper({ asset, groupId: 'group-zj-2024-jan-cloze' }) === null)

const roleOf = id => parseGeneratedElementId(id)?.role
const isDecoration = element => DECK_DECORATION_ROLES.includes(roleOf(element.id))
const overlaps = (a, b) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height

function checkRecipe(label, recipe, { expectKinds }) {
  const validation = validateDeckRecipe(recipe)
  check(`${label}：配方通过校验`, validation.ok, JSON.stringify(validation.problems?.slice(0, 3)))
  check(`${label}：页类型齐全`, expectKinds.every(kind => recipe.pages.some(page => page.kind === kind)), recipe.pages.map(page => page.kind).join(','))
  const outside = []
  const overlap = []
  for (const page of recipe.pages) {
    const elements = page.slide.elements
    for (const element of elements) {
      if (element.left < 0 || element.top < 0 || element.left + element.width > DECK_CANVAS.width + 0.01 || element.top + element.height > DECK_CANVAS.height + 0.01) {
        outside.push(`${page.kind}/${element.id} ${element.left},${element.top},${element.width}×${element.height}`)
      }
    }
    const blocks = elements.filter(element => !isDecoration(element))
    for (let i = 0; i < blocks.length; i += 1) for (let j = i + 1; j < blocks.length; j += 1) {
      if (overlaps(blocks[i], blocks[j])) overlap.push(`${page.kind}: ${blocks[i].id} × ${blocks[j].id}`)
    }
  }
  check(`${label}：所有元素在画布内`, outside.length === 0, outside.slice(0, 5).join('; '))
  check(`${label}：生成块之间不重叠（顶条、短横线、分栏线除外）`, overlap.length === 0, overlap.slice(0, 5).join('; '))
  check(`${label}：答案元素都在页上，整份非空`, recipe.pages.every(page => missingAnswerElements(page).length === 0) && recipe.pages.some(page => page.answerElementIds.length > 0))
  check(`${label}：每页都有讲课备注`, recipe.pages.every(page => page.notes.trim().length > 0))
  check(`${label}：生成的元素 id 都是 g:<角色>:<序号>`, recipe.pages.every(page => page.slide.elements.every(element => parseGeneratedElementId(element.id))))
  check(`${label}：配方在上限内`, validation.ok && validation.bytes < DECK_LIMITS.maxBytes && recipe.pages.length <= DECK_LIMITS.maxPages)
}

const reading = sourceOf(READING)
check('阅读 B：整理出 4 题、5 段、依据和干扰项', reading.questions.length === 4 && reading.paragraphs.length === 5
  && reading.questions.every(question => question.answer && question.evidence.length && question.traps.length === 3)
  && reading.groupTitle === '阅读理解 B 篇' && reading.questionRange.from === 24 && reading.questionRange.to === 27)
const readingOptions = deckPageKindOptions(reading)
check('阅读 B：开始页列出的类和默认勾选（干扰项、二维码默认不勾；没数据的长难句、词汇不列）',
  readingOptions.map(option => option.kind).join(',') === 'cover,structure,passage,question,distractor,qr'
  && readingOptions.filter(option => !option.defaultSelected).map(option => option.kind).join(',') === 'distractor,qr'
  && readingOptions.find(option => option.kind === 'question').pageCount === 4)
const readingRecipe = generateDeckRecipe(reading, readingOptions.map(option => option.kind))
checkRecipe('阅读 B', readingRecipe, { expectKinds: ['cover', 'structure', 'passage', 'question', 'distractor', 'qr'] })
const questionPage = readingRecipe.pages.find(page => page.kind === 'question')
check('阅读 B：每题一页的答案框和依据一次点击一起出现', JSON.stringify(revealSteps(questionPage)) === JSON.stringify([['g:answer:1', 'g:evidence:1']]))

const grammar = sourceOf(GRAMMAR)
check('语法填空：整理出 10 空，句中别的空已填答案、本空切成前后两半', grammar.blanks.length === 10
  && grammar.blanks.every(blank => blank.answer && !/_{2,}/u.test(blank.before + blank.after))
  && grammar.blanks[0].answer === 'to benefit' && grammar.blanks[0].after.startsWith('(benefit)') && grammar.blanks[0].point === '非谓语动词')
const grammarRecipe = generateDeckRecipe(grammar, deckPageKindOptions(grammar).map(option => option.kind))
checkRecipe('语法填空', grammarRecipe, { expectKinds: ['cover', 'passage', 'grammar'] })
const grammarPages = grammarRecipe.pages.filter(page => page.kind === 'grammar')
check('语法填空：每空一步，序号就是点击步数', grammarPages.every(page => revealSteps(page).every((step, index) => step.length === 1 && step[0] === `g:answer:${index + 1}`))
  && grammarPages.reduce((sum, page) => sum + page.answerElementIds.length, 0) === 10)
check('语法填空：空位是带下划线的空格（span，不用 u 标签）', grammarPages.every(page => page.slide.elements.filter(element => roleOf(element.id) === 'item')
  .every(element => element.content.includes('<span style="text-decoration: underline;">&nbsp;') && !/<u>/u.test(element.content))))

const noAnalysis = deckSourceFromPaper({ asset, groupId: GRAMMAR, grammarFillAnalysis: { schemaVersion: 'grammar-fill-analysis-v9' } })
check('讲评版本不认识时当作没有讲评，不抛错，仍出空和答案', noAnalysis && noAnalysis.blanks.length === 10 && noAnalysis.blanks.every(blank => blank.note === null)
  && deckPageKindOptions(noAnalysis).some(option => option.kind === 'grammar'))
const noReading = deckSourceFromPaper({ asset, groupId: READING })
check('阅读没有讲评时：没有结构、干扰项、依据，问题页只出答案', noReading.structure.length === 0
  && !deckPageKindOptions(noReading).some(option => option.kind === 'structure' || option.kind === 'distractor' || option.kind === 'qr')
  && generatePagesOfKind(noReading, 'question').every(page => JSON.stringify(page.answerElementIds) === '["g:answer:1"]'))
check('题组内容指纹稳定、内容变了就变', sourceOf(READING).fingerprint === reading.fingerprint
  && deckSourceFromPaper({ asset: { ...asset, answerKey: { answers: { ...asset.answerKey.answers, 'q-zj-2024-jan-024': { answer: 'C' } } } }, groupId: READING, readingAnalysis }).fingerprint !== reading.fingerprint)

const original = readingRecipe.pages.find(page => page.kind === 'question')
const regenerated = regenerateDeckPage(reading, { ...original, slide: { ...original.slide, elements: [] } })
check('重新生成这一页：保留页 id，内容恢复', regenerated.id === original.id && regenerated.slide.id === original.id
  && JSON.stringify(regenerated.slide.elements) === JSON.stringify(original.slide.elements))
check('自己加的页不能重新生成', regenerateDeckPage(reading, createTextPage()) === null && createBlankPage().slide.elements.length === 0)

// —— 3. 配方校验 ——

const clone = value => JSON.parse(JSON.stringify(value))
const relaxed = clone(readingRecipe)
relaxed.pages[0].slide.elements.push({ id: 'text_7Abc', type: 'text', left: 10, top: 10, width: 10, height: 10, content: '' })
relaxed.pages[0].answerElementIds.push('text_7Abc')
check('配方校验：编辑器自己起的 id（非 g:/u: 格式）也算合法', validateDeckRecipe(relaxed).ok)
const duplicate = clone(readingRecipe)
duplicate.pages[0].slide.elements.push({ ...duplicate.pages[0].slide.elements[0] })
const longId = clone(readingRecipe)
longId.pages[0].slide.elements[0].id = 'x'.repeat(65)
check('配方校验：同页元素 id 重复、超过 64 字都判坏', validateDeckRecipe(duplicate).problems?.some(problem => problem.code === 'duplicate-element-id')
  && validateDeckRecipe(longId).problems?.some(problem => problem.code === 'bad-element-id'))
const deletedAnswer = clone(readingRecipe)
const deletedPage = deletedAnswer.pages.find(page => page.kind === 'question')
deletedPage.slide.elements = deletedPage.slide.elements.filter(element => element.id !== 'g:answer:1')
check('配方校验：老师删了答案框不算坏，这一步只剩依据', validateDeckRecipe(deletedAnswer).ok && JSON.stringify(revealSteps(deletedPage)) === '[["g:evidence:1"]]')
const tooMany = clone(readingRecipe)
tooMany.pages = Array.from({ length: 81 }, (_, index) => ({ ...clone(readingRecipe.pages[1]), id: `p:${index}` }))
const tooBig = clone(readingRecipe)
tooBig.pages[0].notes = 'x'.repeat(DECK_LIMITS.maxBytes)
check('配方校验：超过 80 页、512 KB 给一句人话', /80 页/u.test(validateDeckRecipe(tooMany).message ?? '') && /太大/u.test(validateDeckRecipe(tooBig).message ?? ''))
check('生成 id 规则', generatedElementId('answer', 2) === 'g:answer:2' && parseGeneratedElementId('u:abc') === null)

// —— 4. 导出 ——

const deps = { exportPptx, normalizeSlide, JSZip }
async function unzip(data) {
  const zip = await JSZip.loadAsync(data)
  const slides = Object.keys(zip.files).filter(name => /^ppt\/slides\/slide\d+\.xml$/u.test(name)).sort((a, b) => Number(/\d+/u.exec(a)[0]) - Number(/\d+/u.exec(b)[0]))
  return { zip, slides: await Promise.all(slides.map(name => zip.file(name).async('string'))), names: Object.keys(zip.files) }
}
for (const [label, recipe] of [['阅读 B', readingRecipe], ['语法填空', grammarRecipe]]) {
  const warnings = []
  const result = await exportDeckPptx(recipe, deps, { onWarning: message => warnings.push(message) })
  const { slides, names, zip } = await unzip(result.data)
  check(`导出 ${label}：页数对、没有警告`, slides.length === recipe.pages.length && result.pages === recipe.pages.length && warnings.length === 0, warnings.join('; '))
  const notes = names.filter(name => /^ppt\/notesSlides\/notesSlide\d+\.xml$/u.test(name))
  check(`导出 ${label}：每页有备注`, notes.length === recipe.pages.length)
  check(`导出 ${label}：文本框自动换行（wrap="square"），没有硬换行`, slides.every(xml => !/wrap="none"/u.test(xml) && !/<a:br\b/u.test(xml) && /wrap="square"/u.test(xml)))
  const withAnswers = recipe.pages.map((page, index) => [page, slides[index]]).filter(([page]) => page.answerElementIds.length)
  check(`导出 ${label}：有答案的页带点击出现，点击数等于步数`, withAnswers.every(([page, xml]) => /<p:timing>/u.test(xml)
    && (xml.match(/nodeType="clickEffect"/gu)?.length ?? 0) === revealSteps(page).length)
    && recipe.pages.map((page, index) => [page, slides[index]]).filter(([page]) => !page.answerElementIds.length).every(([, xml]) => !/<p:timing>/u.test(xml)))
  check(`导出 ${label}：DEFLATE 打包`, Object.values(zip.files).filter(file => !file.dir).every(file => file._data?.compression?.magic === '\b\u0000') && result.bytes < 200 * 1024, `${result.bytes} 字节`)
  if (label === '语法填空') {
    check('导出语法填空：空位是带下划线的可编辑文字（a:t 里是空格，u="sng"）', slides.filter((_, index) => recipe.pages[index].kind === 'grammar')
      .every(xml => /<a:rPr[^>]*u="sng"[^>]*>[\s\S]*?<a:t>[\u00a0 ]{6,}<\/a:t>/u.test(xml)))
  }
}
const hidden = await exportDeckPptx(readingRecipe, deps, { answers: 'hidden' })
const shown = await exportDeckPptx(readingRecipe, deps, { answers: 'shown' })
check('导出学生版去掉答案、显示版没有动画', (await unzip(hidden.data)).slides.every((xml, index) => !/<p:timing>/u.test(xml) && (readingRecipe.pages[index].kind !== 'question' || !/<a:t>依据 ?<\/a:t>/u.test(xml)))
  && (await unzip(shown.data)).slides.some(xml => /<a:t>依据 ?<\/a:t>/u.test(xml))
  && (await unzip(shown.data)).slides.every(xml => !/<p:timing>/u.test(xml)))

// 对形状的硬规矩：用真导出器出一页，再改元素顺序和几何。
const box = (id, left, top, extra = {}) => ({ id, type: 'text', left, top, width: 300, height: 80, rotate: 0, content: `<p>${id}</p>`, defaultFontName: 'Microsoft YaHei', defaultColor: '#000000', lineHeight: 1.4, paragraphSpace: 0, ...extra })
const table = { id: 'g:answer:2', type: 'table', left: 50, top: 300, width: 400, height: 90, rotate: 0, outline: { width: 1, style: 'solid', color: '#cccccc' }, colWidths: [0.5, 0.5], cellMinHeight: 40, data: [[{ id: 'c1', colspan: 1, rowspan: 1, text: 'a' }, { id: 'c2', colspan: 1, rowspan: 1, text: 'b' }]] }
async function revealOf(elements, answerElementIds) {
  const page = { id: 'p:test', kind: 'text', origin: null, notes: 'n', answerElementIds, slide: { id: 'p:test', viewportSize: 1000, viewportRatio: 0.5625, theme: {}, background: { type: 'solid', color: '#ffffff' }, elements } }
  const warnings = []
  const result = await exportDeckPptx({ schemaVersion: 1, tool: 'deck', title: 't', source: { kind: 'question-group', paperId: 'p', groupId: 'g', fingerprint: 'f' }, pages: [page] }, deps, { onWarning: message => warnings.push(message) })
  const [xml] = (await unzip(result.data)).slides
  const shapes = slideShapes(xml)
  const targets = [...xml.matchAll(/<p:par><p:cTn id="\d+" fill="hold"><p:stCondLst><p:cond delay="indefinite"\/>[\s\S]*?<\/p:par><\/p:childTnLst><\/p:cTn><\/p:par>/gu)]
    .map(match => [...match[0].matchAll(/<p:spTgt spid="(\d+)"\/>/gu)].map(spid => spid[1]).filter((id, index, all) => all.indexOf(id) === index))
  const textOf = spid => /<a:t>([^<]*)<\/a:t>/u.exec(xml.slice(xml.indexOf(`id="${spid}"`)))?.[1]
  return { warnings, steps: targets.map(step => step.map(textOf)), shapes, xml }
}
let reveal = await revealOf([box('g:title:1', 50, 50), box('g:answer:1', 400, 50), box('u:abc123', 50, 200)], ['g:answer:1'])
check('对形状：普通答案框挂对形状', reveal.warnings.length === 0 && JSON.stringify(reveal.steps) === '[["g:answer:1"]]')
reveal = await revealOf([box('g:answer:1', 400, 50), box('g:title:1', 50, 50), box('u:abc123', 50, 200)], ['g:answer:1'])
check('对形状：调过层级（答案框移到最底层）仍挂对', reveal.warnings.length === 0 && JSON.stringify(reveal.steps) === '[["g:answer:1"]]')
reveal = await revealOf([box('g:answer:1', 400, 50), box('g:title:1', 400, 50), box('g:evidence:1', 400, 50)], ['g:answer:1', 'g:evidence:1'])
check('对形状：两个答案框和别的框几何完全相同，按顺序挂对、不挂到标题上', reveal.warnings.length === 0 && JSON.stringify(reveal.steps) === '[["g:answer:1","g:evidence:1"]]')
reveal = await revealOf([box('g:title:1', 50, 50), table, box('g:answer:1', 500, 300)], ['g:answer:1', 'g:answer:2'])
check('对形状：表格当答案也能点击出现（序号 2 是第二步）', reveal.warnings.length === 0 && JSON.stringify(reveal.steps) === '[["g:answer:1"],["a"]]' && reveal.shapes.some(shape => shape.tag === 'graphicFrame'))
reveal = await revealOf([box('g:title:1', 50, 50), box('g:answer:1', 400, 50, { rotate: 15 })], ['g:answer:1'])
check('对形状：旋转过的答案框仍挂对', reveal.warnings.length === 0 && JSON.stringify(reveal.steps) === '[["g:answer:1"]]')
reveal = await revealOf([box('g:title:1', 50, 50)], ['g:answer:1'])
check('对形状：老师删了答案框，不出动画、不报错', reveal.warnings.length === 0 && reveal.steps.length === 0 && !/<p:timing>/u.test(reveal.xml))
reveal = await revealOf([box('g:title:1', 50, 50), box('g:answer:1', 400, 50, { link: { type: 'web', target: 'https://eqbank.cc/' } })], ['g:answer:1'])
check('对形状：一个元素导出成两个形状（带链接）→ 直接显示并报警告', reveal.warnings.length === 1 && /2 个形状/u.test(reveal.warnings[0]) && !/<p:timing>/u.test(reveal.xml))
const mismatch = matchRevealShapes([{ id: '2', x: 0, y: 0, cx: 1, cy: 1 }], [box('g:answer:1', 400, 50), box('g:title:1', 50, 50)], [['g:answer:1']])
const wrongPlace = matchRevealShapes([{ id: '2', x: 0, y: 0, cx: 1, cy: 1 }], [box('g:answer:1', 400, 50)], [['g:answer:1']])
const unknownType = matchRevealShapes([], [{ id: 'g:answer:1', type: 'chart', left: 0, top: 0, width: 1, height: 1 }], [['g:answer:1']])
check('对形状：形状数对不上、几何对不上、认不出的元素类型 → 一律直接显示', mismatch.groups.length === 0 && mismatch.shown.length === 1
  && wrongPlace.groups.length === 0 && /位置/u.test(wrongPlace.shown[0]?.reason) && unknownType.groups.length === 0 && unknownType.shown.length === 1)
const plain = await addClickReveal(await exportPptx([normalizeSlide(readingRecipe.pages[0].slide)], {}), [{ elements: readingRecipe.pages[0].slide.elements, steps: [] }], JSZip)
check('补丁：没有答案的 pptx 只重新打包', (await unzip(plain)).slides.every(xml => !/<p:timing>/u.test(xml)))

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
