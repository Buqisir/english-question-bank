#!/usr/bin/env node
// 卷头卷名（BUB-524，Owner 2026-12-17）：真题只印「英 语」；非真题只印一行卷名，粗体 18→15pt，
// 放不下先轻删，再用 Owner 过目的对照表（一行短名或「联盟名｜两行小字方阵｜年份+卷名」）。
// 这里证明：规则和对照表本身；对照表每条都在 482pt 内；真实字体在 Chromium 里排出来是一行、
// 宽度和字宽表算的一致；打印 HTML 与屏幕整卷页用同一个结构。
// 字宽表由 scripts/generate-paper-cover-name-advances.py 从字体文件生成（--check 复核）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { chromium } from '../app/node_modules/playwright/index.mjs'
import {
  PAPER_COVER_NAME_RULES, boldTextWidthPt, coverNameChunks, lightTrimPaperName, matrixWidthPt, paperCoverName, paperCoverNameText,
} from '../shared/paper-canonical/paperCoverName.mjs'
import coverNames from '../shared/paper-canonical/paper-cover-names-v1.json' with { type: 'json' }
import boldAdvances from '../shared/paper-canonical/termes-source-han-bold-advances-v1.json' with { type: 'json' }
import { buildPrintHtml, coverTitleHtml } from '../server/print-renderer.mjs'
import { coverNameIssue } from './import-pipeline/lib-import-submit-gate.mjs'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const { lineWidthPt } = PAPER_COVER_NAME_RULES

// 1. 真题、没有卷名：不印卷名，照旧印「英 语」。
assert.equal(paperCoverName({ sourceType: '真题', paperId: 'paper-gaokao-x', paperName: '2025年普通高等学校招生全国统一考试（全国II卷）' }), null)
assert.equal(paperCoverName({ sourceType: '模拟题', paperId: 'paper-mock-x', paperName: '  ' }), null)
assert.equal(paperCoverName({ sourceType: '模拟题', paperId: 'paper-mock-x' }), null)

// 2. 原名放得下就原样印（只合并空白），从 18pt 起往下找。
const short = paperCoverName({ sourceType: '模拟题', paperId: 'paper-mock-x', paperName: '济南市2026届高三第二次模拟考试英语试题卷' })
assert.deepEqual(short, { kind: 'line', text: '济南市2026届高三第二次模拟考试英语试题卷', fontSizePt: 18, fits: true })
assert.equal(paperCoverName({ sourceType: '模拟题', paperName: '河北省唐山市 2025 届高三上学期 1 月期末考试英语' }).text,
  '河北省唐山市2025届高三上学期1月期末考试英语', 'spaces between digits and Han are typesetting residue')
const shrunk = paperCoverName({ sourceType: '模拟题', paperName: '华中师范大学第一附属中学2026届高三年级五月适应性检测高三英语试题' })
assert.ok(shrunk.fontSizePt < 18 && shrunk.fontSizePt >= 15 && shrunk.text.includes('高三年级'), 'shrinks before trimming')
assert.ok(boldTextWidthPt(shrunk.text, shrunk.fontSizePt) <= lineWidthPt)
assert.ok(boldTextWidthPt(shrunk.text, shrunk.fontSizePt + 0.5) > lineWidthPt, 'largest size that fits')

// 3. 轻删只做机械删改，15pt 仍放不下才用。
assert.equal(lightTrimPaperName('山东名校考试联盟2025—2026学年高三年级上学期期中检测 英语学科 试题卷'),
  '山东名校考试联盟2025—2026学年高三上学期期中检测 英语试题')
assert.equal(lightTrimPaperName('2025学年第一学期浙江省七彩阳光新高考研究联盟返校联考 高三英语试题'),
  '2025学年浙江省七彩阳光新高考研究联盟返校联考 高三英语试题')
assert.equal(lightTrimPaperName('湖州、丽水、衢州三地市2025年11月高三教学质量检测（一模）英语试题卷'),
  '2025年11月湖州、丽水、衢州三地市高三教学质量检测（一模）英语试题')
const trimmed = paperCoverName({ sourceType: '模拟题', paperName: '湖州、丽水、衢州三地市2025年11月高三教学质量检测（一模）英语试题卷' })
assert.equal(trimmed.text, '2025年11月湖州、丽水、衢州三地市高三教学质量检测（一模）英语试题')

