// 三种做法共用的测量探针：记录按键时间、每次排版完成后「画到屏幕上」的时间、长帧。
// 做法页面在每次排版结束时调用 spike.layoutDone()；异步排版（Paged.js）开始时调用 spike.layoutStart()。
export function installProbe(approach) {
  const spike = {
    approach,
    layoutCount: 0,
    pending: 0,
    lastLayoutMs: 0,
    stableAt: 0,
    lastKeyTs: 0,
    loaf: [],
    layoutStart() { this.pending += 1 },
    layoutDone(ms) {
      this.layoutCount += 1
      if (this.pending > 0) this.pending -= 1
      this.lastLayoutMs = ms ?? 0
      // rAF 回调在本帧绘制前；再用 MessageChannel 落到绘制之后，记为「页面稳定」
      requestAnimationFrame(() => { const ch = new MessageChannel(); ch.port1.onmessage = () => { this.stableAt = performance.now() }; ch.port2.postMessage(0) })
    },
  }
  window.addEventListener('keydown', (e) => { spike.lastKeyTs = e.timeStamp }, true)
  try {
    new PerformanceObserver((list) => { for (const e of list.getEntries()) spike.loaf.push({ start: e.startTime, dur: e.duration, block: e.blockingDuration }) })
      .observe({ type: 'long-animation-frame', buffered: false })
  } catch { /* 没有 LoAF 时由测量脚本退回 rAF 间隔 */ }
  // rAF 间隔也记一份，作为长帧的第二个口径
  spike.frames = []
  let prev = performance.now()
  const tick = (t) => { if (spike.recordFrames) spike.frames.push(t - prev); prev = t; requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
  window.spike = spike
  return spike
}

// 一页里最后一行字（按字的位置分行），用来比屏幕和 PDF
export function lastLineOf(pageEl, clipEl = pageEl) {
  const box = clipEl.getBoundingClientRect()
  const chars = []
  const walker = document.createTreeWalker(pageEl, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const rg = document.createRange()
    for (let i = 0; i < n.length; i += 1) {
      if (/\s/.test(n.data[i])) continue
      rg.setStart(n, i); rg.setEnd(n, i + 1)
      const r = rg.getClientRects()[0]
      if (!r || r.width === 0) continue
      const y = (r.top + r.bottom) / 2
      if (y < box.top || y > box.bottom) continue
      chars.push({ ch: n.data[i], y, x: r.left })
    }
  }
  if (!chars.length) return ''
  const maxY = Math.max(...chars.map((c) => c.y))
  return chars.filter((c) => Math.abs(c.y - maxY) < 6).sort((a, b) => a.x - b.x).map((c) => c.ch).join('')
}

// 在一组页面元素里，每页有哪些 pid 段落 / 块 id
export function pageSummary(pageEls, clipOf = (p) => p) {
  return pageEls.map((pg, i) => ({
    page: i + 1,
    pids: [...new Set([...pg.querySelectorAll('[data-pid]')].map((e) => e.dataset.pid))],
    blocks: [...new Set([...pg.querySelectorAll('[data-bid]')].map((e) => e.dataset.bid))],
    lastLine: lastLineOf(pg, clipOf(pg)),
    overflowPx: overflowOf(clipOf(pg)),
  }))
}
// 内容超出正文区多少像素（看字形的实际位置：被裁掉、看不见的字）
export function overflowOf(clip) {
  const box = clip.getBoundingClientRect()
  let max = box.bottom
  const rg = document.createRange()
  for (const el of clip.querySelectorAll('p, h1, h2, table, .w-knowledge, .w-example, .w-warn, .w-twocol, .w-lines')) {
    rg.selectNodeContents(el)
    for (const r of rg.getClientRects()) if (r.height > 0) max = Math.max(max, r.bottom)
  }
  return Math.round(max - box.bottom)
}
