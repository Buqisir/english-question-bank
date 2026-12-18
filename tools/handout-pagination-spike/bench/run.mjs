// BUB-533 测量主脚本。用法：node bench/run.mjs <a,b,c> <4,12,20> <1,4> [runs=10]
// 窗口 1470×801、dpr 2；CPU 降速用 CDP Emulation.setCPUThrottlingRate。结果按行追加到 out/results.jsonl
import { createRequire } from 'node:module'
import { appendFileSync } from 'node:fs'
const { chromium } = createRequire(import.meta.url)('playwright')
const [,, AP = 'a,b,c', NS = '4,12,20', TH = '1,4', RUNS = '10', ONLY = 'edit,typing,blocks'] = process.argv
const runs = Number(RUNS)
const only = new Set(ONLY.split(','))
const out = (rec) => { appendFileSync('out/results.jsonl', JSON.stringify(rec) + '\n'); console.log(JSON.stringify(rec)) }
const stat = (xs) => { const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b); return s.length ? { median: +s[Math.floor((s.length - 1) / 2)].toFixed(1), worst: +s[s.length - 1].toFixed(1), n: s.length } : { n: 0 } }

const browser = await chromium.launch()
async function open(ap, n, th) {
  const ctx = await browser.newContext({ viewport: { width: 1470, height: 801 }, deviceScaleFactor: 2 })
  const p = await ctx.newPage()
  const cdp = await ctx.newCDPSession(p)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: th })
  const errs = []
  p.on('pageerror', (e) => errs.push(e.message))
  await p.goto(`http://localhost:5199/${ap}.html?n=${n}`)
  await p.waitForFunction(() => window.spike?.ready === true, null, { timeout: 180000 })
  await p.waitForTimeout(300)
  return { p, ctx, errs }
}
// 等排版落定：layoutCount 变了、没有排队中的排版，再等 quiet 毫秒确认没有后续排版
async function settle(p, before, quiet = 150) {
  await p.waitForFunction((b) => window.spike.layoutCount > b && window.spike.pending === 0, before, { timeout: 60000 })
  for (;;) {
    const c = await p.evaluate(() => window.spike.layoutCount)
    await p.waitForTimeout(quiet)
    const [c2, pend] = await p.evaluate(() => [window.spike.layoutCount, window.spike.pending])
    if (c2 === c && pend === 0) break
  }
  return p.evaluate(() => ({ stableAt: window.spike.stableAt, lastKeyTs: window.spike.lastKeyTs, layoutMs: window.spike.lastLayoutMs, replaced: window.spike.lastReplaced ?? null, pages: window.spike.pageCount() }))
}
// 在某页找一段：mode=short 最后一行很短（打一个字不换行）；mode=full 最后一行几乎满（打一个 W 会折出新行）
async function pickPid(p, page, mode) {
  return p.evaluate(({ page, mode }) => {
    const pids = window.spike.pidsOnPage(page)
    const scope = document.querySelector('#ed') || document
    const cands = []
    for (const pid of pids) {
      const els = [...scope.querySelectorAll(`[data-pid="${pid}"]`)]
      const el = els[els.length - 1]
      if (!el) continue
      const rg = document.createRange(); rg.selectNodeContents(el)
      const rs = [...rg.getClientRects()].filter((r) => r.width > 0)
      if (!rs.length) continue
      const last = rs.reduce((a, r) => (r.bottom > a.bottom + 2 || (Math.abs(r.bottom - a.bottom) <= 2 && r.right > a.right) ? r : a))
      const box = el.getBoundingClientRect()
      const fill = (last.right - box.left) / box.width
      // 段落要整段在这一页（做法 1/2 看页上的 pid；做法 3 看预览页）
      if (window.spike.pageOfPid(pid) !== page) continue
      cands.push({ pid, fill })
    }
    if (mode === 'short') return cands.filter((c) => c.fill < 0.6).sort((a, b) => a.fill - b.fill)[0]?.pid ?? cands[0]?.pid
    return cands.filter((c) => c.fill > 0.985).sort((a, b) => b.fill - a.fill)[0]?.pid ?? null
  }, { page, mode })
}
// 没有现成的满行时，先（不计时）在段尾补 x 直到折行，再退一格：这样最后一行差不到一个 x 就满，打 W 必折行
async function fillLine(p, pid) {
  if (!pid) return null
  await p.evaluate((pid) => window.spike.placeCaret(pid, 'end'), pid)
  await p.waitForTimeout(100)
  const h0 = await heightOf(p, pid)
  for (let i = 0; i < 120; i += 1) {
    let c = await p.evaluate(() => window.spike.layoutCount)
    await p.keyboard.press('x'); await settle(p, c, 40)
    if ((await heightOf(p, pid)) > h0 + 2) { c = await p.evaluate(() => window.spike.layoutCount); await p.keyboard.press('Backspace'); await settle(p, c, 40); return pid }
  }
  return null
}
const heightOf = (p, pid) => p.evaluate((pid) => { const scope = document.querySelector('#ed') || document; return [...scope.querySelectorAll(`[data-pid="${pid}"]`)].reduce((s, e) => s + e.getBoundingClientRect().height, 0) }, pid)

