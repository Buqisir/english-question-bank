// BUB-530：一份卷升级包的自动核查（核查清单见 check-pack.md 第 1 部分）；走查也用它（BUB-627）。
// 输入：目录里的 noListening8.pdf / listening8.pdf / listeningComfort.pdf 和制作接口的回包
// （pageCounts、tiers；有 plans 时一并核分页规则）。输出 { pass, problems, warnings, pages }，并生成总览图 sheet.png
// 给 Agent 目看（清单第 2 部分）。只读本地文件。
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { checkPlans } from './check-plan.mjs'
import { readPages, splitTitles } from './check-title-split.mjs'

const EXPECT = {
  // 版次 → 允许的阶梯级 → 允许的页数
  noListening8: { strict: [8, 8], flex15: [8, 8], flex14: [8, 8], comfort12: [9, 12], comfort12flex: [9, 12] },
  listening8: { continuous: [1, 8], over: [9, 12] },
  listeningComfort: { null: [1, 12] },
}
const A4 = [595.28, 841.89]
const FALLBACK_FONT = /DejaVu|Liberation|Noto(?!.*Serif.*CJK)|Arial|Helvetica|WenQuanYi|Droid/i
// 版心：上 21mm、下 24mm（A4 842pt）；页脚「英语试题第 N 页」在 yMin≈777，排除 yMin > 760 的词。
// 验收线程定：第 1 页英文词 ≥ 80 且最后一行正文过版心高度 60%（杭州 4 月修前那种两条都不过）。
const BODY_TOP = 21 * 72 / 25.4, BODY_BOTTOM = 842 - 24 * 72 / 25.4, FOOTER_Y = 760
const BODY_60 = BODY_TOP + 0.6 * (BODY_BOTTOM - BODY_TOP)
function firstPage(file) {
  const words = [...run('pdftotext', ['-bbox', '-f', '1', '-l', '1', file, '-'])
    .matchAll(/yMin="([\d.]+)" xMax="[\d.]+" yMax="([\d.]+)">([^<]*)<\/word>/g)]
    .map(([, yMin, yMax, text]) => ({ yMin: Number(yMin), yMax: Number(yMax), text })).filter(word => word.yMin < FOOTER_Y)
  return { english: words.filter(word => /[A-Za-z]{2,}/.test(word.text)).length,
    lastBottom: Math.max(0, ...words.map(word => word.yMax)) }
}
const run = (cmd, argv) => execFileSync(cmd, argv, { encoding: 'utf8', maxBuffer: 64 << 20 })

