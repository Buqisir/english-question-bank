#!/usr/bin/env node
// verify-solid-button-hover.mjs：鼠标指着实心键（主键、「答对」「答错」）时，底色不许被普通键的淡灰悬停底盖掉（BUB-699）。
//
// 起因：页面里常写一条管所有键的 `.页面 button:hover:not(:disabled)`。`:not(:disabled)` 也算一份权重，
// 会盖过主键自己的 `.主键` 甚至 `.主键:hover`，电脑上一指，主键就变成和普通键一样的淡灰。
// 听力进度格（BUB-648）、背词三页（BUB-699）都出过。
//
// 做法：同一个样式文件里，拿「只写 button、没写 class」的悬停底，和涂了实心底的键比权重和先后。
// 普通悬停赢了，这个键又没有赢过它的悬停底，就报。外层对不上的、跨文件的、带 class 的普通键不查。
// 实心键自己没写 class 时（`.推荐 button`），只有盖它的是普通键那种淡灰（state-hover）才报，免得把它自己的悬停色也算进来。
//
// 报了怎么办：普通悬停写成 `button:hover:where(:not(:disabled))`（:where 不加权重），主键另写自己的悬停色。
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadPostcss } from './component-inventory/lib.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const postcss = loadPostcss()
const SOLID = /^var\(--(?:eqb-color-(?:accent-fill|action|danger|danger-soft)|action|coral-soft)\s*(?:,[^)]*)?\)$/
const GREY = /^var\(--eqb-color-state-hover\b/

/** 从 open（左括号的位置）找到配对的右括号后面一位。 */
function closing(text, open) {
  let depth = 0
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1
    else if (text[i] === ')' && (depth -= 1) === 0) return i + 1
  }
  return text.length
}

/** :is(a, b) 拆成两条：权重按写法算（取最重的那项），见 weightOf，所以先算权重再拆。 */
function expand(selector) {
  const at = selector.indexOf(':is(')
  if (at < 0) return [selector]
  const end = closing(selector, at + 3)
  return postcss.list.comma(selector.slice(at + 4, end - 1)).flatMap((part) => expand(selector.slice(0, at) + part + selector.slice(end)))
}

const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

