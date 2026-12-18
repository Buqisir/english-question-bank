// 做法 2：整篇一个 Tiptap（ProseMirror）文档，用社区分页扩展 hugs7/tiptap-extension-pagination（npm 2.1.4）。
// 注意：这个扩展不是「装饰插空隙」，而是每次改动后量所有顶层块高度、把整篇文档重建成 page>body>块 的节点树再替换。
import './common.css'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import PaginationExtension, { PageNode, HeaderFooterNode, BodyNode } from 'tiptap-extension-pagination'
import { makeSample } from './sample.js'
import { Ids, En, Widget, sampleToHtml } from './tiptapShared.js'
import { installProbe, pageSummary } from './probe.js'

const spike = installProbe('B 整篇 ProseMirror（hugs7 分页扩展）')
const PAGES = Number(new URLSearchParams(location.search).get('n') || 4)
const sample = makeSample(PAGES)
document.body.innerHTML = '<div id="hud"></div><div id="ed" class="doc-content" style="padding:10mm 0"></div>'

await Promise.all(['400 16px Termes', '700 16px Termes', '400 16px SHS', '700 16px SHS'].map((f) => document.fonts.load(f, '字a')))
await document.fonts.ready

let t0 = 0, scheduled = false
const editor = new Editor({
  element: document.getElementById('ed'),
  extensions: [
    StarterKit, Ids, En, Widget,
    PaginationExtension.configure({
      defaultPaperSize: 'A4',
      defaultMarginConfig: { top: 18, right: 20, bottom: 20, left: 20 },
      defaultPageBorders: { top: 0, right: 0, bottom: 0, left: 0 },
      pageAmendmentOptions: { enableHeader: false, enableFooter: false },
    }),
    PageNode, HeaderFooterNode, BodyNode,
  ],
  content: sampleToHtml(sample),
})
editor.on('beforeTransaction', ({ transaction }) => { if (!t0 && transaction.docChanged) t0 = performance.now() })
editor.on('transaction', ({ transaction }) => {
  if (!transaction.docChanged || scheduled) return
  scheduled = true
  queueMicrotask(() => { scheduled = false; const ms = performance.now() - t0; t0 = 0; spike.layoutDone(ms); hud(`改动排版 ${ms.toFixed(1)} ms`) })
})
const ti = performance.now()
editor.view.dispatch(editor.state.tr.setMeta('init', true)) // 扩展只在 view.update 里分页，创建后要踢一下
// configure 里的页边距对已建的 body 节点不生效，要再下一次命令；第一次分页时块还没装进 body，量的宽度不对，
// 也要靠这次改动再分一次页才收敛（这两点都是实测出来的扩展行为）
editor.commands.setDocumentPageMargins({ top: 18, right: 20, bottom: 20, left: 20 })
spike.initPasses = 2
spike.initialLayoutMs = performance.now() - ti

const pagesEls = () => [...document.querySelectorAll('#ed [data-page]')]
function nodeRangeByBid(bid) {
  const out = []
  editor.state.doc.descendants((n, pos) => { if (n.attrs?.bid === bid && n.type.name !== 'page') { out.push({ pos, size: n.nodeSize, node: n }); return false } return true })
  return out
}
Object.assign(spike, {
  editor,
  docText: () => editor.state.doc.textContent,
  pageSel: '#ed [data-page]', clipSel: '[data-page-body]',
  pageCount: () => pagesEls().length,
  summary: () => pageSummary(pagesEls(), (p) => p.querySelector('[data-page-body]')),
  pageOfPid: (pid) => pagesEls().findIndex((p) => p.querySelector(`[data-pid="${pid}"]`)) + 1,
  pidsOnPage: (n) => [...new Set([...pagesEls()[n - 1].querySelectorAll('[data-pid]')].map((e) => e.dataset.pid))],
  placeCaret(pid, where = 'end') {
    const el = document.querySelector(`#ed [data-pid="${pid}"]`)
    if (!el) return false
    const pos = editor.view.posAtDOM(el, 0)
    const node = editor.state.doc.nodeAt(pos - 1)
    const target = where === 'start' ? pos : pos + node.content.size
    editor.commands.setTextSelection(target)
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
    tr.doc.descendants((n, pos) => { if (at == null && n.attrs?.bid === beforeBid && n.type.name !== 'page') { at = pos; return false } return at == null })
    tr = tr.insert(at, nodes)
    editor.view.dispatch(tr)
  },
})
function hud(t) { document.getElementById('hud').textContent = `做法 2 · ${pagesEls().length} 页 · ${t}` }
hud(`首排 ${spike.initialLayoutMs.toFixed(0)} ms`)
spike.layoutDone(spike.initialLayoutMs)
spike.ready = true