// 4. 放不下又不在对照表：照 15pt 印，fits=false，导题收尾报出来。
const tooLong = paperCoverName({ sourceType: '模拟题', paperName: '某省甲市、乙市、丙市、丁市、戊市、己市、庚市、辛市、壬市、癸市十市部分学校2026届高中毕业班第一次质量检测英语学科试题卷' })
assert.equal(tooLong.fits, false)
assert.equal(tooLong.fontSizePt, 15)

// 4b. 导题送审：放不下的给不阻塞提示，对照表里的、放得下的、真题都不提示。
const gateDir = mkdtempSync(path.join(tmpdir(), 'cover-name-gate-'))
const gate = (paperId, paperName) => {
  writeFileSync(path.join(gateDir, 'config.json'), JSON.stringify({ paperId, provenance: { paperName } }))
  return coverNameIssue(gateDir)
}
try {
  assert.equal(gate('paper-mock-gate', tooLong.text).code, 'IMPORT_SUBMIT_COVER_NAME_TOO_LONG')
  assert.equal(gate('paper-gaokao-gate', tooLong.text), null)
  assert.equal(gate('paper-mock-gate', '济南市2026届高三第二次模拟考试英语试题卷'), null)
  const [listedId, listed] = Object.entries(coverNames.papers)[0]
  assert.equal(gate(listedId, listed.sourceTitle), null)
  assert.equal(gate(listedId, `${listed.sourceTitle}（改）`).code, 'PAPER_COVER_NAME_STALE')
} finally {
  rmSync(gateDir, { recursive: true, force: true })
}

// 5. 对照表：键是 paperId，原卷名对不上就报错，不静默回退。
assert.equal(coverNames.artifactId, 'paper-cover-names-v1')
for (const [paperId, entry] of Object.entries(coverNames.papers)) {
  assert.match(paperId, /^paper-mock-/)
  assert.equal(typeof entry.sourceTitle, 'string')
  const keys = Object.keys(entry).sort().join(',')
  assert.ok(keys === 'sourceTitle,title' || keys === 'lead,matrix,rest,sourceTitle', `${paperId}: ${keys}`)
  const cover = paperCoverName({ sourceType: '模拟题', paperId, paperName: entry.sourceTitle })
  assert.equal(cover.fits, true, `${paperId} 对照表条目 15pt 也放不下`)
  assert.equal(paperCoverName({ sourceType: '模拟题', paperName: entry.sourceTitle }).fits, false,
    `${paperId} 不加对照表也放得下，就不该进对照表`)
  if (entry.matrix) {
    assert.equal(entry.matrix.length, 2, `${paperId} 方阵两行`)
    assert.ok(entry.matrix[0].length <= entry.matrix[1].length, `${paperId} 两行个数不同时上面一行放少的`)
    assert.deepEqual(entry.matrix.flat(), [...entry.matrix.flat()].sort((a, b) => entry.sourceTitle.indexOf(a) - entry.sourceTitle.indexOf(b)),
      `${paperId} 名单顺序照原卷名`)
    for (const item of entry.matrix.flat()) assert.ok(entry.sourceTitle.includes(item), `${paperId} 方阵里的「${item}」来自原卷名`)
    assert.ok(boldTextWidthPt(entry.lead + entry.rest, cover.fontSizePt) + 2 * 0.6 * cover.fontSizePt
      + matrixWidthPt(entry.matrix) <= lineWidthPt)
  }
  assert.throws(() => paperCoverName({ sourceType: '模拟题', paperId, paperName: `${entry.sourceTitle} `, strict: true }),
    { code: 'PAPER_COVER_NAME_STALE' })
}
// 渲染端：对照表过期不抛错（整卷页、打印、导出不能因此白屏或 500），按现在的卷名照常计算。
{
  const [paperId, entry] = Object.entries(coverNames.papers)[0]
  const warn = console.warn; let warned = ''
  console.warn = message => { warned += message }
  try {
    const cover = paperCoverName({ sourceType: '模拟题', paperId, paperName: `${entry.sourceTitle}（改）` })
    assert.equal(cover.kind, 'line')
    assert.match(warned, /PAPER_COVER_NAME_STALE/)
  } finally { console.warn = warn }
}
assert.equal(paperCoverNameText(paperCoverName({ sourceType: '模拟题', paperId: 'paper-mock-import-20261026-n085',
  paperName: coverNames.papers['paper-mock-import-20261026-n085'].sourceTitle })),
'苏北七市（南通、泰州、扬州、淮安、徐州、宿迁、连云港）2026届高三第二次调研测试 英语试题')

