// 第 3 项：跨页时光标和选区。用法：node bench/cross.mjs <a|b|c> [n=12]
// 逐项：页尾按下方向键、从上一页拖选到下一页、页尾输入法候选时换页、撤销重做。每步截图（dpr 2，只截页界附近），并录像。
import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
const { chromium } = createRequire(import.meta.url)('playwright')
const [,, ap = 'a', N = '12'] = process.argv
const dir = `out/cross/${ap}${N}`
mkdirSync(dir, { recursive: true })
const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 1470, height: 801 }, deviceScaleFactor: 2, recordVideo: { dir, size: { width: 1470, height: 801 } } })
const p = await ctx.newPage()
const cdp = await ctx.newCDPSession(p)
const errs = []
p.on('pageerror', (e) => errs.push(e.message))
await p.goto(`http://localhost:5199/${ap}.html?n=${N}`)
await p.waitForFunction(() => window.spike?.ready === true, null, { timeout: 120000 })
await p.waitForTimeout(400)
const report = { ap, n: Number(N), items: {} }
let shotNo = 0
const shot = async (name) => { shotNo += 1; await p.screenshot({ path: `${dir}/${String(shotNo).padStart(2, '0')}-${name}.png` }) }
const settle = async (ms = 400) => { await p.waitForTimeout(ms); await p.waitForFunction(() => window.spike.pending === 0, null, { timeout: 60000 }) }

// 在页面里用的工具：页元素、某页最后一个字 / 第一个字的矩形、光标在第几页
await p.addScriptTag({ content: `
window.__x = {
  pages() { return [...document.querySelectorAll(window.spike.pageSel)] },
  chars(k) {
    const pg = this.pages()[k - 1], clip = pg.querySelector(window.spike.clipSel) || pg, box = clip.getBoundingClientRect(), out = []
    const w = document.createTreeWalker(pg, NodeFilter.SHOW_TEXT)
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (!n.parentElement.closest('p')) continue
      const rg = document.createRange()
      for (let i = 0; i < n.length; i += 1) { if (/\\s/.test(n.data[i])) continue; rg.setStart(n, i); rg.setEnd(n, i + 1); const r = rg.getClientRects()[0]; if (!r || !r.width) continue; const y = (r.top + r.bottom) / 2; if (y < box.top || y > box.bottom) continue; out.push({ x: r.left, r: r.right, y, top: r.top, bottom: r.bottom, ch: n.data[i] }) }
    }
    return out
  },
  lastChar(k) { const cs = this.chars(k); const maxY = Math.max(...cs.map((c) => c.y)); return cs.filter((c) => Math.abs(c.y - maxY) < 6).sort((a, b) => b.x - a.x)[0] },
  firstChar(k) { const cs = this.chars(k); const minY = Math.min(...cs.map((c) => c.y)); return cs.filter((c) => Math.abs(c.y - minY) < 6).sort((a, b) => a.x - b.x)[0] },
  caret() {
    const s = getSelection(); if (!s.rangeCount) return null
    const rg = s.getRangeAt(0).cloneRange(); rg.collapse(false)
    let r = rg.getClientRects()[0] || rg.getBoundingClientRect()
    const node = s.focusNode.nodeType === 1 ? s.focusNode : s.focusNode.parentElement
    const pg = node.closest(window.spike.pageSel)
    return { page: pg ? this.pages().indexOf(pg) + 1 : null, x: Math.round(r.left), y: Math.round(r.top), text: s.toString().length, inEditor: !!node.closest('#ed'), anchorPage: (() => { const a = s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentElement; const pa = a.closest(window.spike.pageSel); return pa ? this.pages().indexOf(pa) + 1 : null })() }
  },
}` })

