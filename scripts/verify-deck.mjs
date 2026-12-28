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
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const appModules = path.join(rootDir, 'app/node_modules')

const { validateDeckRecipe, revealSteps, hiddenAtStep, isTransientRevealId, generatedElementId, parseGeneratedElementId, DECK_CANVAS, DECK_LIMITS, missingAnswerElements } = await import('../shared/deck/recipe.mjs')
const { deckSourceFromPaper, deckProseResolver } = await import('../shared/deck/source.mjs')
const { deckGroupKind } = await import('../shared/deck/groupKind.mjs')
const { passagePlace: companionPassagePlace } = await import('../server/exports/companion-analysis/reading.mjs')
const { deckPageKindOptions, generateDeckRecipe, generatePagesOfKind, generateDeckPage, regenerateDeckPage, createTextPage, createBlankPage, DECK_DECORATION_ROLES } = await import('../shared/deck/generate.mjs')
const { reflow } = await import('../shared/deck/flow.mjs')
const { DECK_TEXT_PADDING } = await import('../shared/deck/measure.mjs')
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
check('groupKind.mjs 不引任何模块（整卷页静态引它，不能把取数代码带进整卷页）', !/^\s*(?:import|export\s[^\n]*\sfrom)\b/mu.test(readFileSync(path.join(rootDir, 'shared/deck/groupKind.mjs'), 'utf8')))
{
  const dir = path.join(rootDir, 'app/public/licenses/deck-export')
  const files = ['THIRD-PARTY-NOTICES.txt', 'LGPL-3.0.txt', 'GPL-3.0.txt', 'mathml2omml-source.tar.gz']
  check('导出许可声明目录四个文件都在', files.every((name) => existsSync(path.join(dir, name))))
  const notice = existsSync(path.join(dir, files[0])) ? readFileSync(path.join(dir, files[0]), 'utf8') : ''
  const readme = readFileSync(path.join(rootDir, 'shared/deck/README.md'), 'utf8')
  const section = readme.slice(readme.indexOf('## 导出代码块里的第三方包'), readme.indexOf('## 接清华编辑器'))
  const listed = [...section.matchAll(/^\|\s*(?:[├└]\s*)?(@?[a-z0-9][\w./-]*)/gmu)].map((m) => m[1]).filter((name) => name !== '包')
  const missing = listed.filter((name) => !notice.includes(name))
  check(`许可声明列了 README 表里每个包（${listed.length} 个）`, listed.length >= 10 && missing.length === 0, missing.join(', '))
}

// 课件编辑器样式编出来是全局工具类（.hidden、.table、.container…）。站内（课件目录以外）的 CSS 选择器和
// className 字面量里不许出现同名类，免得以后被它误伤（Fable 12-11 定）。用 @tailwindcss/vite 自带的编译器现编一次。
{
  const { createRequire } = await import('node:module')
  const { realpathSync } = await import('node:fs')
  const tailwindRequire = createRequire(path.join(realpathSync(path.join(rootDir, 'app/node_modules/@tailwindcss/vite')), 'package.json'))
  const tailwindNode = tailwindRequire.resolve('@tailwindcss/node')
  const { compile } = await import(tailwindNode)
  const { Scanner } = await import(createRequire(tailwindNode).resolve('@tailwindcss/oxide'))
  const deckCss = path.join(rootDir, 'app/src/features/deck/openmaic/deck-editor.css')
  const compiler = await compile(readFileSync(deckCss, 'utf8'), { base: path.dirname(deckCss), onDependency() {} })
  const built = compiler.build(new Scanner({ sources: compiler.sources }).scan())
  const classesIn = css => {
    const names = new Set()
    for (const [, selector] of css.replace(/\/\*[\s\S]*?\*\//gu, '').matchAll(/([^{};]+)\{/gu)) {
      if (selector.trim().startsWith('@')) continue
      for (const [, name] of selector.matchAll(/\.((?:\\.|[A-Za-z0-9_-])+)/gu)) names.add(name.replace(/\\(.)/gu, '$1'))
    }
    return names
  }
  const deckClasses = classesIn(built)
  const siteClasses = new Map()
  const deckDir = path.join(rootDir, 'app/src/features/deck')
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      const file = path.join(dir, name)
      if (statSync(file).isDirectory()) { if (file !== deckDir) walk(file); continue }
      const text = /\.(?:css|[jt]sx?)$/u.test(file) ? readFileSync(file, 'utf8') : null
      if (text === null) continue
      const names = file.endsWith('.css') ? [...classesIn(text)]
        : [...text.matchAll(/className=(?:"([^"]*)"|\{\s*['"`]([^'"`$]*)['"`]\s*\})/gu)].flatMap(match => (match[1] ?? match[2]).split(/\s+/u).filter(Boolean))
      for (const className of names) if (!siteClasses.has(className)) siteClasses.set(className, path.relative(rootDir, file))
    }
  }
  walk(path.join(rootDir, 'app/src'))
  const clashes = [...deckClasses].filter(name => siteClasses.has(name))
  check(`课件编辑器样式的 ${deckClasses.size} 个全局类名，站内（课件目录以外）没有同名的`, deckClasses.size > 10 && siteClasses.size > 100 && clashes.length === 0,
    clashes.map(name => `${name}（${siteClasses.get(name)}）`).join(', '))
}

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
const clone = value => JSON.parse(JSON.stringify(value))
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
const plainText = element => (element?.content ?? '').replace(/<[^>]*>/gu, '').replace(/&nbsp;/gu, ' ')
/**
 * 每题一页是叠着画的：标色块、答案底色在字下面，箭头走页边，错因标签放在选项行尾的空处（字压不压字由 verify-deck-browser 量真画面），
 * 四张讲解卡轮流占同一个地方。所以按点击一步步看，只比当时看得见的正文框，框的内边距不算。
 */
