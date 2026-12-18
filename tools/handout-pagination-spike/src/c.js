// 做法 3：编辑区是普通流式文档（一个 Tiptap），右边的纸面预览每次改动后用 Paged.js 0.4.3 整篇重排。
// 重排期间又有改动时只记一笔，排完再排一次（不会排队排很多次）。
import './common.css'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Previewer } from 'pagedjs'
import { makeSample } from './sample.js'
import { Ids, En, Widget, sampleToHtml } from './tiptapShared.js'
import { installProbe, pageSummary } from './probe.js'

const spike = installProbe('C Paged.js 整篇重排')
const PAGES = Number(new URLSearchParams(location.search).get('n') || 4)
const sample = makeSample(PAGES)
document.body.innerHTML = `<div id="hud"></div><div style="display:flex;gap:8px;align-items:flex-start">
  <div id="edpane" style="flex:none;width:170mm;padding:10mm 6px;background:#fff;height:calc(100vh - 20mm);overflow:auto"><div id="ed" class="doc-content flow"></div></div>
  <div id="preview" style="flex:none;height:100vh;overflow:auto"></div></div>`

const PAGED_CSS = `
@page { size: A4; margin: 18mm 20mm 20mm; @bottom-center { content: counter(page); font-size: 9pt; color: #666; } }
h1.pb { break-before: page; }
.widget, h1, h2 { break-inside: avoid; }
h1, h2 { break-after: avoid; }
`
await Promise.all(['400 16px Termes', '700 16px Termes', '400 16px SHS', '700 16px SHS'].map((f) => document.fonts.load(f, '字a')))
await document.fonts.ready

const editor = new Editor({ element: document.getElementById('ed'), extensions: [StarterKit, Ids, En, Widget], content: sampleToHtml(sample) })
const renderTo = document.createElement('div')
renderTo.className = 'doc-content'
document.getElementById('preview').append(renderTo)

let renderToRef = renderTo
const pagesEls = () => [...renderToRef.querySelectorAll('.pagedjs_page')]
let running = false, dirty = false, prev = null, t0 = 0
async function reflow() {
  if (running) { dirty = true; return }
  running = true
  spike.layoutStart()
  const start = t0 || performance.now(); t0 = 0
  const tpl = document.createElement('template')
  tpl.innerHTML = editor.getHTML()
  prev?.polisher?.destroy?.()
  const pv = new Previewer()
  prev = pv
  const fresh = document.createElement('div')
  fresh.className = 'doc-content'
  fresh.style.cssText = 'position:absolute;visibility:hidden;left:0;top:0'
  document.getElementById('preview').append(fresh)
  // 在隐藏层里排好再一次换上，避免排版中途闪屏
  await pv.preview(tpl.content, [{ [location.href + '#paged']: PAGED_CSS }], fresh)
  fresh.style.cssText = ''
  renderToRef.replaceWith(fresh)
  renderToRef = fresh
  running = false
  const ms = performance.now() - start
  spike.layoutDone(ms)
  hud(`整篇重排 ${ms.toFixed(0)} ms`)
  if (dirty) { dirty = false; reflow() }
}
editor.on('beforeTransaction', ({ transaction }) => { if (!t0 && transaction.docChanged) t0 = performance.now() })
editor.on('update', () => reflow())

const ti = performance.now()
await reflow()
spike.initialLayoutMs = performance.now() - ti
function nodeRangeByBid(bid) {
  const out = []
  editor.state.doc.descendants((n, pos) => { if (n.attrs?.bid === bid) { out.push({ pos, size: n.nodeSize, node: n }); return false } return true })
  return out
}
Object.assign(spike, {
  editor,
  docText: () => editor.state.doc.textContent,
  pageSel: '.pagedjs_page', clipSel: '.pagedjs_page_content',
  pageCount: () => pagesEls().length,
  summary: () => pageSummary(pagesEls(), (p) => p.querySelector('.pagedjs_page_content')),
  pageOfPid: (pid) => pagesEls().findIndex((p) => p.querySelector(`[data-pid="${pid}"]`)) + 1,
  pidsOnPage: (n) => [...new Set([...pagesEls()[n - 1].querySelectorAll('[data-pid]')].map((e) => e.dataset.pid))],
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
function hud(t) { document.getElementById('hud').textContent = `做法 3 · ${pagesEls().length} 页 · ${t}` }
spike.ready = true