for (const ap of AP.split(',')) for (const n of NS.split(',').map(Number)) for (const th of TH.split(',').map(Number)) {
  const base = { ap, n, cpu: th }
  // ---- 1. 改一个字 ----
  if (only.has('edit')) {
    const { p, ctx, errs } = await open(ap, n, th)
    const init = await p.evaluate(() => ({ pages: window.spike.pageCount(), initialLayoutMs: window.spike.initialLayoutMs }))
    out({ ...base, test: 'init', ...init })
    const pages = init.pages
    const targets = { first: 1, middle: Math.ceil(pages / 2), last: pages }
    for (const [where, page] of Object.entries(targets)) for (const mode of ['short', 'full']) {
      let pid = await pickPid(p, page, mode)
      if (!pid && mode === 'full') pid = await fillLine(p, await pickPid(p, page, 'short'))
      if (!pid) { out({ ...base, test: 'edit', where, page, mode, skipped: '这一页没有合适的段落' }); continue }
      const lat = [], layout = [], wraps = [], repl = []
      for (let i = 0; i < runs; i += 1) {
        await p.evaluate((pid) => window.spike.placeCaret(pid, 'end'), pid)
        await p.waitForTimeout(120)
        const h0 = await heightOf(p, pid)
        let c = await p.evaluate(() => window.spike.layoutCount)
        await p.keyboard.press('W')
        const r = await settle(p, c)
        lat.push(r.stableAt - r.lastKeyTs); layout.push(r.layoutMs); repl.push(r.replaced)
        wraps.push((await heightOf(p, pid)) > h0 + 2)
        c = await p.evaluate(() => window.spike.layoutCount)
        await p.keyboard.press('Backspace')
        await settle(p, c)
      }
      out({ ...base, test: 'edit', where, page, mode, pid, latency: stat(lat), layoutMs: stat(layout), wrappedRuns: wraps.filter(Boolean).length, replacedBlocks: repl[0], pagesAfter: await p.evaluate(() => window.spike.pageCount()) })
    }
    if (errs.length) out({ ...base, test: 'errors', errs: errs.slice(0, 5) })
    await ctx.close()
  }
  // ---- 2. 连续打 50 个字，每 80 ms 一个 ----
  if (only.has('typing')) {
    const all = []
    for (let i = 0; i < runs; i += 1) {
      const { p, ctx } = await open(ap, n, th)
      const pages = await p.evaluate(() => window.spike.pageCount())
      const pid = await pickPid(p, Math.ceil(pages / 2), 'short')
      await p.evaluate((pid) => window.spike.placeCaret(pid, 'end'), pid)
      await p.waitForTimeout(200)
      await p.evaluate(() => { window.spike.loaf = []; window.spike.frames = []; window.spike.recordFrames = true })
      const text = 'the quick brown fox jumps over the lazy dog again '.slice(0, 50)
      for (const ch of text) { await p.keyboard.press(ch === ' ' ? 'Space' : ch); await p.waitForTimeout(80) }
      await p.waitForTimeout(800)
      const r = await p.evaluate(() => ({ loaf: window.spike.loaf, frames: window.spike.frames }))
      all.push({ long50: r.loaf.filter((e) => e.dur > 50).length, maxLoaf: Math.max(0, ...r.loaf.map((e) => e.dur)), rafOver50: r.frames.filter((f) => f > 50).length, maxRaf: Math.max(...r.frames) })
      await ctx.close()
    }
    out({ ...base, test: 'typing', longFrames: stat(all.map((x) => x.long50)), maxFrame: stat(all.map((x) => x.maxLoaf)), rafOver50: stat(all.map((x) => x.rafOver50)), maxRafGap: stat(all.map((x) => x.maxRaf)) })
  }
  // ---- 3. 插入、删除、拖动一个块 ----
  if (only.has('blocks')) {
    const { p, ctx } = await open(ap, n, th)
    const ids = await p.evaluate(() => { const s = window.spike; return null })
    const { firstK, answersH } = await p.evaluate(() => {
      const ks = [...document.querySelectorAll('[data-bid]')].filter((e) => e.querySelector?.('.w-knowledge') || e.classList.contains('w-knowledge'))
      const first = ks[0]?.closest('[data-bid]')?.dataset.bid
      const ans = [...document.querySelectorAll('h1[data-bid], .unit[data-bid] h1')].map((e) => e.closest('[data-bid]').dataset.bid).pop()
      return { firstK: first, answersH: ans }
    })
    const res = { insert: [], delete: [], move: [], moveBack: [] }
    const timed = async (fn, arg) => {
      const c = await p.evaluate(() => window.spike.layoutCount)
      const t0 = await p.evaluate(({ fn, arg }) => { const t = performance.now(); window.spike[fn](...arg); return t }, { fn, arg })
      const r = await settle(p, c)
      return r.stableAt - t0
    }
    // 第 1 页插入一张例题卡，再删掉；把第 1 页的知识框拖到答案页标题前，再拖回去
    const firstText = await p.evaluate(() => (document.querySelector('[data-pid]')?.closest('[data-bid]') || document.querySelector('[data-pid]')).dataset.bid)
    for (let i = 0; i < runs; i += 1) {
      res.insert.push(await timed('insertBlockBefore', [firstText, 'example']))
      const newId = await p.evaluate(() => [...document.querySelectorAll('[data-bid^="n"]')].map((e) => e.dataset.bid)[0])
      res.delete.push(await timed('deleteBlockById', [newId]))
    }
    const afterK = await p.evaluate((k) => { const els = [...document.querySelectorAll('[data-bid]')].map((e) => e.dataset.bid); const u = [...new Set(els)]; return u[u.indexOf(k) + 1] }, firstK)
    for (let i = 0; i < runs; i += 1) {
      res.move.push(await timed('moveBlockBefore', [firstK, answersH]))
      res.moveBack.push(await timed('moveBlockBefore', [firstK, afterK]))
    }
    out({ ...base, test: 'blocks', insert: stat(res.insert), delete: stat(res.delete), move: stat(res.move), moveBack: stat(res.moveBack), ids: { firstText, firstK, answersH, afterK } })
    await ctx.close()
  }
}
await browser.close()