const TEXT_ROLES = new Set(['kicker', 'excerpt', 'stem', 'option', 'option-figure', 'explain-a', 'explain-b', 'explain-c', 'explain-d', 'footer'])
const inner = element => (element.type === 'text' ? { left: element.left + DECK_TEXT_PADDING, top: element.top + DECK_TEXT_PADDING, width: element.width - DECK_TEXT_PADDING * 2, height: element.height - DECK_TEXT_PADDING * 2 } : element)
function questionPageOverlaps(page) {
  const found = new Set()
  for (let step = 0; step <= revealSteps(page).length; step += 1) {
    const hidden = new Set(hiddenAtStep(page, step))
    const seen = page.slide.elements.filter(element => TEXT_ROLES.has(roleOf(element.id)) && !hidden.has(element.id))
    for (let i = 0; i < seen.length; i += 1) for (let j = i + 1; j < seen.length; j += 1) {
      if (overlaps(inner(seen[i]), inner(seen[j]))) found.add(`第 ${step} 步 ${seen[i].id} × ${seen[j].id}`)
    }
  }
  return [...found]
}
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
      if (element.type === 'line') {
        const points = [element.start, element.end, ...(element.cubic ?? [])].map(([x, y]) => [x + element.left, y + element.top])
        if (points.some(([x, y]) => x < 0 || y < 0 || x > DECK_CANVAS.width || y > DECK_CANVAS.height)) outside.push(`${page.kind}/${element.id}`)
        continue
      }
      if (element.left < 0 || element.top < 0 || element.left + element.width > DECK_CANVAS.width + 0.01 || element.top + element.height > DECK_CANVAS.height + 0.01) {
        outside.push(`${page.kind}/${element.id} ${element.left},${element.top},${element.width}×${element.height}`)
      }
    }
    if (page.kind === 'question') { overlap.push(...questionPageOverlaps(page)); continue }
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
// 1×1 PNG，当作调用方先生成好的二维码图。
const QR_IMAGE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
const readingOptions = deckPageKindOptions(reading, { qrImage: QR_IMAGE })
check('阅读 B：开始页列出的类和默认勾选（干扰项、二维码默认不勾；没数据的长难句、词汇不列）',
  readingOptions.map(option => option.kind).join(',') === 'cover,structure,passage,question,paraphrase,distractor,qr'
  && readingOptions.filter(option => !option.defaultSelected).map(option => option.kind).join(',') === 'distractor,qr'
  && readingOptions.find(option => option.kind === 'question').pageCount === 4)
const readingRecipe = generateDeckRecipe(reading, readingOptions.map(option => option.kind), { qrImage: QR_IMAGE })
checkRecipe('阅读 B', readingRecipe, { expectKinds: ['cover', 'structure', 'passage', 'question', 'paraphrase', 'distractor', 'qr'] })
const questionPage = readingRecipe.pages.find(page => page.kind === 'question')
{
  // 点击顺序：依据标绿 → 答案和错因标签 → A、B、C、D 逐项讲；讲解卡、箭头、错项标色讲完就收，正确项的标色留着。
  const steps = revealSteps(questionPage)
  const roles = steps.map(step => step.map(roleOf))
  check('阅读 B：每题一页先标依据，再出答案和四个标签，然后 A–D 逐项讲', steps.length === 6 && roles[0].every(role => role.startsWith('hl-ev'))
    && [...roles[1]].sort().join(',') === 'answer-bg,focus,tag-a,tag-b,tag-c,tag-d' && roles.slice(2).every(step => step.filter(role => role.startsWith('explain-')).length === 1), JSON.stringify(steps))
  const cards = steps.slice(2).map(step => plainText(questionPage.slide.elements.find(element => step.includes(element.id) && roleOf(element.id).startsWith('explain-'))))
  check('阅读 B：讲解卡依次讲 A、B、C、D，写着对错', ['A', 'B', 'C', 'D'].every((label, index) => cards[index].includes(label === reading.questions[0].answer ? `✓ ${label} 正确` : ` ${label} `)), cards.map(card => card.slice(0, 30)).join(' | '))
  const at = [0, 1, 2, 3, 4, 5, 6].map(step => new Set(hiddenAtStep(questionPage, step)))
  const all = questionPage.answerElementIds
  check('阅读 B：每一步只有一张讲解卡，前一项的箭头和标色收起，依据、答案、正确项的标色一直在',
    at[0].size === all.length && at.slice(3).every((hidden, index) => {
      const shown = all.filter(id => !hidden.has(id))
      return shown.filter(id => roleOf(id).startsWith('explain-')).join() === `g:explain-${'abcd'[index]}:${index + 3}` && shown.filter(isTransientRevealId).every(id => parseGeneratedElementId(id).index === index + 3)
        && [...steps[0], ...steps[1]].every(id => shown.includes(id))
    }) && !at[6].has('g:hl-opt-1:4'), JSON.stringify(at.map(hidden => hidden.size)))
  // 考点那句话会点出答案：没点之前页面上不能有，学生版里也不能有。
  const before = questionPage.slide.elements.filter(element => at[0].has(element.id) === false).map(plainText).join(' ')
  const focus = reading.questions[0].focus.split(/[，。；;]/u)[0]
  check('阅读 B：考点那句话和答案一起出来，没点之前看不到', plainText(questionPage.slide.elements.find(element => roleOf(element.id) === 'focus')).includes(focus) && !before.includes(focus) && before.includes('第 24 题'), before.slice(0, 80))
  const [excerpt, stem, option, card] = ['excerpt', 'stem', 'option', 'explain-a'].map(role => questionPage.slide.elements.find(element => roleOf(element.id) === role))
  check('阅读 B：从上到下是原文、题干、选项、讲解卡，选项带中文', excerpt.top < stem.top && stem.top < option.top && option.top < card.top
    && questionPage.slide.elements.filter(element => roleOf(element.id) === 'option').every((element, index) => plainText(element).includes(reading.questions[0].options[index].text) && plainText(element).includes(reading.questions[0].options[index].translationZh)))
  const paraphrase = readingRecipe.pages.find(page => page.kind === 'paraphrase')
  const rows = paraphrase.slide.elements.find(element => element.type === 'table').data.slice(1)
  const withPair = reading.questions.filter(question => question.correctSource && question.correctTarget)
  check('同义替换汇总：每行是选项的说法、原文的说法和段落位置，没有对应说法的题不列', rows.length > 0 && rows.length <= withPair.length
    && rows.every(row => { const cells = row.map(cell => cell.text.replace(/<[^>]*>/gu, '')); return withPair.some(question => cells[0].startsWith(String(question.no)) && cells[3] === question.correctSpot.place) }), JSON.stringify(rows.map(row => row.map(cell => cell.text))))
}

check('二维码页：没有二维码图时不出（不出只有网址的页），有图时页上是图', !deckPageKindOptions(reading).some(option => option.kind === 'qr')
  && generatePagesOfKind(reading, 'qr').length === 0
  && readingRecipe.pages.find(page => page.kind === 'qr')?.slide.elements.some(element => element.type === 'image' && element.src === QR_IMAGE))

// 中英混排：按字符切 run，英文数字段 Times，中文段用默认雅黑（不包 Times）。
const passageHtml = readingRecipe.pages.find(page => page.kind === 'passage').slide.elements.find(element => roleOf(element.id) === 'passage').content
const timesSpans = [...passageHtml.matchAll(/<span style="font-family: Times New Roman;">([^<]*)<\/span>/gu)].map(match => match[1])
check('中英混排：含中文的英文段落按字符分字体，「试演」不在 Times 里，前后英文在', passageHtml.includes('试演')
  && timesSpans.every(text => !/[一-鿿]/u.test(text)) && timesSpans.some(text => text.includes('I was conducting auditions (')) && timesSpans.some(text => text.startsWith(') for my play')),
  timesSpans.filter(text => /audition|for my play/u.test(text)).join(' | '))
const answerHtml = questionPage.slide.elements.filter(element => roleOf(element.id).startsWith('explain-')).map(element => element.content).join('')
check('中英混排：中文讲解里的英文词和数字单独用 Times', /<span style="font-family: Times New Roman;">[^<]*it[^<]*<\/span>/u.test(answerHtml), answerHtml.slice(0, 300))

