#!/usr/bin/env node
// verify-unused-css.mjs：样式表里不许留没人用的 class（BUB-670）。
//
// 起因：页面改版时删了组件、没删样式，2026-12-23 清出约 3,600 行没人用的样式，App.css 占一半多。
// 类名不进类型系统，留着也没有别的检查会报。
//
// 做法：用 TypeScript 语法树收齐 app、shared、server 源码里的字符串（server 也拼卷面 HTML），再逐条看样式表的选择器。
//   选择器要用到的 class 只要有一个从没在字符串里出现过，这条选择器就不可能命中，报出来。
//   `前缀-${x}`、`${x}-后缀` 拼出来的按前缀、后缀算有人用（见 addText 里的限定）。
//   :not(...) 里的不算；:is()/:where()/:has() 里只死一项也报，把那一项删掉就行（:is() 里删项前先看权重会不会变）。
//
// 报了怎么办：真没人用就删掉样式；是别处生成的 class（第三方库、存下来的 HTML），加进 KEEP 并写理由。
//
// 也查用了没定义的变量：var(--x) 没有后备值、--x 又没人定义，整条声明就作废，页面照常、只是间距或字体没了
//   （2026-12-29 --eqb-space-6 让词汇报告六处间距全没生效）。变量名拼错、档位不存在都会报；真要「没有就算了」写后备值。
//
// 顺带查 App.css：它只能是一份 @import 清单（次序就是层叠次序），写了规则就报，免得又长回一个大文件。
//
// 用法：node scripts/verify-unused-css.mjs [--json 文件]   （--json 另存明细，方便批量清理）
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadPostcss, requireFromApp } from './component-inventory/lib.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const postcss = loadPostcss()
const ts = requireFromApp('typescript')

/** 源码字符串里找不到、但确实会出现在页面上的 class：[class 或正则, 理由] */
const KEEP = [
  ['eqb-measure', '共用构件 PageColumn 写明给长文用的限宽类（DESIGN.md「版心」），现在各页直接用变量 --eqb-measure'],
  ['canonical-paper-mock-name', 'paperLayout.css 服务器打印也读，verify-student-product-pdf 拿它量旧卷头字号'],
  ['ps-option-bank-label', '同在 paperLayout.css，和 .canonical-option-bank-label 写在一个 :is() 里，不动打印共用的样式'],
]

// ---------- 源码里出现过的词 ----------
/** 字符串在 a + b 里站哪边；a + 'x' + b 解析成 (a + 'x') + b，所以要往上看一层。 */
function plusSide(node) {
  const sides = []
  for (let child = node, parent = node.parent; parent && ts.isBinaryExpression(parent)
    && parent.operatorToken.kind === ts.SyntaxKind.PlusToken; child = parent, parent = parent.parent) {
    if (parent.left === child) return [...sides, 'left']
    sides.push('right')
  }
  return sides
}

export function collectSourceWords(files) {
  const words = new Set()
  const prefixes = new Set()
  const suffixes = new Set()
  // 单段前缀（paper-${id}）和后缀（${id}-label）多半是在拼编号，只有写在 class 里才算；两段以上的前缀在哪都算。
  const addText = (text, { opensDynamic = false, closesDynamic = false, inClass = false } = {}) => {
    for (const match of text.matchAll(/[A-Za-z_][\w-]*/g)) words.add(match[0])
    if (opensDynamic) {
      const prefix = /([A-Za-z_][\w-]*[-_])$/.exec(text)?.[1]
      if (prefix && (inClass || /[-_]\w/.test(prefix))) prefixes.add(prefix)
    }
    if (closesDynamic && inClass) {
      const suffix = /^([-_][\w-]*\w)/.exec(text)?.[1]
      if (suffix) suffixes.add(suffix)
    }
  }
  for (const [name, text] of files) {
    if (name.endsWith('.html')) { addText(text); continue }
    const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true,
      name.endsWith('.tsx') || name.endsWith('.jsx') ? ts.ScriptKind.TSX : name.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JS)
    const visit = (node, inClass) => {
      if (ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node) || ts.isFunctionDeclaration(node)) {
        if (/class|cls/i.test(node.name?.getText(source) ?? '')) inClass = true
      } else if (ts.isCallExpression(node) && /classList\.\w+$|^(cx|clsx|classNames?)$/.test(node.expression.getText(source))) inClass = true
      if (ts.isJsxAttribute(node)) inClass = /class(name)?$/i.test(node.name.getText(source))
      else if (ts.isTemplateExpression(node)) inClass ||= /\bclass(name)?=["'\\]/i.test(node.getText(source))
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
        if (node.moduleSpecifier) return
      }
      if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
        // 'prefix-' + x、x + '-suffix' 也按拼接算。
        const plus = plusSide(node)
        addText(node.text, { opensDynamic: plus.includes('left'), closesDynamic: plus.includes('right'), inClass })
      } else if (node.kind === ts.SyntaxKind.TemplateHead) addText(node.text, { opensDynamic: true, inClass })
      else if (node.kind === ts.SyntaxKind.TemplateMiddle) addText(node.text, { opensDynamic: true, closesDynamic: true, inClass })
      else if (node.kind === ts.SyntaxKind.TemplateTail) addText(node.text, { closesDynamic: true, inClass })
      else if ((ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) && ts.isIdentifier(node.name)) words.add(node.name.text)
      ts.forEachChild(node, (child) => visit(child, inClass))
    }
    visit(source, false)
  }
  const prefixList = [...prefixes].filter((prefix) => prefix.length >= 3)
  const suffixList = [...suffixes].filter((suffix) => suffix.length >= 5)
  return (name) => words.has(name) || prefixList.some((prefix) => name !== prefix && name.startsWith(prefix))
    || suffixList.some((suffix) => name !== suffix && name.endsWith(suffix))
}

