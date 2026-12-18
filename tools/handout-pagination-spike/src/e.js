// 补测 A：整篇一个 Tiptap 文档 + tiptap-pagination-plus 3.1.0（MIT）。
// 这个扩展在文档开头放一个装饰（Decoration.widget），里面是一串向左浮动的「页间空隙」块，
// 正文的行绕着这些浮动块流，于是看起来分了页。文档本身不变，没有页节点。
import './common.css'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { PaginationPlus } from 'tiptap-pagination-plus'
import { makeSample } from './sample.js'
import { Ids, En, Widget, sampleToHtml } from './tiptapShared.js'
import { installProbe, lastLineOf } from './probe.js'

const spike = installProbe('2b 整篇 PM（pagination-plus 装饰）')
const PAGES = Number(new URLSearchParams(location.search).get('n') || 4)
const sample = makeSample(PAGES)
// ?bfc=1：给构件块开独立排版上下文（display: flow-root），让它整块躲开浮动的页间空隙，被推到下一页（不改扩展，只是一条 CSS）
if (new URLSearchParams(location.search).get('bfc')) document.head.insertAdjacentHTML('beforeend', '<style>#ed .widget{display:flow-root}</style>')
document.body.innerHTML = '<div id="hud"></div><div id="ed" class="doc-content" style="padding:10mm 0;display:flex;justify-content:center"></div>'
const MM = 96 / 25.4
await Promise.all(['400 16px Termes', '700 16px Termes', '400 16px SHS', '700 16px SHS'].map((f) => document.fonts.load(f, '字a')))
await document.fonts.ready

let t0 = 0
const ti = performance.now()
const editor = new Editor({
  element: document.getElementById('ed'),
  extensions: [
    StarterKit, Ids, En, Widget,
    PaginationPlus.configure({
      // 扩展里 pageWidth 是内容宽（左右页边距另加在外面），这里配成和做法 1 同样的 A4 正文区 170 mm × 259 mm
      pageHeight: 297 * MM, pageWidth: 170 * MM,
      marginTop: 18 * MM, marginBottom: 20 * MM, marginLeft: 20 * MM, marginRight: 20 * MM,
      contentMarginTop: 0, contentMarginBottom: 0, pageGap: 40,
      pageBreakBackground: '#e9e6df', pageGapBorderSize: 0,
      footerRight: '', footerLeft: '', headerRight: '', headerLeft: '',
    }),
  ],
  content: sampleToHtml(sample),
})
editor.on('beforeTransaction', ({ transaction }) => { if (!t0 && transaction.docChanged) t0 = performance.now() })
// 正文行的绕排由浏览器在同一帧里完成，所以每笔改文档的事务（以及扩展发现页数变了、下一帧补派的那笔页数事务）都记一次「排完」；
// probe 的 stableAt 取最后一次排完后的下一帧，测量脚本会等到连续 150 ms 没有新的排完
editor.on('transaction', ({ transaction }) => {
  if (!transaction.docChanged && !transaction.getMeta('PAGE_COUNT_META_KEY')) return
  const ms = performance.now() - (t0 || performance.now()); t0 = 0
  spike.layoutDone(ms); if (spike.ready) hud(`改动 ${ms.toFixed(1)} ms`)
})
// 等页数收敛
let lastN = -1, same = 0
// 扩展只在 view.update 里补页，每次最多按「最后一块超出多少」补一批；打开文档后没有事务就停在半路（20 页样本停在 15 页，后面的正文没有页）。
// 所以这里每帧派一笔空事务，直到页数和最后一块都落在页内
for (let i = 0; i < 200; i += 1) { editor.view.dispatch(editor.state.tr); await new Promise((r) => requestAnimationFrame(r)); if (i > 3 && pageRects().length && stableCount()) break }
function stableCount() { const n = pageRects().length; same = n === lastN ? same + 1 : 0; lastN = n; return same > 5 }
spike.initialLayoutMs = performance.now() - ti