// 5b. 屏幕折行点只落在自然段落之间。
assert.deepEqual(coverNameChunks('2025年11月湖州、丽水、衢州三地市高三教学质量检测（一模）英语试题'),
  ['2025年11月', '湖州、', '丽水、', '衢州三地市', '高三', '教学质量检测（一模）', '英语试题'])
assert.deepEqual(coverNameChunks('2026届高三5月份调研测试 英语'), ['2026届', '高三5月份', '调研测试 ', '英语'])
assert.deepEqual(coverNameChunks('2025—2026学年高三第二次质量检测英语试题'), ['2025—2026学年', '高三', '第二次', '质量检测', '英语试题'])
// 引号、括号跟着前面的词，不单独成块；「学年度」不拆。
assert.deepEqual(coverNameChunks('广东省“六校联盟”2026届高三年级第二次联考英语'), ['广东省“六校联盟”', '2026届', '高三年级', '第二次联考', '英语'])
assert.deepEqual(coverNameChunks('2025-2026学年度高三期末考试'), ['2025-2026学年度', '高三', '期末考试'])

// 6. 打印 HTML 的卷头（coverTitleHtml 真实输出）：转义、段尾空格、真题「英 语」。
{
  const mock = { paperId: 'paper-mock-x', paperSourceType: '模拟题' }
  const html = coverTitleHtml(mock, '2026届<b>&"高三</b> 英语', '英 语')
  assert.doesNotMatch(html, /<b>/)
  assert.match(html, /&lt;b&gt;&amp;/)
  assert.doesNotMatch(html, />英 语</)
  assert.match(coverTitleHtml(mock, '2026届高三5月份调研测试 英语', '英 语'), /调研测试<\/span> <span class="canonical-cover-name-chunk">英语</)
  assert.match(coverTitleHtml({ paperId: 'paper-gaokao-x', paperSourceType: '真题' }, '2025年全国卷', '英 语'), /data-canonical-cover-title>英 语</)
}
// 打印 HTML：模拟卷没有单独的「英 语」行；真题没有卷名。
const consumption = sourceType => ({ paperId: 'paper-mock-import-20261026-n085', paperSourceType: sourceType })
const opening = html => html.match(/<header class="canonical-paper-opening"[^]*?<\/h1>/)?.[0]
const coverHtml = (sourceType, title) => {
  const html = buildPrintHtml({ title, versionType: 'student', items: [], canonicalConsumption: consumption(sourceType) })
  return opening(html)
}
// buildPrintHtml 只在整卷含听力开头时印卷头；没有时这里跳过，由 verify-universal-nck1-publish 覆盖。
const mockCover = coverHtml('模拟题', coverNames.papers['paper-mock-import-20261026-n085'].sourceTitle)
if (mockCover) {
  assert.doesNotMatch(mockCover, />英 语</)
  assert.match(mockCover, /data-cover-name-kind="matrix"/)
}

// 7. 真实字体在 Chromium 里排：一行、≤482pt、和字宽表一致。
const fontDir = new URL('../app/public/fonts/paper/', import.meta.url).href
const faces = [['EQB Termes', 700, 'termes/texgyretermes-bold.otf'], ['EQB Termes', 400, 'termes/texgyretermes-regular.otf'],
  ['EQB Source Han Serif', 700, 'source-han-serif/SourceHanSerifCN-Bold.otf'],
  ['EQB Source Han Serif', 400, 'source-han-serif/SourceHanSerifCN-Regular.otf']]
  .map(([family, weight, file]) => `@font-face{font-family:"${family}";font-weight:${weight};src:url(${fontDir}${file})}`).join('')