// 讲评文字里的段落记号：换成「第 N 段」「第 N 段首句」，不漏到页上。
const prose = deckProseResolver([{ id: 'p1', place: '第 1 段', text: 'One. Two. Three.' }, { id: 'p2', place: '第 2 段', text: 'Alone here.' }])
check('段落记号：[[id]] → 第 N 段，[[id|词]] → 第 N 段 + 首句/末句/第 M 句，认不出写「原文」，残留括号去掉',
  prose('见[[p1]]和[[p1|One]]、[[p1|Two]]、[[p1|Three]]，[[p2|Alone]]，[[px]]，[[a b]]') === '见第 1 段和第 1 段首句、第 1 段第 2 句、第 1 段末句，第 2 段，原文，a b',
  prose('见[[p1]]和[[p1|One]]、[[p1|Two]]、[[p1|Three]]，[[p2|Alone]]，[[px]]，[[a b]]'))
check('表格格子只写所在小标题，不加首句末句，和讲评册一致',
  deckProseResolver([{ id: 'cell:p:reading-a:1:1:1', place: 'Prices', text: 'Any day. Any time.' }])('见[[cell:p:reading-a:1:1:1|Any time.]]') === '见Prices')
const tokenAnalysis = clone(readingAnalysis)
const firstQuestion = tokenAnalysis.questions['q-zj-2024-jan-024']
firstQuestion.questionFocus = '回到[[para-zj-2024-jan-reading-b-1|I spread some throws]]找 it 指代的名词。'
const tokenSource = deckSourceFromPaper({ asset, groupId: READING, readingAnalysis: tokenAnalysis })
const tokenPages = generateDeckRecipe(tokenSource, ['question']).pages
check('段落记号：讲评里的记号不会出现在生成页和备注上', tokenSource.questions[0].focus.startsWith('回到第 1 段')
  && tokenPages.every(page => !/\[\[|\]\]/u.test(page.slide.elements.map(element => element.content ?? '').join('') + page.notes)), tokenSource.questions[0].focus)

// 段落位置和讲评册一致：阅读 A 首段是标题，不算段（讲评册 passagePlace 写「第 2 段」的，课件也写「第 2 段」）。
{
  const readingA = deckSourceFromPaper({ asset, groupId: 'group-zj-2024-jan-reading-a', paperTitle: '2024 年 1 月浙江卷', readingAnalysis })
  const groupA = asset.content.groups['group-zj-2024-jan-reading-a']
  const booklet = groupA.passage.paragraphs.map(paragraph => companionPassagePlace(groupA, paragraph.paragraphId))
  const recipeA = generateDeckRecipe(readingA, ['passage', 'question', 'structure'], { qrImage: QR_IMAGE })
  const firstPassage = recipeA.pages.find(page => page.kind === 'passage').slide.elements.find(element => roleOf(element.id) === 'passage').content
  const evidencePlaces = readingA.questions.flatMap(question => question.evidence.map(entry => entry.place))
  check('段落位置：和讲评册同一套（阅读 A 首段是标题，不编号；依据的段号和讲评册一致）',
    booklet[0] === '标题' && readingA.paragraphs.map(paragraph => paragraph.place).join('|') === booklet.join('|')
    && evidencePlaces.length > 0 && evidencePlaces.every(place => booklet.includes(place))
    && !/^<p[^>]*><span[^>]*><strong>1<\/strong>/u.test(firstPassage)
    && recipeA.pages.every(page => !page.slide.elements.some(element => /第 7 段/u.test(element.content ?? ''))),
    `${readingA.paragraphs.map(paragraph => paragraph.place).join('|')} / ${booklet.join('|')}`)
}

// 跨页续段（小写开头）和上一段是同一个位置：段首编号只印一次。
{
  const continued = clone(asset)
  const list = continued.content.groups[READING].passage.paragraphs
  list.splice(2, 0, { paragraphId: 'para-continued', text: 'and so the story went on for a while.' })
  const continuedSource = deckSourceFromPaper({ asset: continued, groupId: READING })
  const numbers = generatePagesOfKind(continuedSource, 'passage').flatMap(page => [...page.slide.elements.find(element => roleOf(element.id) === 'passage').content.matchAll(/<strong>(\d+)<\/strong>/gu)].map(match => match[1]))
  check('跨页续段：和上一段同一位置，段首编号不重复', continuedSource.paragraphs[2].place === continuedSource.paragraphs[1].place
    && numbers.join(',') === '1,2,3,4,5', numbers.join(','))
}