export function checkPack(dir, built) {
  const problems = []; const warnings = []; const pages = {}
  const editions = Object.keys(built.pageCounts || {})
  if (!editions.includes('noListening8')) problems.push('缺无听力大字')
  if (editions.length !== 1 && editions.length !== 3) problems.push(`产品组合不对：${editions.join(',')}`)
  for (const edition of editions) {
    const file = path.join(dir, `${edition}.pdf`)
    const expected = built.pageCounts[edition]
    const tier = built.tiers?.[edition] ?? null
    const info = run('pdfinfo', [file])
    const count = Number(/Pages:\s+(\d+)/.exec(info)?.[1])
    pages[edition] = count
    if (count !== expected) problems.push(`${edition} 实际 ${count} 页，登记 ${expected} 页`)
    const range = EXPECT[edition]?.[String(tier)] ?? (edition === 'listeningComfort' ? EXPECT.listeningComfort.null : null)
    if (!range) problems.push(`${edition} 阶梯级 ${tier} 不认识`)
    else if (count < range[0] || count > range[1]) problems.push(`${edition} 阶梯级 ${tier} 应为 ${range.join('–')} 页，实际 ${count}`)
    if (edition === 'noListening8' && String(tier).startsWith('comfort12')) warnings.push('无听力大字没进 8 页，退到 3 张 A3（要 Agent 看并列入清单报 Owner）')
    if (edition === 'listening8' && tier === 'over') warnings.push(`有听力小字 ${count} 页（排在有听力大字后面）`)
    if (edition === 'listeningComfort' && count > 12) problems.push('有听力大字超过 12 页')
    const sizes = [...run('pdfinfo', ['-f', '1', '-l', String(count), file]).matchAll(/Page\s+\d+ size:\s+([\d.]+) x ([\d.]+)/g)]
    if (sizes.some(([, w, h]) => Math.abs(w - A4[0]) > 2 || Math.abs(h - A4[1]) > 2)) problems.push(`${edition} 有页面不是 A4 竖版`)
    const fonts = run('pdffonts', [file]).split('\n').slice(2).filter(Boolean)
    if (fonts.some(line => / no +(yes|no) +(yes|no) +\d+ +\d+$/.test(line))) problems.push(`${edition} 有字体没嵌入`)
    if (fonts.some(line => FALLBACK_FONT.test(line.split(/\s+/)[0]))) warnings.push(`${edition} 用到回退字体：${fonts.filter(l => FALLBACK_FONT.test(l.split(/\s+/)[0])).map(l => l.split(/\s+/)[0]).join(' ')}`)
    for (let page = 1; page <= count; page += 1) {
      const text = run('pdftotext', ['-f', String(page), '-l', String(page), '-layout', file, '-']).replace(/\s+/g, ' ').trim()
      const words = text.split(' ').filter(word => /[A-Za-z\u4e00-\u9fff]/.test(word)).length
      // 第 1 页：只有卷头和篇章字母（杭州 4 月那种）大约 < 40 词；正常第 1 页 200+ 词
      if (page === 1) {
        const first = firstPage(file)
        // 12-18：表格/插图多的第 1 页英文词数少（重庆南开 71、福州 79 词但正文到页底），正文过版心 90% 时英文 ≥ 40 即可。
        const full = first.lastBottom >= BODY_TOP + 0.9 * (BODY_BOTTOM - BODY_TOP)
        if ((first.english < 80 && !(full && first.english >= 40)) || first.lastBottom < BODY_60) {
          problems.push(`${edition} 第 1 页几乎是空的（英文词 ${first.english}，正文到 ${Math.round(first.lastBottom)}pt，应 ≥80 词且过 ${Math.round(BODY_60)}pt）`)
        }
      } else {
        // 应用文单独一页时只有中文提示 + 框，按词数会误判（12-18 浙江 2020 年 1 月卷第 7 页）：中文按字算。
        const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length
        if (words < 15 && cjk < 40) problems.push(`${edition} 第 ${page} 页几乎是空的（${words} 词、${cjk} 个汉字）`)
      }
    }
  }
  // 只列为要看（指导线程 2026-12-28）：不好看，但停用会退回旧三款，更差。
  for (const edition of editions) {
    for (const { page, text } of splitTitles(readPages(path.join(dir, `${edition}.pdf`)))) warnings.push(`${edition} 第 ${page} 页页底的标题「${text}」和下一页的表格或图分开了`)
  }
  if (built.plans !== undefined) {
    const rules = checkPlans(built.plans)
    problems.push(...rules.problems.map(problem => `${problem.class}：${problem.detail}`))
    warnings.push(...rules.warnings)
  }
  contactSheet(dir, editions)
  return { pass: problems.length === 0, problems, warnings, pages }
}

// 总览图：每款一行，每页约 0.2 倍；Agent 一眼看分页、页底空白、写作页。
export function contactSheet(dir, editions, out = path.join(dir, 'sheet.png')) {
  const tmp = path.join(dir, 'thumbs')
  rmSync(tmp, { recursive: true, force: true })
  for (const edition of editions) {
    mkdirSync(tmp, { recursive: true })
    run('pdftoppm', ['-r', '24', '-png', path.join(dir, `${edition}.pdf`), path.join(tmp, edition)])
  }
  const rows = editions.map(edition => readdirSync(tmp).filter(name => name.startsWith(`${edition}-`)).sort()
    .map(name => path.join(tmp, name)))
  run('python3', ['-I', '-c', `
import json,sys
from PIL import Image, ImageDraw
rows=json.loads(sys.argv[1]); labels=json.loads(sys.argv[2])
ims=[[Image.open(p).convert('RGB') for p in r] for r in rows]
w=max(i.width for r in ims for i in r); h=max(i.height for r in ims for i in r)
cols=max(len(r) for r in ims); pad=6; lab=110
sheet=Image.new('RGB',(lab+cols*(w+pad),len(ims)*(h+pad)),'#888')
d=ImageDraw.Draw(sheet)
for y,(r,l) in enumerate(zip(ims,labels)):
  d.text((4,y*(h+pad)+4),l,fill='white')
  for x,i in enumerate(r): sheet.paste(i,(lab+x*(w+pad),y*(h+pad)))
sheet.save(sys.argv[3])
`, JSON.stringify(rows), JSON.stringify(editions), out])
  rmSync(tmp, { recursive: true, force: true })
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const dir = process.argv[2]
  const { built } = JSON.parse(readFileSync(path.join(dir, 'pack.json'), 'utf8'))
  console.log(JSON.stringify(checkPack(dir, built), null, 2))
}
