// 新图标出稿检查：一条命令量工艺、找最像的旧图标、按真实大小拼成一张图。流程见 ../new-icon.md。
//   node design/icon-system-v2-2026-11-02/tools/new-icon.mjs <candidates.json> [--out sheet.png]
// candidates.json = {
//   "label": "分析此句",                    // 真实按钮上的字
//   "neighbors": ["translate"],             // 真实界面里挨着它的图标（icons-v3.mjs 的名字）
//   "replaces": "sentence-analysis",        // 换掉哪一枚；新增就不写
//   "candidates": { "<名字>": "<24 网格 SVG 内容>" }
// }
// 工艺（边距、净空、洞）交给 measure-craft.mjs 判；这里再查两件它不管的：个头（G2）和像不像本套另一枚（style.md「不做」）。
// 像不像 = 两枚叠在一起，各有多少墨落在对方 1 单位以内，取调和平均。只提醒，不替人判。
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { all, passage } from '../../icon-system-2026-09-15/icons-v3.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '../../..')
const file = process.argv[2]
if (!file) throw new Error('用法：new-icon.mjs <candidates.json> [--out sheet.png]')
const outAt = process.argv.indexOf('--out')
const out = outAt === -1 ? file.replace(/\.json$/, '') + '.png' : process.argv[outAt + 1]
const { label = '标签', neighbors = [], replaces, candidates } = JSON.parse(await readFile(file, 'utf8'))
if (!candidates) throw new Error('缺 candidates')
const set = { ...all, ...passage }
for (const name of [...neighbors, ...(replaces ? [replaces] : [])]) if (!set[name]) throw new Error(`图标库里没有 ${name}`)

const HULL_LIMIT = 338 * 1.1 // style.md G2：圆形容器面积，横长方可多 10%
const ALIKE = 0.9 // 本套里搜索和缩小 0.94、卷和相似篇章 1.00、文档和在文档里找 0.96：到这条线就要看图

const solid = (markup) => markup.replace(/class="(dot|joint)"/g, 'fill="currentColor" stroke="none"')
const svg = (markup, size, stroke) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round">${solid(markup)}</svg>`

const temp = await mkdtemp(join(tmpdir(), 'new-icon-'))
let failed = false
try {
  await writeFile(join(temp, 'c.json'), JSON.stringify(candidates))
  const craft = spawnSync(process.execPath, [join(here, '../../icon-system-2026-09-15/measure-craft.mjs'), '--candidates', join(temp, 'c.json'), '--out', join(temp, 'o.json')], { encoding: 'utf8' })
  const lines = craft.stdout.split('\n').filter((line) => /^(PASS|FAIL) /.test(line))
  if (lines.length !== Object.keys(candidates).length) throw new Error(`measure-craft 没量全：${craft.stderr || craft.stdout}`)
  failed = lines.some((line) => line.startsWith('FAIL'))
  console.log(`工艺\n${lines.join('\n')}`)
} finally {
  await rm(temp, { recursive: true, force: true })
}