// ---------- 选择器 ----------
const splitTop = (text) => postcss.list.comma(text)

/** 选择器里（:not 除外）有没人用的 class 时返回它，否则返回 null。:is(.a, .b) 里只死一项也报，那一项单独删。 */
export function deadClassOf(selector, isUsed) {
  let flat = ''
  const groups = []
  for (let i = 0; i < selector.length; i += 1) {
    if (selector[i] === '\\') { flat += selector.slice(i, i + 2); i += 1; continue }
    if (selector[i] === '[') { const end = selector.indexOf(']', i); if (end < 0) return null; i = end; continue }
    if (selector[i] !== '(') { flat += selector[i]; continue }
    let depth = 1
    let end = i + 1
    while (end < selector.length && depth) { if (selector[end] === '(') depth += 1; else if (selector[end] === ')') depth -= 1; end += 1 }
    const pseudo = /:([\w-]+)$/.exec(flat)?.[1]
    if (['is', 'where', 'has'].includes(pseudo)) groups.push(selector.slice(i + 1, end - 1))
    i = end - 1
  }
  for (const match of flat.matchAll(/\.(-?[A-Za-z_][\w-]*)/g)) if (!isUsed(match[1])) return match[1]
  for (const part of groups.flatMap(splitTop)) {
    const dead = deadClassOf(part, isUsed)
    if (dead) return dead
  }
  return null
}

export function findDeadSelectors(css, isUsed) {
  const found = []
  postcss.parse(css).walkRules((rule) => {
    if (rule.parent.type === 'atrule' && /keyframes$/.test(rule.parent.name)) return
    const dead = rule.selectors.map((selector) => [selector.replace(/\s+/g, ' '), deadClassOf(selector, isUsed)]).filter(([, name]) => name)
    if (dead.length) {
      found.push({ line: rule.source.start.line, lines: rule.source.end.line - rule.source.start.line + 1,
        whole: dead.length === rule.selectors.length, selectors: dead })
    }
  })
  return found
}