// 原卷划线：调用方给了规范卷投影（canonicalGroup）时画出来；对不上原文时当没有。
const paragraph1 = reading.paragraphs[0]
const itAt = paragraph1.text.indexOf('make it seem')
// 形状照 projectCanonicalConsumerGroup 的阅读组输出：顶层 blocks，段落块 nodeId 对资产段落 id。
const canonicalGroup = { blocks: [{ kind: 'paragraph', nodeId: paragraph1.id, role: 'body', text: paragraph1.text, inlines: [
  { kind: 'text', nodeId: 't1', text: paragraph1.text.slice(0, itAt + 5) },
  { kind: 'text', nodeId: 't2', text: 'it', marks: ['underline'] },
  { kind: 'text', nodeId: 't3', text: paragraph1.text.slice(itAt + 7) },
] }] }
const marked = deckSourceFromPaper({ asset, groupId: READING, readingAnalysis, canonicalGroup })
const markedHtml = generateDeckRecipe(marked, ['passage', 'question']).pages.map(page => page.slide.elements.map(element => element.content ?? '').join('')).join('')
check('原卷划线：划线词画成下划线（原文页和题目页的原文段）', marked.paragraphs[0].runs?.some(item => item.underline && item.text === 'it')
  && (markedHtml.match(/text-decoration: underline;">(?:<span[^>]*>)?it</gu) ?? []).length >= 2, (markedHtml.match(/.{40}text-decoration: underline;.{40}/gu) ?? []).join(' | '))
const spaced = clone(canonicalGroup)
spaced.blocks[0].inlines[0].text = spaced.blocks[0].inlines[0].text.replace(' (试演', '  (试演 ').replace(/(\S)\(试演/u, '$1 (试演')
const markSpaced = deckSourceFromPaper({ asset, groupId: READING, readingAnalysis, canonicalGroup: spaced })
check('原卷划线：规范卷和资产只差空格时照样画，印资产原文', spaced.blocks[0].inlines[0].text !== canonicalGroup.blocks[0].inlines[0].text
  && markSpaced.paragraphs[0].runs?.some(item => item.underline && item.text === 'it') && markSpaced.paragraphs[0].runs.map(item => item.text).join('') === paragraph1.text)
const markMismatch = deckSourceFromPaper({ asset, groupId: READING, readingAnalysis, canonicalGroup: { blocks: [{ kind: 'paragraph', nodeId: paragraph1.id, inlines: [{ kind: 'text', nodeId: 't1', text: 'Different text', marks: ['underline'] }] }] } })
check('原卷划线：投影文字和资产原文对不上时不用', !markMismatch.paragraphs[0].runs && markMismatch.fingerprint === reading.fingerprint)
const figureAsset = clone(asset)
figureAsset.content.groups[READING].passage.paragraphs[1].text = '[表:课程表]'
const figure = deckSourceFromPaper({ asset: figureAsset, groupId: READING })
check('图表记号：整段是 [表:…] 时印「〔表格：见原卷〕」，不印记号', figure.paragraphs[1].text === '〔表格：见原卷〕')

// 干扰项错因：行多时分页，全部保留，ref 带 part。
const manyTraps = clone(reading)
manyTraps.questions[0].traps = Array.from({ length: 12 }, (_, index) => ({ label: String.fromCharCode(65 + (index % 4)), text: `Option text number ${index + 1} that is fairly long.`, type: '无中生有', note: '原文没有提到这一点，选项把作者没说的内容当成了事实，属于无中生有。'.repeat(2) }))
const trapPages = generatePagesOfKind(manyTraps, 'distractor').filter(page => page.origin.ref.questionId === manyTraps.questions[0].id)
const trapRows = trapPages.reduce((sum, page) => sum + page.slide.elements.find(element => element.type === 'table').data.length - 1, 0)
check('干扰项错因：行多时分成几页，12 行全在，ref 带 part 且能单独重新生成', trapPages.length > 1 && trapRows === 12
  && trapPages.every((page, index) => page.origin.ref.part === index)
  && JSON.stringify(generateDeckPage(manyTraps, trapPages[1].origin.ref)?.slide.elements) === JSON.stringify(trapPages[1].slide.elements), `${trapPages.length} 页 ${trapRows} 行`)

const grammar = sourceOf(GRAMMAR)
check('语法填空：整理出 10 空，句中别的空已填答案、本空切成前后两半', grammar.blanks.length === 10
  && grammar.blanks.every(blank => blank.answer && !/_{2,}/u.test(blank.before + blank.after))
  && grammar.blanks[0].answer === 'to benefit' && grammar.blanks[0].after.startsWith('(benefit)') && grammar.blanks[0].point === '非谓语动词')
const grammarRecipe = generateDeckRecipe(grammar, deckPageKindOptions(grammar).map(option => option.kind))
checkRecipe('语法填空', grammarRecipe, { expectKinds: ['cover', 'passage', 'grammar'] })
const grammarPages = grammarRecipe.pages.filter(page => page.kind === 'grammar')
check('语法填空：每空一步，序号就是点击步数', grammarPages.every(page => revealSteps(page).every((step, index) => step.length === 1 && step[0] === `g:answer:${index + 1}`))
  && grammarPages.reduce((sum, page) => sum + page.answerElementIds.length, 0) === 10)
check('语法填空：页标题是「逐句填空」，给老师的提示只在备注里', grammarPages.every(page => page.slide.elements.find(element => element.id === 'g:title:1').content.includes('逐句填空')
  && !JSON.stringify(page.slide.elements).includes('点一下') && page.notes.includes('点一下')))
check('语法填空：空位是带下划线的空格（span，不用 u 标签）', grammarPages.every(page => page.slide.elements.filter(element => roleOf(element.id) === 'item')
  .every(element => element.content.includes('<span style="text-decoration: underline;">&nbsp;') && !/<u>/u.test(element.content))))

// 原卷换页断开的段（BUB-725）：资产里是两半，规范卷里合过。接上后和没断过的一样。
/** 把一段切成两半（资产），同时给出规范卷里合好的段落块。 */
function splitParagraph(groupId, index, at) {
  const broken = clone(asset)
  const list = broken.content.groups[groupId].passage.paragraphs
  const canonicalBlocks = list.map(paragraph => ({ kind: 'paragraph', nodeId: paragraph.paragraphId, inlines: [{ kind: 'text', nodeId: `text:${paragraph.paragraphId}:0`, text: paragraph.text }] }))
  const whole = list[index]
  const second = { ...whole, paragraphId: `${whole.paragraphId}-second-half`, text: whole.text.slice(at).trim() }
  list.splice(index, 1, { ...whole, text: whole.text.slice(0, at).trim() }, second)
  // 和真规范卷一样：接头是 paragraph-join 分隔符，空是 blank_ref。
  canonicalBlocks[index].inlines = [
    { kind: 'text', nodeId: `text:${whole.paragraphId}:0`, text: whole.text.slice(0, at).trim() },
    { kind: 'text', nodeId: 'text:paragraph-join:j1:separator', text: ' ' },
    { kind: 'text', nodeId: `text:${second.paragraphId}:0`, text: second.text },
  ]
  return { asset: broken, canonicalBlocks, firstId: whole.paragraphId, secondId: second.paragraphId }
}
{
  const list = asset.content.groups[GRAMMAR].passage.paragraphs
  const index = list.findIndex(paragraph => /_{2,}\s*\d+\s*_{2,}/u.test(paragraph.text))
  const mark = /_{2,}\s*\d+\s*_{2,}/u.exec(list[index].text)
  const cut = splitParagraph(GRAMMAR, index, mark.index)
  const joined = deckSourceFromPaper({ asset: cut.asset, groupId: GRAMMAR, grammarFillAnalysis, canonicalBlocks: cut.canonicalBlocks })
  check('合段：语法填空换页断开的句子接成整句，和没断过的一样',
    JSON.stringify(joined.blanks.map(blank => [blank.before, blank.after])) === JSON.stringify(grammar.blanks.map(blank => [blank.before, blank.after]))
    && joined.paragraphs.length === grammar.paragraphs.length, JSON.stringify(joined.blanks[0]))
}
{
  // 依据句落在后半段，讲评还写着后半段自己的 id；篇章结构两半各一行。
  const base = readingAnalysis.questions['q-zj-2024-jan-024'].optionAnalysis.find(option => option.isCorrect ?? option.evidence?.length)
  const entry = base.evidence[0]
  const index = asset.content.groups[READING].passage.paragraphs.findIndex(paragraph => paragraph.paragraphId === entry.paragraphId)
  const at = asset.content.groups[READING].passage.paragraphs[index].text.indexOf(entry.quote)
  const cut = splitParagraph(READING, index, at > 0 ? at : at + entry.quote.length)
  const analysis = clone(readingAnalysis)
  const holder = at > 0 ? cut.secondId : cut.firstId
  for (const question of Object.values(analysis.questions)) for (const option of question.optionAnalysis) for (const evidence of option.evidence ?? []) {
    if (evidence.paragraphId === cut.firstId && evidence.quote === entry.quote) evidence.paragraphId = holder
  }
  const rows = analysis.groups[READING].discourseStructure.paragraphs
  const row = rows.findIndex(item => item.paragraphId === cut.firstId)
  rows.splice(row + 1, 0, { ...rows[row], paragraphId: cut.secondId, summary: '后半段的说明' })
  analysis.questions['q-zj-2024-jan-024'].questionFocus = `回到[[${cut.secondId}]]`
  const joined = deckSourceFromPaper({ asset: cut.asset, groupId: READING, readingAnalysis: analysis, canonicalBlocks: cut.canonicalBlocks })
  const page = generatePagesOfKind(joined, 'question')[0]
  check('合段：讲评写着后半段的旧 id，依据、段落记号、篇章结构都落到合好的那段',
    joined.paragraphs.length === reading.paragraphs.length && joined.unplaced.join() === reading.unplaced.join()
    && joined.questions[0].evidence[0]?.paragraphId === cut.firstId && joined.questions[0].evidence[0].place === reading.questions[0].evidence[0].place
    && joined.questions[0].focus === `回到${reading.paragraphs[index].place}`
    && joined.structure.length === reading.structure.length && joined.structure[row].summary.includes('后半段的说明')
    && page.slide.elements.some(element => roleOf(element.id).startsWith('hl-ev1')), JSON.stringify([joined.unplaced, joined.questions[0].evidence, joined.structure.map(item => item.place)]))
}
{
  // 夹具里每条依据都对得上；改错一条、段落 id 写错一条，都要报出来。
  const wrong = clone(readingAnalysis)
  const evidence = Object.values(wrong.questions).flatMap(question => question.optionAnalysis.flatMap(option => option.evidence ?? []))
    .filter(entry => reading.paragraphs.some(paragraph => paragraph.id === entry.paragraphId))
  evidence[0].quote = 'This sentence is not in the passage.'
  evidence[1].paragraphId = 'no-such-paragraph'
  const clean = ['a', 'b', 'c', 'd'].map(letter => deckSourceFromPaper({ asset, groupId: `group-zj-2024-jan-reading-${letter}`, readingAnalysis })).filter(Boolean)
  const reported = deckSourceFromPaper({ asset, groupId: READING, readingAnalysis: wrong }).unplaced
  check('依据句在原文找不到时报出来，不悄悄丢', clean.length === 4 && clean.every(source => source.unplaced.every(item => !item.includes('找不到') && !item.includes('对不上')))
    && reported?.length === 2 && reported.some(item => item.includes('This sentence is not')), JSON.stringify([clean.map(source => source.unplaced), reported]))
}
{
  // 答案栏和讲评说的不是同一个选项：这题的讲解不能用，只出原题和答案，并报出来；别的题照常。
  const swapped = { ...asset, answerKey: { answers: { ...asset.answerKey.answers, [reading.questions[0].id]: { answer: 'C' } } } }
  const source = deckSourceFromPaper({ asset: swapped, groupId: READING, readingAnalysis })
  const [first, second] = generatePagesOfKind(source, 'question')
  check('答案和讲评不一致：这题只出题目和答案，不出讲反的讲解，并报出来', source.unplaced.some(item => item.includes('第 24 题答案是 C，讲评按 B 讲'))
    && JSON.stringify(revealSteps(first)) === '[["g:answer-bg:1","g:tag-c:1"]]' && !first.slide.elements.some(element => /^(?:excerpt|explain-.)$/u.test(roleOf(element.id)))
    && second.slide.elements.some(element => roleOf(element.id).startsWith('explain-')), JSON.stringify([source.unplaced, revealSteps(first)]))
}
{
  // 卷子没有这题的答案：对不了讲评，不出「谁对谁错」，只出题目和译文，并报出来。
  const { [reading.questions[0].id]: _gone, ...rest } = asset.answerKey.answers
  const source = deckSourceFromPaper({ asset: { ...asset, answerKey: { answers: rest } }, groupId: READING, readingAnalysis })
  const [page] = generatePagesOfKind(source, 'question')
  check('卷子没有答案的题：不出讲解卡和对错标签，译文还在，并报出来', source.unplaced.some(item => item.includes('第 24 题卷子里没有答案')) && page.answerElementIds.length === 0
    && page.slide.elements.some(element => roleOf(element.id) === 'option' && plainText(element).includes('那部戏剧')), JSON.stringify([source.unplaced, page.answerElementIds]))
}
{
  // 选项特别长、没有依据：字一档档缩小，讲解卡不压页脚、不出画布。
  const wordy = clone(reading)
  Object.assign(wordy.questions[0], { evidence: [], correctSpot: null, stemLocate: null })
  wordy.questions[0].options.forEach(option => { option.text = 'This option keeps going with a good many words so that it needs several lines. '.repeat(3).trim(); option.translationZh = '这个选项很长很长，要占好几行才写得下。'.repeat(3) })
  const [page] = generatePagesOfKind(wordy, 'question')
  check('每题一页：没有依据、选项特别长时缩小字号，不压页脚', page.slide.elements.filter(element => element.type === 'text' && roleOf(element.id) !== 'footer').every(element => element.top + element.height <= 519) && questionPageOverlaps(page).length === 0,
    page.slide.elements.filter(element => element.type === 'text').map(element => `${element.id} ${Math.round(element.top + element.height)}`).join(', '))
  // 分节文章用小标题当段落位置：标题长短不一时，流程图各列对齐、不出画布。
  const sectioned = clone(reading)
  sectioned.structure.forEach((row, index) => { if (index % 2) row.place = 'A Rather Long Section Heading In The Text' })
  for (const [label, structure] of [['流程图', sectioned.structure], ['竖排', [...sectioned.structure, ...sectioned.structure.slice(0, 2)]]]) {
    const elements = generatePagesOfKind({ ...sectioned, structure }, 'structure').flatMap(item => item.slide.elements)
    const blocks = elements.filter(element => element.type !== 'line' && !isDecoration(element) && roleOf(element.id) !== 'footer')
    const chips = blocks.filter(element => roleOf(element.id) === 'chip')
    check(`语篇结构（${label}）：段名长短不一，段号块不压下一块`, chips.every(chip => blocks.every(other => other === chip || other.top <= chip.top || other.top >= chip.top + chip.height - 1 || other.left >= chip.left + chip.width - 1 || other.left + other.width <= chip.left + 1)))
    check(`语篇结构（${label}）：段名长短不一也不越过页脚`, blocks.every(element => element.top + element.height <= 519), blocks.map(element => `${element.id} ${Math.round(element.top + element.height)}`).join(', '))
  }
}
{
  // 依据跨几句、段落又长到放不下时：留下的几句要含整条依据。
  const long = clone(reading)
  const filler = Array.from({ length: 30 }, (_, n) => `Filler sentence number ${n} goes on and on to fill the narrow column with words.`).join(' ')
  const quote = 'Right here the answer starts. It goes on in a second sentence. And it ends in a third one.'
  long.paragraphs[0] = { ...long.paragraphs[0], text: `${filler} ${quote} ${filler}`, runs: undefined }
  long.questions[0].evidence = [{ paragraphId: long.paragraphs[0].id, place: long.paragraphs[0].place, quote, start: filler.length + 1, end: filler.length + 1 + quote.length }]
  const shown = generatePagesOfKind(long, 'question')[0].slide.elements.find(element => roleOf(element.id) === 'excerpt').content.replace(/<[^>]*>/gu, '')
  check('每题一页：依据跨三句时，三句都在，前面的句子省略', shown.includes('answer starts') && shown.includes('ends in a third one') && /^第 1 段\s*…/u.test(shown), shown.slice(0, 300))
  // 依据长到最小的字也摆不下：只出题目和答案，不抛错（抛了整份课件都生成不出来）。
  const huge = clone(long)
  huge.paragraphs[0].text = Array.from({ length: 12 }, () => filler).join(' ')
  huge.questions[0].evidence = [{ paragraphId: huge.paragraphs[0].id, place: huge.paragraphs[0].place, quote: huge.paragraphs[0].text, start: 0, end: huge.paragraphs[0].text.length }]
  const [page] = generatePagesOfKind(huge, 'question')
  check('每题一页：依据长到一页放不下时只出题目和答案，不抛错', !page.slide.elements.some(element => roleOf(element.id) === 'excerpt') && page.slide.elements.some(element => roleOf(element.id) === 'answer-bg') && questionPageOverlaps(page).length === 0)
}

// 改字让框变高：下面的内容往下让，不压字（标题、题干、原文、选项都一样）。
{
  const flowAfterResize = (elements, id, height) => reflow(elements, undefined, id, height).elements
  const inkOf = element => { const pad = element.type === 'text' && !element.fill ? DECK_TEXT_PADDING : 0; return { ...element, top: element.top + pad, bottom: element.top + element.height - pad } }
  const blocks = elements => elements.filter(element => (element.type === 'text' || element.type === 'table') && roleOf(element.id) !== 'footer').map(inkOf)
  const covers = (a, b) => a.top < b.bottom - 1 && b.top < a.bottom - 1 && a.left < b.left + b.width - 1 && b.left < a.left + a.width - 1
  const pressed = elements => { const all = blocks(elements); return new Set(all.flatMap((a, i) => all.slice(i + 1).filter(b => covers(a, b)).map(b => `${a.id}|${b.id}`))) }
  const wrong = []
  let tried = 0
  for (const page of [...readingRecipe.pages, ...grammarRecipe.pages, createTextPage()]) {
    const elements = page.slide.elements
    const before = pressed(elements)
    for (const target of elements.filter(element => element.type === 'text' && roleOf(element.id) !== 'footer')) {
      for (const lines of [1, 2, 3]) {
        tried += 1
        const after = flowAfterResize(elements, target.id, target.height + lines * 30)
        const at = `${page.kind} ${target.id} +${lines}`
        for (const pair of pressed(after)) if (!before.has(pair)) wrong.push(`${at} 压住 ${pair}`)
        for (const role of ['footer', 'bar']) if (after.find(element => roleOf(element.id) === role)?.top !== elements.find(element => roleOf(element.id) === role)?.top) wrong.push(`${at} 动了 ${role}`)
      }
      if (JSON.stringify(flowAfterResize(elements, target.id, target.height)) !== JSON.stringify(elements)) wrong.push(`${page.kind} ${target.id} 高度没变却动了`)
    }
  }
  check('改字变高：每种页的每个文本框长一到三行，都不压住别的字', tried > 100 && wrong.length === 0, `${tried} 次，${wrong.length} 处：${wrong.slice(0, 8).join('；')}`)
  const elements = readingRecipe.pages.find(page => page.kind === 'question').slide.elements
  const arrowAt = list => { const arrow = list.find(element => roleOf(element.id).startsWith('arrow-')); return [arrow.top + arrow.start[1], arrow.top + arrow.end[1], arrow.cubic[0][1] === arrow.start[1], arrow.cubic[1][1] === arrow.end[1]] }
  const note = { id: 'u:note', type: 'text', left: 700, top: 300, width: 120, height: 40, content: '' }
  const grown = flowAfterResize([...elements, note], 'g:excerpt:1', elements.find(element => element.id === 'g:excerpt:1').height + 60)
  const topOf = (list, id) => list.find(element => element.id === id).top
  check('改字变高：原文白底跟着长高，箭头指向原文的一头不动、另一头跟着选项走', grown.find(element => roleOf(element.id) === 'excerpt-bg').height === elements.find(element => roleOf(element.id) === 'excerpt-bg').height + 60
    && arrowAt(grown)[1] === arrowAt(elements)[1] && arrowAt(grown)[0] > arrowAt(elements)[0] && arrowAt(grown)[2] && arrowAt(grown)[3], JSON.stringify([arrowAt(elements), arrowAt(grown)]))
  const tagTop = (list, role) => list.find(element => roleOf(element.id) === role).top
  const optionA = elements.find(element => element.id === 'g:option:1')
  const longerA = flowAfterResize(elements, 'g:option:1', optionA.height + 28)
  check('改字变高：选项多一行，右下角的错因标签跟着最后一行走，旁边选项的不动', tagTop(longerA, 'tag-a') === tagTop(elements, 'tag-a') + 28 && tagTop(longerA, 'tag-b') === tagTop(elements, 'tag-b'))
  // 旁边的选项更高：改矮的那个，高的没动，它的标签也不动。
  const uneven = elements.map(element => element.id === 'g:option:2' ? { ...element, height: element.height + 28 } : roleOf(element.id) === 'tag-b' ? { ...element, top: element.top + 28 } : element)
  check('改字变高：旁边的选项更高时，它的错因标签不动', tagTop(flowAfterResize(uneven, 'g:option:1', optionA.height + 28), 'tag-b') === tagTop(uneven, 'tag-b'))
  const curve = { id: 'u:curve', type: 'line', left: 100, top: 300, width: 2, start: [0, 0], end: [200, 20], cubic: [[60, 90], [140, -60]] }
  const curved = flowAfterResize([...elements, curve], 'g:excerpt:1', elements.find(element => element.id === 'g:excerpt:1').height + 60).find(element => element.id === 'u:curve')
  check('改字变高：老师画的曲线整条往下挪，弯度不变', curved.top > curve.top && JSON.stringify([curved.start, curved.end, curved.cubic]) === JSON.stringify([curve.start, curve.end, curve.cubic]))
  // 题干变高、再改选项、再把题干删回去：选项以外的都回到原处；选项也删回去就和原来一模一样。
  const stem = elements.find(element => element.id === 'g:stem:1')
  let state = reflow(elements, undefined, 'g:stem:1', stem.height + 60)
  state = reflow(state.elements, state.rest, 'g:option:1', optionA.height + 28)
  state = reflow(state.elements, state.rest, 'g:stem:1', stem.height)
  const optionBack = topOf(state.elements, 'g:option:1') === optionA.top
  state = reflow(state.elements, state.rest, 'g:option:1', optionA.height)
  check('改字变高：中间改过别的框，删回去仍回到原处', optionBack && JSON.stringify(state.elements) === JSON.stringify(elements) && Object.keys(state.rest).length === 0)
  check('改字变高：老师自己加的框跟着往下走，但它变高时不推生成的内容', topOf(grown, 'u:note') > note.top
    && flowAfterResize([...elements, note], 'u:note', 200).every(element => element.id === 'u:note' || elements.includes(element)))
}

// 选项是图的题（BUB-725）：出图，不抛错；没有图时写「见原卷」。
{
  const figureOptionAsset = clone(asset)
  const questionId = figureOptionAsset.content.groups[READING].questionIds[0]
  figureOptionAsset.content.questions[questionId].options = figureOptionAsset.content.questions[questionId].options.map(({ label }) => ({ label }))
  const artifact = { mimeType: 'image/png', encodedBytes: QR_IMAGE.split(',')[1], pixelWidth: 532, pixelHeight: 414 }
  const groupWith = mediaArtifact => ({ blocks: [], questions: [{ questionId, options: ['A', 'B', 'C', 'D'].map(label => ({ label, figure: { mediaId: `media-${label}`, mediaArtifact } })) }] })
  const sourceWith = canonicalGroup => deckSourceFromPaper({ asset: figureOptionAsset, groupId: READING, readingAnalysis, canonicalGroup })
  const withFigures = sourceWith(groupWith(artifact))
  const recipe = generateDeckRecipe(withFigures, deckPageKindOptions(withFigures).map(option => option.kind))
  checkRecipe('图选项', recipe, { expectKinds: ['question', 'distractor'] })
  const page = recipe.pages.find(item => item.kind === 'question')
  const images = page.slide.elements.filter(element => element.type === 'image')
  check('图选项：四张图按原比例，同一个缩放', images.length === 4 && images.every(image => Math.abs(image.width / image.height - 532 / 414) < 0.01 && image.width >= 120), JSON.stringify(images.map(image => [image.width, image.height])))
  const imagesOf = (width, height) => {
    const source = deckSourceFromPaper({ asset: figureOptionAsset, groupId: READING, canonicalGroup: groupWith({ ...artifact, pixelWidth: width, pixelHeight: height }) })
    const pageElements = generatePagesOfKind(source, 'question')[0].slide.elements
    return { images: pageElements.filter(element => element.type === 'image'), bottom: Math.max(...pageElements.filter(element => !isDecoration(element)).map(element => element.top + element.height)) }
  }
  const [wide, tall] = [imagesOf(470, 154), imagesOf(250, 590)]
  check('图选项：没讲评时整宽一栏，宽图排两行、高图排一行，都尽量大', new Set(wide.images.map(image => image.top)).size === 2 && wide.images[0].width > 240
    && new Set(tall.images.map(image => image.top)).size === 1 && tall.images[0].height > 200 && wide.bottom <= DECK_CANVAS.height && tall.bottom <= DECK_CANVAS.height,
  JSON.stringify([wide, tall]))
  const noFigures = sourceWith(null)
  const badType = sourceWith(groupWith({ ...artifact, mimeType: 'image/webp' }))
  check('图选项：取不到图、图的格式 PPT 不认时写「〔图：见原卷〕」，不抛错', [noFigures, badType].every(source => source.questions[0].options.every(option => option.text === '〔图：见原卷〕' && !option.figure)))
  check('图选项：指纹跟着图走，文字选项的指纹不变', withFigures.questions[0].fingerprint !== noFigures.questions[0].fingerprint
    && withFigures.questions[1].fingerprint === reading.questions[1].fingerprint)
}

const noAnalysis = deckSourceFromPaper({ asset, groupId: GRAMMAR, grammarFillAnalysis: { schemaVersion: 'grammar-fill-analysis-v9' } })
check('讲评版本不认识时当作没有讲评，不抛错，仍出空和答案', noAnalysis && noAnalysis.blanks.length === 10 && noAnalysis.blanks.every(blank => blank.note === null)
  && deckPageKindOptions(noAnalysis).some(option => option.kind === 'grammar'))
const noReading = deckSourceFromPaper({ asset, groupId: READING })
check('阅读没有讲评时：没有结构、干扰项、依据，问题页只出答案', noReading.structure.length === 0
  && !deckPageKindOptions(noReading).some(option => option.kind === 'structure' || option.kind === 'distractor' || option.kind === 'qr')
  && generatePagesOfKind(noReading, 'question').every(page => page.answerElementIds.length === 2 && revealSteps(page).length === 1 && page.answerElementIds.every(id => /^(?:answer-bg|tag-[a-d])$/u.test(roleOf(id)))))
check('题组内容指纹稳定、内容变了就变', sourceOf(READING).fingerprint === reading.fingerprint
  && deckSourceFromPaper({ asset: { ...asset, answerKey: { answers: { ...asset.answerKey.answers, 'q-zj-2024-jan-024': { answer: 'C' } } } }, groupId: READING, readingAnalysis }).fingerprint !== reading.fingerprint)

const original = readingRecipe.pages.find(page => page.kind === 'question')
const regenerated = regenerateDeckPage(reading, { ...original, slide: { ...original.slide, elements: [] } })
check('重新生成这一页：保留页 id，内容恢复', regenerated.id === original.id && regenerated.slide.id === original.id
  && JSON.stringify(regenerated.slide.elements) === JSON.stringify(original.slide.elements))
check('自己加的页不能重新生成', regenerateDeckPage(reading, createTextPage()) === null && createBlankPage().slide.elements.length === 0)

// —— 3. 配方校验 ——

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
deletedPage.slide.elements = deletedPage.slide.elements.filter(element => element.id !== 'g:answer-bg:2')
check('配方校验：老师删了答案底色不算坏，这一步只剩标签', validateDeckRecipe(deletedAnswer).ok && revealSteps(deletedPage)[1].join() === 'g:tag-a:2,g:tag-b:2,g:tag-c:2,g:tag-d:2,g:focus:2')
const tooMany = clone(readingRecipe)
tooMany.pages = Array.from({ length: 81 }, (_, index) => ({ ...clone(readingRecipe.pages[1]), id: `p:${index}` }))
const tooBig = clone(readingRecipe)
tooBig.pages[0].notes = 'x'.repeat(DECK_LIMITS.maxBytes)
check('配方校验：超过页数、大小上限给一句人话', /80 页/u.test(validateDeckRecipe(tooMany).message ?? '') && /太大/u.test(validateDeckRecipe(tooBig).message ?? ''))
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
  check(`导出 ${label}：页数对、没有警告`, slides.length === recipe.pages.length && result.pages === recipe.pages.length && warnings.length === 0 && result.shownAnswers === 0, warnings.join('; '))
  const notes = names.filter(name => /^ppt\/notesSlides\/notesSlide\d+\.xml$/u.test(name))
  check(`导出 ${label}：每页有备注`, notes.length === recipe.pages.length)
  check(`导出 ${label}：文本框自动换行（wrap="square"），没有硬换行`, slides.every(xml => !/wrap="none"/u.test(xml) && !/<a:br\b/u.test(xml) && /wrap="square"/u.test(xml)))
  const withAnswers = recipe.pages.map((page, index) => [page, slides[index]]).filter(([page]) => page.answerElementIds.length)
  check(`导出 ${label}：有答案的页带点击出现，点击数等于步数`, withAnswers.every(([page, xml]) => /<p:timing>/u.test(xml)
    && (xml.match(/nodeType="clickEffect"/gu)?.length ?? 0) === revealSteps(page).length)
    && recipe.pages.map((page, index) => [page, slides[index]]).filter(([page]) => !page.answerElementIds.length).every(([, xml]) => !/<p:timing>/u.test(xml)))
  if (label === '阅读 B') {
    const xml = slides[recipe.pages.indexOf(questionPage)]
    const transient = questionPage.answerElementIds.filter(isTransientRevealId).filter(id => parseGeneratedElementId(id).index < revealSteps(questionPage).length)
    check('导出阅读 B：讲解卡、箭头讲到下一项时退出（最后一项留着）', transient.length > 0 && xml.match(/presetClass="exit"/gu)?.length === transient.length, `${xml.match(/presetClass="exit"/gu)?.length} / ${transient.length}`)
    const shapeOf = words => xml.match(/<p:sp>[\s\S]*?<\/p:sp>/gu).find(shape => shape.includes(words))
    check('导出阅读 B：原文、题干、选项用固定行距（标色块才对得上字），讲解卡不动', [shapeOf('I spread some throws'), shapeOf('<a:t>24. </a:t>'), shapeOf('<a:t>The play.</a:t>')]
      .every(shape => shape && !/<a:lnSpc><a:spcPct/u.test(shape) && /<a:lnSpc><a:spcPts/u.test(shape)) && /<a:lnSpc><a:spcPct/u.test(shapeOf('<a:t>✓ B') ?? ''))
  }
  const paragraphs = slides.flatMap(xml => xml.match(/<a:p>[\s\S]*?<\/a:p>/gu) ?? [])
  check(`导出 ${label}：每段最多一个段落属性 <a:pPr>，且在段首（导出器原样每个 run 一个）`, paragraphs.length > 0
    && paragraphs.every(paragraph => (paragraph.match(/<a:pPr\b/gu)?.length ?? 0) <= 1 && (!/<a:pPr\b/u.test(paragraph) || /^<a:p><a:pPr\b/u.test(paragraph))),
    paragraphs.find(paragraph => (paragraph.match(/<a:pPr\b/gu)?.length ?? 0) > 1)?.slice(0, 200))
  check(`导出 ${label}：DEFLATE 打包`, Object.values(zip.files).filter(file => !file.dir).every(file => file._data?.compression?.magic === '\b\u0000') && result.bytes < 200 * 1024, `${result.bytes} 字节`)
  if (label === '语法填空') {
    check('导出语法填空：空位是带下划线的可编辑文字（a:t 里是空格，u="sng"）', slides.filter((_, index) => recipe.pages[index].kind === 'grammar')
      .every(xml => /<a:rPr[^>]*u="sng"[^>]*>[\s\S]*?<a:t>[\u00a0 ]{6,}<\/a:t>/u.test(xml)))
  }
}
{
  // 页面尺寸：默认宽屏 13.333 × 7.5 英寸（PowerPoint、WPS 新建演示的默认），standard 是导出器原样 10 × 5.625。
  const sizeOf = async size => {
    const result = await exportDeckPptx({ ...readingRecipe, pages: [questionPage] }, deps, size ? { size } : {})
    const { zip, slides } = await unzip(result.data)
    const presentation = await zip.file('ppt/presentation.xml').async('string')
    const answer = questionPage.slide.elements.find(element => roleOf(element.id) === 'answer-bg')
    return { sldSz: /<p:sldSz[^>]*>/u.exec(presentation)[0], xml: slides[0], answer }
  }
  const wide = await sizeOf()
  const standard = await sizeOf('standard')
  const hasOff = ({ xml, answer }, unit) => xml.includes(`<a:off x="${Math.round(answer.left * unit)}" y="${Math.round(answer.top * unit)}"/>`)
  check('导出页面尺寸：默认宽屏 13.333 × 7.5 英寸，元素按比例放大，点击出现照样对上；standard 是 10 × 5.625',
    wide.sldSz === '<p:sldSz cx="12192000" cy="6858000"/>' && hasOff(wide, 12192) && /<p:timing>/u.test(wide.xml)
    && /cx="9144000" cy="5143500"/u.test(standard.sldSz) && hasOff(standard, 9144) && /<p:timing>/u.test(standard.xml), `${wide.sldSz} ${standard.sldSz}`)
}
const hidden = await exportDeckPptx(readingRecipe, deps, { answers: 'hidden' })
const shown = await exportDeckPptx(readingRecipe, deps, { answers: 'shown' })
check('导出学生版去掉答案、显示版没有动画', (await unzip(hidden.data)).slides.every((xml, index) => !/<p:timing>/u.test(xml) && (readingRecipe.pages[index].kind !== 'question' || !/<a:t>✓ ?<\/a:t>/u.test(xml)))
  && (await unzip(shown.data)).slides.some(xml => /<a:t>✓ ?<\/a:t>/u.test(xml))
  && (await unzip(shown.data)).slides.every(xml => !/<p:timing>/u.test(xml)))
check('导出显示版：每题一页只留一张讲解卡（放映最后一步的样子），四张不叠在一起', (await unzip(shown.data)).slides.filter((_, index) => readingRecipe.pages[index].kind === 'question')
  .every(xml => (xml.match(/<a:t>\S [ABCD] ?<\/a:t>/gu) ?? []).length === 1))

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
  return { warnings, steps: targets.map(step => step.map(textOf)), shapes, xml, shownAnswers: result.shownAnswers }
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
check('对形状：一个元素导出成两个形状（带链接）→ 直接显示并报警告，shownAnswers 记 1', reveal.warnings.length === 1 && reveal.shownAnswers === 1 && /2 个形状/u.test(reveal.warnings[0]) && !/<p:timing>/u.test(reveal.xml))
const mismatch = matchRevealShapes([{ id: '2', x: 0, y: 0, cx: 1, cy: 1 }], [box('g:answer:1', 400, 50), box('g:title:1', 50, 50)], [['g:answer:1']])
const wrongPlace = matchRevealShapes([{ id: '2', x: 0, y: 0, cx: 1, cy: 1 }], [box('g:answer:1', 400, 50)], [['g:answer:1']])
const unknownType = matchRevealShapes([], [{ id: 'g:answer:1', type: 'chart', left: 0, top: 0, width: 1, height: 1 }], [['g:answer:1']])
check('对形状：形状数对不上、几何对不上、认不出的元素类型 → 一律直接显示', mismatch.groups.length === 0 && mismatch.shown.length === 1
  && wrongPlace.groups.length === 0 && /位置/u.test(wrongPlace.shown[0]?.reason) && unknownType.groups.length === 0 && unknownType.shown.length === 1)
const plain = await addClickReveal(await exportPptx([normalizeSlide(readingRecipe.pages[0].slide)], {}), [{ elements: readingRecipe.pages[0].slide.elements, steps: [] }], JSZip)
check('补丁：没有答案的 pptx 只重新打包', (await unzip(plain)).slides.every(xml => !/<p:timing>/u.test(xml)))

console.log(`\n${passed} passed, ${failed} failed`)
if (failed) process.exit(1)