// 补测 A（e = pagination-plus）：没有页元素，页是按空隙块位置算出的「虚拟页」，这里把 __x 换成按 y 范围取字
if (ap === 'e') await p.addScriptTag({ content: `
Object.assign(window.__x, {
  pages() { return spike.pageRects().map((r, i) => ({ i, scrollIntoView() { window.scrollTo(0, spike.pageRects()[i].bottom + window.scrollY - innerHeight) } })) },
  chars(k) {
    const pr = spike.pageRects()[k - 1], out = []
    const w = document.createTreeWalker(document.querySelector('#ed .ProseMirror'), NodeFilter.SHOW_TEXT)
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (!n.parentElement.closest('p') || n.parentElement.closest('#pages')) continue
      const rg = document.createRange()
      for (let i = 0; i < n.length; i += 1) { if (/\\s/.test(n.data[i])) continue; rg.setStart(n, i); rg.setEnd(n, i + 1); const r = rg.getClientRects()[0]; if (!r || !r.width) continue; const y = (r.top + r.bottom) / 2; if (y < pr.top || y > pr.bottom) continue; out.push({ x: r.left, r: r.right, y, top: r.top, bottom: r.bottom, ch: n.data[i] }) }
    }
    return out
  },
  caret() {
    const s = getSelection(); if (!s.rangeCount) return null
    const rg = s.getRangeAt(0).cloneRange(); rg.collapse(false)
    const r = rg.getClientRects()[0] || rg.getBoundingClientRect()
    const ra = s.getRangeAt(0).cloneRange(); ra.collapse(true); const a = ra.getClientRects()[0] || ra.getBoundingClientRect()
    const node = s.focusNode.nodeType === 1 ? s.focusNode : s.focusNode.parentElement
    return { page: spike.pageOfY((r.top + r.bottom) / 2), x: Math.round(r.left), y: Math.round(r.top), text: s.toString().length, inEditor: !!node.closest('#ed'), anchorPage: spike.pageOfY((a.top + a.bottom) / 2), inGap: (() => { const yy = (r.top + r.bottom) / 2; return spike.pageRects().some((p) => yy > p.bottom && yy < p.gapBottom) })() }
  },
})` })
// 选一个页界：第 k 页的最后一行是正文，且（能找到的话）这一段延续到 k+1 页
const k = ap === 'e' ? await p.evaluate(() => { const n = spike.pageCount(); for (let i = 1; i < n; i += 1) { const a = spike.pidsOnPage(i), b = spike.pidsOnPage(i + 1); if (a.length && a[a.length - 1] === b[0] && window.__x.chars(i).length && window.__x.chars(i + 1).length) return i } return 2 }) : await p.evaluate(() => {
  const ps = window.__x.pages()
  for (let i = 1; i < ps.length - 1; i += 1) {
    const lastP = [...ps[i - 1].querySelectorAll('p[data-pid]')].pop()
    const firstP = ps[i].querySelector('p[data-pid]')
    if (lastP && firstP && lastP.dataset.pid === firstP.dataset.pid) return i
  }
  return 2
})
report.boundary = `第 ${k} 页 → 第 ${k + 1} 页`
const scrollTo = async (kk) => { await p.evaluate((kk) => { const pg = window.__x.pages()[kk - 1]; pg.scrollIntoView({ block: 'end' }); window.scrollBy(0, 300); document.getElementById('preview')?.scrollBy?.(0, 0) }, kk); await p.waitForTimeout(150) }

// 做法 3 的编辑区不分页：同样的动作在编辑区里那一段上做，再看右边预览
async function clickEndOfPage(kk) {
  if (ap !== 'c') { await scrollTo(kk); const c = await p.evaluate((kk) => window.__x.lastChar(kk), kk); await p.mouse.click(c.r - 1, c.y); return c }
  const c = await p.evaluate((kk) => {
    const pg = window.__x.pages()[kk - 1]
    const part = [...pg.querySelectorAll('p[data-pid]')].pop()
    const ed = document.querySelector(`#ed [data-pid="${part.dataset.pid}"]`)
    const offset = part.textContent.length
    // 编辑区里这一段第 offset 个字
    const w = document.createTreeWalker(ed, NodeFilter.SHOW_TEXT); let left = offset, n
    for (n = w.nextNode(); n; n = w.nextNode()) { if (left <= n.length) break; left -= n.length }
    ed.scrollIntoView({ block: 'center' })
    const rg = document.createRange(); rg.setStart(n, Math.max(0, left - 1)); rg.setEnd(n, left)
    const r = rg.getClientRects()[0]
    return { r: r.right, y: (r.top + r.bottom) / 2, x: r.left }
  }, kk)
  await p.mouse.click(c.r - 1, c.y)
  return c
}

// ---- 1. 页尾按下方向键 ----
{
  await clickEndOfPage(k)
  await p.waitForTimeout(150)
  const before = await p.evaluate(() => window.__x.caret())
  await shot('down-before')
  await p.keyboard.press('ArrowDown'); await p.waitForTimeout(200)
  const after = await p.evaluate(() => window.__x.caret())
  await shot('down-after')
  await p.keyboard.press('ArrowUp'); await p.waitForTimeout(200)
  const back = await p.evaluate(() => window.__x.caret())
  await shot('up-back')
  report.items.arrowDown = { before, after, back }
}