// 虚拟页：第 k 页正文区 = 上一个空隙块底边（空隙块里含页脚边距、页间空隙、页眉边距；第 1 页是编辑区顶 + 上边距）到这一页空隙块顶边
function pageRects() {
  const dom = editor.view.dom
  const r = dom.getBoundingClientRect()
  const breakers = [...dom.querySelectorAll('#pages .breaker')].map((b) => b.getBoundingClientRect())
  const out = []
  let top = r.top + 18 * MM
  for (const b of breakers) { out.push({ top, bottom: b.top, gapTop: b.top, gapBottom: b.bottom }); top = b.bottom }
  return out
}
function pageOfY(y) { const ps = pageRects(); const i = ps.findIndex((p) => y < p.gapBottom); return i < 0 ? ps.length : i + 1 }
function firstLineTop(el) { const rg = document.createRange(); rg.selectNodeContents(el); const r = [...rg.getClientRects()].find((x) => x.height > 0); return r ? r.top + 1 : el.getBoundingClientRect().top }
// 落在空隙（含上下页边距）里的字：被浮动块盖住或压在空隙上
function charsInGaps() {
  const ps = pageRects(), bad = []
  const rg = document.createRange()
  for (const el of editor.view.dom.querySelectorAll('p, h1, h2, .widget')) {
    if (el.closest('#pages')) continue
    rg.selectNodeContents(el)
    for (const r of rg.getClientRects()) {
      if (r.height <= 0) continue
      const hit = ps.find((p) => r.bottom > p.bottom + 1 && r.top < p.gapBottom - 1)
      if (hit) { bad.push({ text: el.textContent.slice(0, 16), tag: el.tagName, cls: el.className }); break }
    }
  }
  return bad
}
// 构件块（知识框、例题卡、表格、两栏、书写线）有没有被页间空隙穿过
function widgetsAcrossGap() {
  const ps = pageRects()
  return [...editor.view.dom.querySelectorAll('.widget')].map((w) => { const r = w.getBoundingClientRect(); const cross = ps.some((p) => r.top < p.bottom - 1 && r.bottom > p.bottom + 1); return cross ? { kind: w.firstElementChild?.className, h: Math.round(r.height) } : null }).filter(Boolean)
}
function summary() {
  const ps = pageRects()
  const dom = editor.view.dom
  const all = [...dom.querySelectorAll('[data-pid], [data-bid]')].filter((e) => !e.closest('#pages'))
  return ps.map((p, i) => {
    const on = all.filter((e) => { const r = e.getBoundingClientRect(); return r.bottom > p.top && r.top < p.bottom })
    // 最后一行：这一页范围内最靠下的一行字
    const chars = []
    const w = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT)
    const rg = document.createRange()
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (n.parentElement.closest('#pages')) continue
      for (let k = 0; k < n.length; k += 1) { if (/\s/.test(n.data[k])) continue; rg.setStart(n, k); rg.setEnd(n, k + 1); const r = rg.getClientRects()[0]; if (!r || !r.width) continue; const y = (r.top + r.bottom) / 2; if (y > p.top && y < p.bottom) chars.push({ ch: n.data[k], y, x: r.left }) }
    }
    const maxY = Math.max(...chars.map((c) => c.y))
    return { page: i + 1, pids: [...new Set(on.filter((e) => e.dataset.pid).map((e) => e.dataset.pid))], blocks: [...new Set(on.map((e) => e.dataset.bid).filter(Boolean))], lastLine: chars.filter((c) => Math.abs(c.y - maxY) < 6).sort((a, b) => a.x - b.x).map((c) => c.ch).join(''), overflowPx: 0 }
  })
}
function nodeRangeByBid(bid) {
  const out = []
  editor.state.doc.descendants((n, pos) => { if (n.attrs?.bid === bid) { out.push({ pos, size: n.nodeSize, node: n }); return false } return true })
  return out
}
Object.assign(spike, {
  editor, pageRects, pageOfY, charsInGaps, widgetsAcrossGap,
  docText: () => editor.state.doc.textContent,
  virtualPages: true,
  pageCount: () => pageRects().length,
  summary,
  pageOfPid: (pid) => { const el = document.querySelector(`#ed [data-pid="${pid}"]`); return el ? pageOfY(firstLineTop(el)) : 0 },
  pidsOnPage: (n) => { const p = pageRects()[n - 1]; return [...document.querySelectorAll('#ed [data-pid]')].filter((e) => { const r = e.getBoundingClientRect(); return r.bottom > p.top && r.top < p.bottom }).map((e) => e.dataset.pid) },
  placeCaret(pid, where = 'end') {
    const el = document.querySelector(`#ed [data-pid="${pid}"]`)
    if (!el) return false
    const pos = editor.view.posAtDOM(el, 0)
    const node = editor.state.doc.nodeAt(pos - 1)
    editor.commands.setTextSelection(where === 'start' ? pos : pos + node.content.size)
    editor.view.focus()
    el.scrollIntoView({ block: 'center' })
    return true
  },
  insertBlockBefore(bid, type = 'example') {
    const [r] = nodeRangeByBid(bid)
    const tpl = sample.find((b) => b.type === type)
    t0 = performance.now()
    editor.view.dispatch(editor.state.tr.insert(r.pos, editor.schema.nodes.widget.create({ bid: 'n' + Math.random().toString(36).slice(2, 7), data: tpl })))
  },
  deleteBlockById(bid) {
    const rs = nodeRangeByBid(bid)
    t0 = performance.now()
    let tr = editor.state.tr
    for (const r of rs.reverse()) tr = tr.delete(r.pos, r.pos + r.size)
    editor.view.dispatch(tr)
  },
  moveBlockBefore(bid, beforeBid) {
    const rs = nodeRangeByBid(bid)
    t0 = performance.now()
    let tr = editor.state.tr
    const nodes = rs.map((r) => r.node)
    for (const r of [...rs].reverse()) tr = tr.delete(r.pos, r.pos + r.size)
    let at = null
    tr.doc.descendants((n, pos) => { if (at == null && n.attrs?.bid === beforeBid) { at = pos; return false } return at == null })
    editor.view.dispatch(tr.insert(at, nodes))
  },
})
function hud(t) { document.getElementById('hud').textContent = `做法 2b · ${pageRects().length} 页 · ${t}` }
hud(`首排 ${spike.initialLayoutMs.toFixed(0)} ms`)
spike.layoutDone(spike.initialLayoutMs)
spike.ready = true
