#!/usr/bin/env node
// verify-undefined-names.mjs：server、shared、scripts 的代码里不许用没定义的名字（BUB-711）。
//
// 起因：两处漏了 import 的函数名在 main 上待了很久。这些目录是 .mjs，没有类型检查；语法检查和加载都不报，
// 代码真走到那一行才出错。
//
// 做法：用 app 里装好的 ESLint 跑 no-undef 这一条规则，注释里的类型写法不会误报，行内的 eslint 注释不起作用。
//   脚本和服务端都有传给浏览器执行的函数，所以浏览器的名字也放行。但 name、status、event、top、parent 这些
//   浏览器全局和普通变量重名，放行了就等于不查，因此小写的只放行 BROWSER_LOWERCASE 里列出的。
//
// 报了怎么办：补 import，或删掉没人用的代码。真是页面里才有的名字，加进 PAGE_NAMES 并写理由。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { requireFromApp } from './component-inventory/lib.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { ESLint } = requireFromApp('eslint')
const globals = requireFromApp('globals')

const BROWSER_LOWERCASE = [
  'document', 'window', 'getComputedStyle', 'matchMedia', 'getSelection', 'indexedDB', 'createImageBitmap',
  'requestAnimationFrame', 'cancelAnimationFrame', 'addEventListener', 'removeEventListener',
  'location', 'history', 'innerWidth', 'innerHeight', 'scrollX', 'scrollY', 'scrollTo', 'scrollBy',
]
/** 文件 → 只在它打开的页面里有的名字和理由 */
const PAGE_NAMES = {
  'scripts/brand/unified-check.mjs': { rasterCrisp: '同一文件先把它挂到页面的 window 上，再在页面里调用' },
}

const browser = Object.keys(globals.browser).filter(name => /^[A-Z]/u.test(name) || BROWSER_LOWERCASE.includes(name))
const eslint = new ESLint({
  cwd: rootDir, overrideConfigFile: true, allowInlineConfig: false, ignore: false,
  overrideConfig: [{
    files: ['**/*.{js,mjs,cjs}'],
    languageOptions: { globals: { ...globals.nodeBuiltin, ...Object.fromEntries(browser.map(name => [name, 'readonly'])) } },
    rules: { 'no-undef': 'error' },
  }],
})
const nameOf = ({ message }) => /^'(.+)' is not defined/u.exec(message)?.[1]

// 先证明这条检查真会报，也不会误报。
const sample = async code => (await eslint.lintText(code, { filePath: path.join(rootDir, 'server/sample.mjs') }))[0].messages.map(nameOf)
assert.deepEqual(await sample('export function save(label) { return clampConfidence(label) }'), ['clampConfidence'])
assert.deepEqual(await sample('/* global missing */ // eslint-disable-line\nmissing()'), ['missing'])
assert.deepEqual(await sample('export const read = () => [name, status, event, top, parent]'), ['name', 'status', 'event', 'top', 'parent'])
assert.deepEqual(await sample('/** @param {Map<string, Group>} map @returns {Group} */\nexport const f = map => typeof absent + document.title + process.pid'), [])

const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--deduplicate', '--', 'server', 'shared', 'scripts'], { cwd: rootDir, encoding: 'utf8', maxBuffer: 1 << 26 })
  .split('\n').filter(file => /\.[cm]?js$/u.test(file) && existsSync(path.join(rootDir, file)))
assert.ok(files.length > 1000, `只找到 ${files.length} 个文件，范围不对`)

const problems = []
const used = new Set()
for (const { filePath, messages } of await eslint.lintFiles(files)) {
  const file = path.relative(rootDir, filePath)
  for (const message of messages) {
    const name = nameOf(message)
    if (name && PAGE_NAMES[file]?.[name]) used.add(`${file} ${name}`)
    else problems.push(`${file}:${message.line} ${name ? `没定义 ${name}` : message.message}`)
  }
}
for (const [file, names] of Object.entries(PAGE_NAMES)) {
  for (const name of Object.keys(names)) if (!used.has(`${file} ${name}`)) problems.push(`PAGE_NAMES 里的 ${file} ${name} 已经用不上，删掉`)
}
if (problems.length) {
  console.error(`FAIL 有 ${problems.length} 处用了没定义的名字（补 import 或删掉没人用的代码）：\n${problems.join('\n')}`)
  process.exit(1)
}
console.log(`PASS ${files.length} 个文件里没有用到没定义的名字`)