// ---- 2. 从上一页拖选到下一页 ----
{
  if (ap !== 'c') {
    await scrollTo(k)
    const a = await p.evaluate((kk) => { const cs = window.__x.chars(kk); const maxY = Math.max(...cs.map((c) => c.y)); const line = cs.filter((c) => Math.abs(c.y - maxY) < 6).sort((x, y) => x.x - y.x); return line[Math.floor(line.length / 2)] }, k)
    // 下一页第一行的位置要等滚动后再取
    await p.mouse.move(a.x + 1, a.y); await p.mouse.down()
    for (let i = 0; i < 12; i += 1) { await p.mouse.move(a.x + 1, a.y + i * 25); await p.waitForTimeout(30) }
    const b = await p.evaluate((kk) => window.__x.firstChar(kk + 1), k + 1 - 1 + 0)
    const b2 = await p.evaluate((kk) => { const cs = window.__x.chars(kk); const minY = Math.min(...cs.map((c) => c.y)); const line = cs.filter((c) => Math.abs(c.y - minY) < 6).sort((x, y) => x.x - y.x); return line[Math.min(10, line.length - 1)] }, k + 1)
    await p.mouse.move(b2.r, b2.y, { steps: 10 }); await p.waitForTimeout(100)
    await shot('drag-during')
    await p.mouse.up(); await p.waitForTimeout(150)
    await shot('drag-after')
    report.items.dragSelect = { from: { x: a.x, y: a.y }, to: { x: b2.r, y: b2.y }, result: await p.evaluate(() => window.__x.caret()) }
  } else {
    report.items.dragSelect = { note: '编辑区是一整篇流式文档，不存在页界；拖选按普通编辑器处理' }
  }
}

// ---- 3. 页尾输入法候选时换页 ----
{
  await clickEndOfPage(k)
  await p.waitForTimeout(150)
  const text0 = await p.evaluate(() => window.spike.docText())
  const before = await p.evaluate(() => window.__x.caret())
  const steps = ['z', 'zi', 'zid', 'zidi', 'zidia', 'zidian', 'zidian zidian', 'zidian zidian zidian', 'zidian zidian zidian zidian', 'zidian zidian zidian zidian zidian zidian']
  const frames = []
  for (const s of steps) {
    await cdp.send('Input.imeSetComposition', { text: s, selectionStart: s.length, selectionEnd: s.length })
    await p.waitForTimeout(120)
    frames.push({ composing: s, caret: await p.evaluate(() => window.__x.caret()) })
    if (s.length === 6 || s.length === steps[steps.length - 1].length) await shot('ime-' + s.length)
  }
  await cdp.send('Input.insertText', { text: '字典字典字典字典字典字典' })
  await settle(500)
  await shot('ime-commit')
  const text1 = await p.evaluate(() => window.spike.docText())
  const inserted = text1.length - text0.length
  report.items.ime = { before, frames, after: await p.evaluate(() => window.__x.caret()), insertedChars: inserted, expectedChars: 12, leftoverPinyin: /zidian|zidi|zid/.test(text1) && !/zidian/.test(text0), committedOk: text1.includes('字典字典字典字典字典字典') }
  // ---- 4. 撤销重做（撤掉刚才的输入，再重做）----
  const undoKeys = []
  for (let i = 0; i < 20; i += 1) { const t = await p.evaluate(() => window.spike.docText()); if (t === text0) break; await p.keyboard.press('Control+z'); await settle(250); undoKeys.push(i) }
  const afterUndo = await p.evaluate(() => window.spike.docText())
  await shot('undo')
  for (let i = 0; i < undoKeys.length; i += 1) { await p.keyboard.press('Control+Shift+z'); await settle(250) }
  const afterRedo = await p.evaluate(() => window.spike.docText())
  await shot('redo')
  report.items.undoRedo = { undoPresses: undoKeys.length, undoRestored: afterUndo === text0, redoRestored: afterRedo === text1, caretAfterRedo: await p.evaluate(() => window.__x.caret()) }
}
report.errors = errs.slice(0, 5)
writeFileSync(`${dir}/report.json`, JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 1))
await ctx.close(); await browser.close()