const css = readFileSync('shared/papersurface/paperLayout.css', 'utf8') + readFileSync('shared/papersurface/fontRendering.css', 'utf8')
const samples = [
  ...Object.entries(coverNames.papers).map(([paperId, entry]) => [paperId, entry.sourceTitle]),
  ['paper-mock-sample-1', '济南市2026届高三第二次模拟考试英语试题卷'],
  ['paper-mock-sample-2', '华中师范大学第一附属中学2026届高三年级五月适应性检测高三英语试题'],
  ['paper-mock-sample-3', '湖州、丽水、衢州三地市2025年11月高三教学质量检测（一模）英语试题卷'],
  ['paper-mock-sample-4', '山东省聊城、济宁两地市2025~2026学年度第一学期期中教学质量检测 高三英语试题'],
  ['paper-mock-sample-5', '2025-2026学年德州市“优高联盟”高三上学期期中诊断性测试 英语学科 试题卷'],
].map(([paperId, paperName]) => ({ paperId, cover: paperCoverName({ sourceType: '模拟题', paperId, paperName }) }))
const esc = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;')
const wrap = text => coverNameChunks(text).map(c => `<span class="canonical-cover-name-chunk">${esc(c.trimEnd())}</span>${c.endsWith(' ') ? ' ' : ''}`).join('')
const inner = cover => cover.kind === 'line' ? wrap(cover.text)
  : `<span class="canonical-cover-name-lead">${wrap(cover.lead)}</span><span class="canonical-cover-name-matrix">${cover.matrix.map(row =>
    `<span class="canonical-cover-name-matrix-row">${row.map(item => `<span>${esc(item)}</span>`).join('')}</span>`).join('')}</span><span class="canonical-cover-name-rest">${wrap(cover.rest)}</span>`
const page = `<!doctype html><meta charset="utf-8"><style>${faces}${css}body{margin:0;font-family:"EQB Termes","EQB Source Han Serif",serif}.box{width:${lineWidthPt}pt}</style>
<body class="paper-print">${samples.map(({ cover }, index) => `<div class="box"><h1 id="c${index}" class="canonical-paper-cover-title canonical-paper-cover-name" data-cover-name-kind="${cover.kind}" style="--canonical-cover-name-size:${cover.fontSizePt}pt;margin:0">${inner(cover)}</h1></div>`).join('')}</body>`
const browser = await chromium.launch(process.env.EQB_CHROMIUM ? { executablePath: process.env.EQB_CHROMIUM } : {})
try {
  const tab = await browser.newPage()
  await tab.setContent(page)
  await tab.evaluate(() => document.fonts.ready)
  const measured = await tab.evaluate(count => Array.from({ length: count }, (_, index) => {
    const h1 = document.getElementById(`c${index}`)
    if (h1.dataset.coverNameKind === 'line') {
      const rects = [...h1.querySelectorAll('.canonical-cover-name-chunk')].map(chunk => chunk.getBoundingClientRect())
      return { lines: new Set(rects.map(rect => Math.round(rect.top + rect.height / 2))).size,
        widthPt: (Math.max(...rects.map(r => r.right)) - Math.min(...rects.map(r => r.left))) * 0.75 }
    }
    const parts = [...h1.children].map(child => child.getBoundingClientRect())
    return { lines: new Set(parts.map(rect => Math.round(rect.top + rect.height / 2))).size,
      widthPt: (parts[2].right - parts[0].left) * 0.75 }
  }), samples.length)
  samples.forEach(({ paperId, cover }, index) => {
    const { lines, widthPt } = measured[index]
    assert.equal(lines, 1, `${paperId} 印成了 ${lines} 行`)
    assert.ok(widthPt <= lineWidthPt + 0.01, `${paperId} 宽 ${widthPt}pt`)
    if (cover.kind === 'line' && /^[\p{Script=Han}\p{N}\p{P}\p{Zs}A-Za-z~]+$/u.test(cover.text)) {
      assert.ok(Math.abs(boldTextWidthPt(cover.text, cover.fontSizePt) - widthPt) < 0.5,
        `${paperId}: 字宽表 ${boldTextWidthPt(cover.text, cover.fontSizePt)}pt，Chromium ${widthPt}pt`)
    }
  })
} finally {
  await browser.close()
}
assert.equal(boldAdvances.artifactId, 'termes-source-han-bold-advances-v1')
console.log(`PASS cover name rules, ${Object.keys(coverNames.papers).length} reviewed table entries, ${samples.length} real-font one-line layouts`)
