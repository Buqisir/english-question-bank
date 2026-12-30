#!/usr/bin/env node
// verify-ipa-font.mjs：一条音标从头到尾由同一个字体画（BUB-790）。
//
// 起因：音标用了试卷字体 Termes，它缺 ɪ ʃ ʊ ʒ ɡ ː ˈ 等 13 个符号，浏览器逐字换系统字体，粗细混杂。
// 云端和 Mac 的系统字体不同，看截图不一定看得出来，所以按字体里有哪些字来核。
//
// 查三件事：
//   1. 仓库里所有音标（词典、补充词条、过生词、背词）显示时用到的字符，EQB IPA 都有；本机有通用词典库就一起查。
//   2. 页面里直接印出 ipa / phonetic 的地方，外面那层标了 lang="en-fonipa"（字体靠它生效）。
//   3. 除了 shared-ui/ipa.css，别的样式不给音标另定字体。
// 用法：node scripts/verify-ipa-font.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { extraIpa } from '../server/paper-dictionary/extraEntryCards.mjs'
import { learnerIpa } from '../shared/paper-dictionary/ipa.mjs'
import { loadPostcss, requireFromApp } from './component-inventory/lib.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = file => readFileSync(path.join(root, file), 'utf8')
const problems = []

// 1. 字体和数据
const manifest = JSON.parse(read('app/src/shared-ui/fonts/eqb-ipa.json'))
const digest = createHash('sha256').update(readFileSync(path.join(root, 'app/src/shared-ui/fonts/eqb-ipa.woff2'))).digest('hex')
assert.equal(digest, manifest.sha256, 'eqb-ipa.woff2 和 eqb-ipa.json 对不上：用 scripts/generate-ipa-font.py 一起重出')
const has = new Set(manifest.characters)
const IPA_KEYS = new Set(['ipa', 'phonetic', 'phonetics', 'uk', 'us', 'british', 'american'])
const missing = new Map()
let count = 0
const look = (ipa, file) => {
  count++
  for (const char of ipa) if (!has.has(char)) missing.set(char, missing.get(char) ?? `${file}：${ipa}`)
}
const visit = (value, key, file) => {
  if (Array.isArray(value)) value.forEach(item => visit(item, key, file))
  else if (value && typeof value === 'object') for (const [name, item] of Object.entries(value)) visit(item, name, file)
  else if (typeof value === 'string' && IPA_KEYS.has(key) && /^\s*[/[]/u.test(value) && !/^\/(?:api|assets|audio)\b/u.test(value)) look(value, file)
}
const entriesDir = 'server/paper-dictionary/otter-data/entries'
const json = [
  ...readdirSync(path.join(root, entriesDir)).filter(name => name.endsWith('.json')).map(name => `${entriesDir}/${name}`),
  'server/vocabulary-data/gaokao-frequency-learning-reviewed-v1.json',
  'server/vocabulary-data/wanwei-american-phonetics-v1.json',
  'scripts/word-books/form-ipa.json',
]
for (const file of json) visit(JSON.parse(read(file)), '', file)
const jsonl = 'server/vocabulary-data/word-books/gaokao-core.jsonl'
for (const line of read(jsonl).split('\n')) if (line.trim()) visit(JSON.parse(line), '', jsonl)
// 补充词条存的是 ECDICT 的写法，显示前才换写，要查换写后的。
const extraFile = 'server/paper-dictionary/otter-data/extra-entries.json'
let extra = 0
const visitExtra = value => {
  if (!value || typeof value !== 'object') return
  if (typeof value.phonetic === 'string') {
    const ipa = extraIpa(value.phonetic, value.headword)
    if (ipa) { extra++; look(ipa, extraFile) }
  }
  Object.values(value).forEach(visitExtra)
}
visitExtra(JSON.parse(read(extraFile)))
assert.ok(extra > 5_000, `补充词条只读到 ${extra} 条音标，字段名可能变了`)
// 通用词典库不进仓库，CI 上没有；本机有就查。
const generalFile = 'data/paper-dictionary/eqb-dictionary.sqlite'
if (existsSync(path.join(root, generalFile))) {
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(path.join(root, generalFile), { readOnly: true })
  for (const { ipa } of db.prepare('SELECT DISTINCT ipa FROM pronunciations WHERE ipa IS NOT NULL').all()) look(learnerIpa(ipa), generalFile)
  db.close()
}
assert.ok(count > 20_000, `只读到 ${count} 条音标，数据的字段名可能变了`)
for (const [char, where] of missing) {
  problems.push(`音标字体没有 ${char}（U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}），见 ${where}`)
}

// 2. 页面
const ts = requireFromApp('typescript')
const sources = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--', 'app/src'], { cwd: root, encoding: 'utf8' }).split('\n')
const NAMES = /^(?:ipa|phonetic|phonetics|heard)$/u
const ipaClasses = new Set()
let marked = 0
/** 这个表达式印出来的是不是音标：看它最后取的是哪个字段。 */
function printsIpa(node) {
  if (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)) return printsIpa(node.expression)
  if (ts.isConditionalExpression(node)) return printsIpa(node.whenTrue) || printsIpa(node.whenFalse)
  if (ts.isBinaryExpression(node)) {
    if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return printsIpa(node.right)
    return printsIpa(node.left) || printsIpa(node.right)
  }
  if (ts.isTemplateExpression(node)) return node.templateSpans.some(span => printsIpa(span.expression))
  if (ts.isElementAccessExpression(node)) return printsIpa(node.expression)
  if (ts.isPropertyAccessExpression(node)) return NAMES.test(node.name.text)
  return ts.isIdentifier(node) && /^(?:ipa|(?:\w*P|p)honetics?)$/u.test(node.text)
}
function checkChildren(node, inIpa, source, file) {
  if (inIpa) return
  for (const child of node.children) {
    if (!ts.isJsxExpression(child) || !child.expression || !printsIpa(child.expression)) continue
    const { line } = source.getLineAndCharacterOfPosition(child.getStart(source))
    problems.push(`${file}:${line + 1} 印了音标，外面那层没标 lang="en-fonipa"`)
  }
}
for (const file of sources.filter(name => name.endsWith('.tsx'))) {
  const source = ts.createSourceFile(file, read(file), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const walk = (node, inIpa = false) => {
    if (ts.isJsxFragment(node)) checkChildren(node, inIpa, source, file)
    if (ts.isJsxElement(node)) {
      const attrs = node.openingElement.attributes.properties.filter(ts.isJsxAttribute)
      const value = name => attrs.find(attr => attr.name.getText(source) === name)?.initializer
      const lang = value('lang')
      const isIpa = Boolean(lang && ts.isStringLiteral(lang) && lang.text === 'en-fonipa')
      if (isIpa) {
        marked++
        const classes = value('className')
        if (classes && ts.isStringLiteral(classes)) classes.text.split(/\s+/u).forEach(name => ipaClasses.add(name))
      }
      inIpa = isIpa
      checkChildren(node, inIpa, source, file)
    }
    ts.forEachChild(node, child => walk(child, inIpa))
  }
  walk(source)
}
assert.ok(marked >= 11, `只找到 ${marked} 处 lang="en-fonipa"，原有 11 处；真删了印音标的地方才改这个数`)

// 3. 样式
const postcss = loadPostcss()
for (const file of sources.filter(name => name.endsWith('.css') && name !== 'app/src/shared-ui/ipa.css')) {
  postcss.parse(read(file), { from: file }).walkDecls(/^font(?:-family)?$/u, decl => {
    const selector = decl.parent.selector ?? ''
    const last = selector.split(',').map(part => part.trim().split(/[\s>+~]+/u).at(-1))
    if (/fonipa/u.test(selector) || last.some(part => [...part.matchAll(/\.([\w-]+)/gu)].some(([, name]) => ipaClasses.has(name)))) {
      problems.push(`${file}:${decl.source.start.line} 给音标另定了字体：${selector}`)
    }
  })
}
assert.match(read('app/src/shared-ui/ipa.css'), /\[lang='en-fonipa'\] \{\s*font-family: 'EQB IPA'/u)
assert.match(read('app/src/index.css'), /@import "\.\/shared-ui\/ipa\.css"/u)

if (problems.length) {
  console.error(problems.join('\n'))
  process.exit(1)
}
console.log(`verify-ipa-font：${count} 条音标用到的符号字体都有，页面 ${marked} 处音标都走同一个字体`)