/** 源码里定义过的 CSS 变量：样式声明、对象键 '--x':、setProperty('--x')、@property；`--前缀-${x}` 按前缀算。 */
export function collectDefinedVars(texts) {
  const names = new Set()
  const prefixes = new Set()
  for (const text of texts) {
    for (const match of text.matchAll(/(--[A-Za-z][\w-]*)['"`]?\]?(?:\s+as\s+\w+\]?)?\s*:/g)) names.add(match[1])
    for (const match of text.matchAll(/(?:setProperty\(\s*['"`]|@property\s+)(--[A-Za-z][\w-]*)/g)) names.add(match[1])
    for (const match of text.matchAll(/(--[A-Za-z][\w-]*-)\$\{/g)) prefixes.add(match[1])
  }
  return (name) => names.has(name) || [...prefixes].some((prefix) => name.startsWith(prefix))
}

export function findUndefinedVars(css, isDefined) {
  const found = []
  postcss.parse(css).walkDecls((decl) => {
    for (const match of decl.value.matchAll(/var\(\s*(--[\w-]+)\s*\)/g)) {
      if (!isDefined(match[1])) found.push({ line: decl.source.start.line, prop: decl.prop, name: match[1] })
    }
  })
  return found
}

function main() {
  const git = (...patterns) => execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--deduplicate', '--', ...patterns],
    { cwd: rootDir, encoding: 'utf8', maxBuffer: 1 << 28 }).trim().split('\n').filter(Boolean)
  const read = (file) => { try { return readFileSync(path.join(rootDir, file), 'utf8') } catch { return null } }
  const sources = git('app/src', 'app/index.html', 'shared', 'server')
    .filter((file) => /\.(tsx?|jsx?|mjs|cjs|html)$/.test(file) && !/\.d\.ts$|\.test\.|(^|\/)(node_modules|dist|fixtures|__tests__)\//.test(file))
    .map((file) => [file, read(file)]).filter(([, text]) => text !== null)
  const inSource = collectSourceWords(sources)
  const usedKeeps = new Set()
  const isUsed = (name) => {
    if (inSource(name)) return true
    const keep = KEEP.find(([pattern]) => (typeof pattern === 'string' ? pattern === name : pattern.test(name)))
    if (keep) usedKeeps.add(keep)
    return Boolean(keep)
  }

  // 自检：写法变了、收不到字符串时，不能悄悄全放行或全报。
  const sample = collectSourceWords([['a.tsx', "const a = <i className={`row tone-${t} ${on ? 'is-on' : ''} ${k}-label`} />; const b = `paper-${id}` + `${id}-page` + ('eqb-mark-' + n) + n.startsWith('gone-') // old-one"]])
  const expect = { row: true, 'tone-red': true, 'is-on': true, 'big-label': true, 'eqb-mark-red': true, 'paper-red': false, 'big-page': false, 'gone-red': false, 'old-one': false }
  for (const [name, want] of Object.entries(expect)) if (sample(name) !== want) throw new Error(`自检失败：${name} 应为 ${want}`)
  const dead = (selector) => deadClassOf(selector, sample)
  if (dead('.row:not(.gone) > .is-on') || dead('.row:is(.tone-a, .is-on)') || dead('.row:is(.gone, .is-on)') !== 'gone' || dead('.row:not(:is(.a, .b), .c)')
    || dead('.row .gone') !== 'gone' || dead('.row:has(> .gone)') !== 'gone') throw new Error('自检失败：选择器判断不对')

  const defined = collectDefinedVars([':root { --a: 1px }', "style={{ '--b': x, ['--c' as string]: y }}; el.style.setProperty('--d', z); `--tone-${k}`"])
  const missing = findUndefinedVars('.x { gap: var(--a) var(--gone); color: var(--b); width: var(--c); top: var(--d); left: var(--tone-red); right: var(--gone, 0) }', defined)
  if (missing.length !== 1 || missing[0].name !== '--gone' || missing[0].prop !== 'gap') throw new Error('自检失败：变量判断不对')

  const styles = git('app/src/*.css', 'shared/*.css').map((file) => [file, read(file)]).filter(([, css]) => css !== null)
  const isDefined = collectDefinedVars([...styles, ...sources].map(([, text]) => text))
  const undefinedVars = styles.flatMap(([file, css]) => findUndefinedVars(css, isDefined).map((item) => ({ file, ...item })))
  for (const item of undefinedVars) console.log(`FAIL ${item.file}:${item.line} ${item.prop} 用了没定义的变量 ${item.name}，这一条整条不生效`)
  if (undefinedVars.length) process.exitCode = 1

  const report = []
  for (const [file, css] of styles) {
    for (const item of findDeadSelectors(css, isUsed)) report.push({ file, ...item })
  }
  const appCssRules = postcss.parse(read('app/src/App.css') ?? '').nodes.filter((node) => node.type !== 'comment' && node.name !== 'import')
  for (const node of appCssRules) console.log(`FAIL app/src/App.css:${node.source.start.line} 这里只放 @import，规则写到组件旁边的样式文件里`)

  const jsonAt = process.argv.indexOf('--json')
  if (jsonAt > 0) writeFileSync(process.argv[jsonAt + 1], JSON.stringify(report, null, 1))

  for (const item of report.slice(0, 60)) {
    console.log(`FAIL ${item.file}:${item.line} ${item.selectors.map(([selector, name]) => `「${selector}」里的 .${name} 没人用`).join('；')}`)
  }
  const stale = KEEP.filter((keep) => !usedKeeps.has(keep))
  for (const [pattern] of stale) console.log(`FAIL KEEP 名单里的 ${pattern} 已经不需要，删掉这一条`)
  if (appCssRules.length) process.exitCode = 1
  if (report.length || stale.length) {
    console.log(`\n${report.length} 条规则有没人用的 class。真没人用就删样式；是别处生成的，或者用「单段前缀 + 变量」在 class 属性外面拼的（chip-\${x}），加进 KEEP 并写理由。`)
    process.exitCode = 1
    return
  }
  if (appCssRules.length || undefinedVars.length) return
  console.log(`PASS 样式表里没有没人用的 class，也没有没定义的变量（看了 ${sources.length} 个源码文件，名单 ${KEEP.length} 条）`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