const { chromium } = createRequire(join(root, 'app/package.json'))('playwright')
const browser = await chromium.launch({ channel: 'chromium', executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH })
try {
  const page = await browser.newPage({ viewport: { width: 1120, height: 600 }, deviceScaleFactor: 2 })
  const jobs = (icons) => Object.entries(icons).map(([name, markup]) => [name, svg(markup, 96, 2.25).replaceAll('currentColor', '#000')])
  const report = await page.evaluate(async ({ mine, theirs, near }) => {
    const N = 96, R = N / 24
    const canvas = Object.assign(document.createElement('canvas'), { width: N, height: N })
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    const disc = []
    for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) if (x * x + y * y <= R * R) disc.push([x, y])
    const ink = async ([name, source]) => {
      const image = new Image()
      image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source)
      await image.decode()
      ctx.clearRect(0, 0, N, N)
      ctx.drawImage(image, 0, 0)
      const data = ctx.getImageData(0, 0, N, N).data
      const points = [], wide = new Uint8Array(N * N)
      for (let i = 0; i < N * N; i++) if (data[i * 4 + 3] > 127) points.push([i % N, (i / N) | 0])
      for (const [x, y] of points) for (const [dx, dy] of disc) if (x + dx >= 0 && x + dx < N && y + dy >= 0 && y + dy < N) wide[(y + dy) * N + x + dx] = 1
      return { name, points, wide }
    }
    const hull = (points) => {
      const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
      const half = (list) => list.reduce((h, p) => { while (h.length > 1 && cross(h.at(-2), h.at(-1), p) <= 0) h.pop(); h.push(p); return h }, []).slice(0, -1)
      const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
      const ring = [...half(sorted), ...half(sorted.reverse())]
      return Math.abs(ring.reduce((sum, p, i) => { const q = ring[(i + 1) % ring.length]; return sum + p[0] * q[1] - q[0] * p[1] }, 0)) / 2 / R / R
    }
    const covered = (a, b) => a.points.filter(([x, y]) => b.wide[y * N + x]).length / a.points.length
    const alike = (a, b) => { const p = covered(a, b), q = covered(b, a); return p + q ? 2 * p * q / (p + q) : 0 }
    const others = []
    for (const job of theirs) others.push(await ink(job))
    const result = []
    for (const job of mine) {
      const a = await ink(job)
      const ranked = others.map((b) => ({ name: b.name, score: alike(a, b) })).sort((x, y) => y.score - x.score)
      result.push({ name: a.name, area: hull(a.points), top: ranked.slice(0, 3), near: ranked.filter((b) => near.includes(b.name)) })
    }
    return result
  }, { mine: jobs(candidates), theirs: jobs(Object.fromEntries(Object.entries(set).filter(([name]) => name !== replaces).map(([name, icon]) => [name, icon.line]))), near: neighbors })

  console.log('\n个头和相像')
  const show = ({ name, score }) => `${name}（${set[name].zh}）${score.toFixed(2)}`
  for (const { name, area, top, near } of report) {
    const notes = [area > HULL_LIMIT ? `个头偏大，超过 ${HULL_LIMIT.toFixed(0)}` : '', top[0].score >= ALIKE ? '有一枚很像，先看图' : ''].filter(Boolean)
    console.log(`${notes.length ? 'LOOK' : 'OK  '} ${name}: 面积 ${area.toFixed(0)}；最像 ${top.map(show).join('、')}${near.length ? `；同排 ${near.map(show).join('、')}` : ''}${notes.length ? ` — ${notes.join('；')}` : ''}`)
  }

  const item = (markup, text, on) => `<span class="item${on ? ' on' : ''}">${svg(markup, 16, 2.25)}${text}</span>`
  const row = (markup) => `<div class="bar">${neighbors.map((name) => item(set[name].line, set[name].zh.split(/[ /（]/)[0])).join('')}${item(markup, label)}</div>`
  const card = (name, markup, note = '') => `<section><h2>${name}</h2><div class="sizes">${svg(markup, 96, 2.25)}${svg(markup, 32, 1.5)}${svg(markup, 24, 1.75)}${svg(markup, 20, 2)}${svg(markup, 16, 2.25)}<i>${item(markup, label, true)}</i></div>${row(markup)}<p>${note}</p></section>`
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>
    body{margin:0;padding:24px;background:#F1F5F7;color:#1B2B33;font:13px/1.5 Inter,"PingFang SC","Noto Sans CJK SC",sans-serif}
    main{display:grid;grid-template-columns:repeat(2,1fr);gap:16px} section{background:#fff;border-radius:12px;padding:16px}
    h2{margin:0 0 8px;font-size:13px} p{display:flex;align-items:center;margin:8px 0 0;font-size:12px;color:#5A6C75} .sizes{display:flex;align-items:center;gap:16px;margin-bottom:12px} i{margin-left:auto}
    .bar{display:inline-flex;gap:4px;padding:4px;border:1px solid #E6EDF1;border-radius:10px} .item{display:inline-flex;align-items:center;gap:6px;padding:4px 8px;color:#3F525B;font-weight:500;font-style:normal;border-radius:8px} .on{background:#29424D;color:#fff}
  </style><main>${replaces ? card(`现在：${replaces}`, set[replaces].line) : ''}${report.map((r) => card(r.name, candidates[r.name], `最像 ${r.top.map(({ name }) => item(set[name].line, set[name].zh.split(/[ /（]/)[0])).join('')}`)).join('')}</main>`)
  await page.screenshot({ path: out, fullPage: true })
  console.log(`\n看图：${out}`)
} finally {
  await browser.close()
}
process.exitCode = failed ? 1 : 0