export function weightOf(selector) {
  const weight = [0, 0, 0]
  const add = (other) => other.forEach((value, i) => { weight[i] += value })
  let rest = selector
  while (rest) {
    const group = /^:(where|is|not|has)(?=\()/.exec(rest)
    if (group) {
      const end = closing(rest, group[0].length)
      if (group[1] !== 'where') add(postcss.list.comma(rest.slice(group[0].length + 1, end - 1)).map(weightOf).sort(compare).at(-1))
      rest = rest.slice(end)
      continue
    }
    const token = /^(?:(#[\w-]+)|(\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+(?:\([^)]*\))?)|(::[\w-]+|[a-z][\w-]*))/i.exec(rest)
    if (token) add([token[1] ? 1 : 0, token[2] ? 1 : 0, token[3] ? 1 : 0])
    rest = rest.slice(token ? token[0].length : 1)
  }
  return weight
}

/** 最后一段（被涂底的那个元素）的标签、class、是不是悬停。:not、:where 里的不算。 */
function subjectOf(selector) {
  let flat = ''
  for (let i = 0; i < selector.length; i += 1) {
    const group = /^:(?:not|where|has)(?=\()/.exec(selector.slice(i))
    if (group) { i = closing(selector, i + group[0].length) - 1; continue }
    flat += selector[i]
  }
  const parts = flat.trim().split(/[\s>+~]+/)
  const last = parts.at(-1)
  return { scope: parts.slice(0, -1).join(' ').match(/\.[\w-]+/g) ?? [], tag: /^[a-z][\w-]*/i.exec(last)?.[0] ?? null, marks: last.match(/\.[\w-]+|\[[^\]]*\]/g) ?? [], hover: /:hover/.test(last), other: /::|:disabled|:active|:focus/.test(last) }
}

/** 普通悬停管不管得到这个键：外层 class 相同，或者是它的前缀（.词-page 按 .词 算，.结果 管 .结果-list）。 */
const reaches = (plain, solid) => plain.scope.every((name) => {
  const family = name.replace(/-page$/, '')
  return [...solid.scope, ...solid.marks].some((mark) => mark === name || mark.startsWith(`${family}-`))
})

export function findCoveredButtons(css) {
  const rules = []
  postcss.parse(css).walkRules((rule) => {
    const declared = rule.nodes.findLast((node) => node.type === 'decl' && /^background(?:-color)?$/.test(node.prop))
    if (!declared) return
    const { value: background, important = false } = declared
    for (const written of rule.selectors) {
      const weight = weightOf(written)
      for (const selector of expand(written)) {
        rules.push({ selector: selector.replace(/\s+/g, ' '), weight, background, important, line: rule.source.start.line, order: rules.length, ...subjectOf(selector) })
      }
    }
  })
  const beats = (a, b) => (a.important - b.important || compare(a.weight, b.weight) || a.order - b.order) > 0
  const plainHovers = rules.filter((rule) => rule.hover && rule.tag === 'button' && !rule.marks.length && !rule.other)
  const solids = rules.filter((rule) => !rule.hover && !rule.other && (rule.marks.length || rule.tag) && (!rule.tag || rule.tag === 'button') && SOLID.test(rule.background))
  return solids.flatMap((solid) => {
    const over = plainHovers.find((plain) => reaches(plain, solid) && beats(plain, solid)
      && (solid.marks.length || GREY.test(plain.background))
      && !rules.some((own) => own.hover && !own.other && (solid.marks.length ? own.marks.length : !GREY.test(own.background)) && reaches(own, solid) && own.marks.every((mark) => solid.marks.includes(mark)) && beats(own, plain)))
    return over ? [{ solid, over }] : []
  })
}

function main() {
  // 自检：主键没写悬停、写了但权重低，都要报；改好的写法和别处的键不报。
  const base = '.p button.primary { background: var(--eqb-color-accent-fill) } .p-bar .go { background: var(--eqb-color-action) }'
  const samples = [
    [`.p button:hover:not(:disabled) { background: gray } ${base}`, 2],
    [`.other button:hover:not(:disabled) { background: gray } ${base}`, 0],
    [`${base} .p button:hover:not(:disabled) { background: gray } .p-bar .go:hover { background: teal } .p button.primary:hover { background: teal }`, 1],
    [`${base} .p button:hover:where(:not(:disabled)) { background: gray } .p-bar .go:hover { background: teal } .p button.primary:hover { background: teal }`, 0],
    [`${base} .p button:hover:not(:disabled) { background: gray } .q .z button.primary:hover { background: teal } .q .z .go:hover { background: teal }`, 2],
    ['.p button { background: var(--eqb-color-action, #29424d) } .p button:hover { background: var(--eqb-color-state-hover) }', 1],
    ['.p button { background: var(--action) } .p button:hover { background: teal }', 0],
    ['.p button.primary { background: var(--action) !important } .p button:hover:not(:disabled) { background: gray }', 0],
    [`.p button:where(:not(.x)):hover:where(:not(:disabled)) { background: gray } .p button:is(.primary, .go) { background: var(--action) }`, 0],
  ]
  for (const [css, want] of samples) {
    const got = findCoveredButtons(css).length
    if (got !== want) throw new Error(`自检失败：应报 ${want} 处，报了 ${got} 处：${css}`)
  }

  const files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '--deduplicate', '--', 'app/src/*.css'], { cwd: rootDir, encoding: 'utf8' }).trim().split('\n').filter(Boolean)
  let count = 0
  for (const file of files) {
    let css
    try { css = readFileSync(path.join(rootDir, file), 'utf8') } catch { continue } // 工作区里删了、还没提交
    for (const { solid, over } of findCoveredButtons(css)) {
      count += 1
      console.log(`FAIL ${file}:${solid.line} 指着「${solid.selector}」时，实心底被第 ${over.line} 行「${over.selector}」盖掉`)
    }
  }
  if (count) {
    console.log(`\n${count} 处。普通悬停写成 button:hover:where(:not(:disabled))，实心键另写自己的悬停色。`)
    process.exitCode = 1
    return
  }
  console.log(`PASS 实心键悬停时不会被普通键的底色盖掉（看了 ${files.length} 个样式文件）`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
