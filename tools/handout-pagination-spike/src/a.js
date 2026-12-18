// 做法 1：按块量高度往 A4 页上摆。
// 文档 = 自己的块列表。非文字构件和标题是整块单元，不跨页；正文块按「行」切成若干片段，每个片段是一个
// ProseMirror 视图（Tiptap 的底层），内容是这一块主文档的一个切片。改字时只重新量被改的块，
// 然后从这一块往后重新摆，遇到「位置和原来一样且高度没变」的块就停（后面全都不用动）。
import './common.css'
import { Schema, DOMSerializer, Slice, Fragment, DOMParser as PMDOMParser } from '@tiptap/pm/model'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { EditorView } from '@tiptap/pm/view'
import { keymap } from '@tiptap/pm/keymap'
import { baseKeymap } from '@tiptap/pm/commands'
import { makeSample } from './sample.js'
import { widgetHtml } from './widgets.js'
import { installProbe, pageSummary } from './probe.js'

const spike = installProbe('A 按块摆放')
const params = new URLSearchParams(location.search)
const PAGES = Number(params.get('n') || 4)

const schema = new Schema({
  nodes: {
    doc: { content: 'paragraph+' },
    paragraph: {
      content: 'inline*', group: 'block',
      attrs: { pid: { default: null }, cont: { default: false }, splitEnd: { default: false } },
      parseDOM: [{ tag: 'p', getAttrs: (d) => ({ pid: d.dataset.pid || null }) }],
      toDOM: (n) => ['p', { 'data-pid': n.attrs.pid, class: [n.attrs.cont ? 'cont' : '', n.attrs.splitEnd ? 'split-end' : ''].join(' ').trim() || null }, 0],
    },
    text: { group: 'inline' },
  },
  marks: {
    bold: { parseDOM: [{ tag: 'b' }], toDOM: () => ['b', 0] },
    en: { parseDOM: [{ tag: 'span[lang=en]' }], toDOM: () => ['span', { lang: 'en' }, 0] },
  },
})
const serializer = DOMSerializer.fromSchema(schema)

function parseParas(paras, pids) {
  const div = document.createElement('div')
  div.innerHTML = paras.map((h, i) => `<p data-pid="${pids[i]}">${h}</p>`).join('')
  return PMDOMParser.fromSchema(schema).parse(div)
}

// ---------- 文档模型 ----------
const sample = makeSample(PAGES)
const blocks = sample.map((b) => ({ ...b, doc: b.type === 'text' ? parseParas(b.paras, b.pids) : null, h: 0, dirty: true }))

// ---------- 页面骨架 ----------
document.body.innerHTML = `<div id="hud"></div><div id="measure" class="doc-content" style="position:absolute;left:-10000px;top:0;width:170mm;visibility:hidden"></div><div id="pages" style="padding-top:10mm"></div>`
const measureRoot = document.getElementById('measure')
const pagesRoot = document.getElementById('pages')
const BODY_H = (297 - 18 - 20) * 96 / 25.4 // 正文区高度（px）
const sheets = []
function sheet(i) {
  while (sheets.length <= i) {
    const s = document.createElement('section')
    s.className = 'sheet'
    s.innerHTML = `<div class="sheet-body doc-content"></div><div class="folio">${sheets.length + 1}</div>`
    pagesRoot.append(s)
    sheets.push(s)
  }
  return sheets[i]
}
function trimSheets(n) { while (sheets.length > n) sheets.pop().remove() }

// ---------- 量高度 ----------
function unitShell(b) {
  const el = document.createElement('div')
  el.className = 'unit'
  el.style.display = 'flow-root'
  el.dataset.bid = b.id
  return el
}
function measureBlock(b) {
  if (!b.mEl) { b.mEl = unitShell(b); measureRoot.append(b.mEl) }
  if (b.type === 'text') {
    b.mEl.replaceChildren(serializer.serializeFragment(b.doc.content))
  } else if (b.type === 'heading') {
    b.mEl.innerHTML = `<h${b.level}>${b.text}</h${b.level}>`
  } else {
    b.mEl.innerHTML = widgetHtml(b)
  }
  b.h = b.mEl.getBoundingClientRect().height
  b.dirty = false
}

// 正文块：在可用高度 avail 内能放到哪一行。返回 { y: 切口高度, pos: 主文档里的位置 }，放不下一行返回 null
function textBreak(b, startY, avail) {
  const top = b.mEl.getBoundingClientRect().top
  const limit = startY + avail
  const ps = [...b.mEl.children]
  let pos = 0
  for (let i = 0; i < ps.length; i += 1) {
    const node = b.doc.child(i)
    const p = ps[i]
    const r = p.getBoundingClientRect()
    const pTop = r.top - top, pBot = r.bottom - top
    const mb = parseFloat(getComputedStyle(p).marginBottom)
    if (pBot <= startY + 0.5) { pos += node.nodeSize; continue }
    if (pBot + mb <= limit + 0.5) { pos += node.nodeSize; continue }
    if (pBot <= limit + 0.5) { return { y: pBot + mb, pos: pos + node.nodeSize } }
    // 这一段跨过切口：按字二分，找最后一个底边不超过切口的字
    const chars = charIndex(p)
    let lo = 0, hi = chars.length - 1, best = -1
    const startLineIdx = pTop >= startY - 0.5 ? 0 : null
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const rr = chars.rect(mid)
      if (rr.bottom - top <= limit + 0.5) { best = mid; lo = mid + 1 } else hi = mid - 1
    }
    if (best < 0) return pos === 0 && startY === 0 ? null : (startLineIdx === 0 || pTop >= startY ? { y: pTop, pos } : null)
    // best 所在行的行底 → 下一行第一个字
    const lineBottom = chars.rect(best).bottom
    let k = best + 1
    while (k < chars.length && chars.rect(k).top < lineBottom - 2) k += 1
    if (k >= chars.length) return { y: pBot + mb, pos: pos + node.nodeSize }
    const lineTopNext = chars.rect(k).top - top
    if (lineTopNext <= startY + 0.5) return null
    return { y: lineTopNext, pos: pos + 1 + k }
  }
  return { y: b.h, pos: b.doc.content.size }
}
// 一个段落里第 i 个字（PM 文字偏移）的矩形
function charIndex(p) {
  const nodes = []
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT)
  let total = 0
  for (let n = walker.nextNode(); n; n = walker.nextNode()) { nodes.push([n, total]); total += n.length }
  const rg = document.createRange()
  return {
    length: total,
    rect(i) {
      let j = nodes.length - 1
      while (nodes[j][1] > i) j -= 1
      const [n, off] = nodes[j]
      rg.setStart(n, i - off); rg.setEnd(n, i - off + 1)
      const rs = rg.getClientRects()
      return rs[rs.length - 1] || rg.getBoundingClientRect()
    },
  }
}

// ---------- 摆放 ----------
// placement[i] = { page, y, frags: [{ page, y, fromY, toY, from, to }] }
let placement = []
function place(fromIdx) {
  let page = 0, y = 0
  if (fromIdx > 0) { const p = placement[fromIdx - 1]; const last = p.frags[p.frags.length - 1]; page = last.page; y = last.y + (last.toY - last.fromY) }
  const next = []
  for (let i = fromIdx; i < blocks.length; i += 1) {
    const b = blocks[i]
    if (b.dirty) measureBlock(b)
    if (b.pageBreak && y > 0) { page += 1; y = 0 }
    const old = placement[i]
    // 提前停：起点和原来一样、块没变 → 后面全部不动
    if (old && !b.changed && old.page === page && Math.abs(old.y - y) < 0.01 && i > fromIdx) {
      for (let j = i; j < blocks.length; j += 1) next.push(placement[j])
      placement = placement.slice(0, fromIdx).concat(next)
      return { stoppedAt: i }
    }
    b.changed = false
    const frags = []
    if (b.type !== 'text') {
      let h = b.h
      // 标题和后面一个单元同页（粗估：标题下面至少还要放得下 60px）
      const need = b.type === 'heading' ? h + 60 : h
      if (y > 0 && y + need > BODY_H) { page += 1; y = 0 }
      frags.push({ page, y, fromY: 0, toY: h })
      y += h
    } else {
      let fromY = 0, from = 0
      while (true) {
        const avail = BODY_H - y
        if (b.h - fromY <= avail + 0.5) { frags.push({ page, y, fromY, toY: b.h, from, to: b.doc.content.size }); y += b.h - fromY; break }
        const br = textBreak(b, fromY, avail)
        if (!br || br.pos <= from) { if (y === 0) { /* 一行都放不下：硬放 */ frags.push({ page, y, fromY, toY: b.h, from, to: b.doc.content.size }); y += b.h - fromY; break } page += 1; y = 0; continue }
        frags.push({ page, y, fromY, toY: br.y, from, to: br.pos })
        fromY = br.y; from = br.pos; page += 1; y = 0
      }
    }
    next.push({ page: frags[0].page, y: frags[0].y, frags })
  }
  placement = placement.slice(0, fromIdx).concat(next)
  return { stoppedAt: blocks.length }
}

// ---------- 把摆放结果落到 DOM ----------
function render(fromIdx, toIdx) {
  for (let i = fromIdx; i < toIdx; i += 1) {
    const b = blocks[i]
    const pl = placement[i]
    if (b.type !== 'text') {
      if (!b.el) { b.el = unitShell(b); b.el.innerHTML = b.mEl.innerHTML; b.el.contentEditable = 'false'; b.el.style.position = 'absolute'; b.el.style.left = '0'; b.el.style.right = '0' }
      const f = pl.frags[0]
      const body = sheet(f.page).firstElementChild
      if (b.el.parentNode !== body) body.append(b.el)
      b.el.style.top = f.y + 'px'
      continue
    }
    renderTextFrags(b, pl.frags)
  }
  const pages = placement.length ? Math.max(...placement.map((p) => p.frags[p.frags.length - 1].page)) + 1 : 1
  for (let i = 0; i < pages; i += 1) sheet(i)
  trimSheets(pages)
}

function fragDoc(b, f) {
  const midStart = f.from > 0 && !isBoundary(b.doc, f.from)
  const midEnd = f.to < b.doc.content.size && !isBoundary(b.doc, f.to)
  let content = b.doc.slice(f.from, f.to).content
  // 切开的段落：开头那段不缩进，结尾那段两端对齐
  const arr = []
  content.forEach((n, _, idx) => {
    let attrs = n.attrs
    if (idx === 0 && midStart) attrs = { ...attrs, cont: true }
    if (idx === content.childCount - 1 && midEnd) attrs = { ...attrs, splitEnd: true }
    arr.push(attrs === n.attrs ? n : n.type.create(attrs, n.content, n.marks))
  })
  return { doc: schema.node('doc', null, Fragment.fromArray(arr.length ? arr : [schema.node('paragraph')])), openStart: midStart ? 1 : 0, openEnd: midEnd ? 1 : 0 }
}
function isBoundary(doc, pos) { const $p = doc.resolve(pos); return $p.depth === 0 }

let selection = null // { bid, pos } 主文档里的光标
function renderTextFrags(b, frags) {
  b.views ||= []
  frags.forEach((f, k) => {
    const fd = fragDoc(b, f)
    let v = b.views[k]
    if (!v) {
      const wrap = unitShell(b)
      wrap.style.position = 'absolute'; wrap.style.left = '0'; wrap.style.right = '0'
      v = new EditorView(wrap, { state: EditorState.create({ doc: fd.doc, plugins: plugins() }), dispatchTransaction: (tr) => onTr(b, v, tr) })
      v.wrap = wrap
      b.views[k] = v
    } else if (!v.frag || v.frag.from !== f.from || v.frag.to !== f.to || !v.state.doc.eq(fd.doc)) {
      v.updateState(EditorState.create({ doc: fd.doc, plugins: v.state.plugins }))
    }
    v.frag = { ...f, openStart: fd.openStart, openEnd: fd.openEnd }
    const body = sheet(f.page).firstElementChild
    if (v.wrap.parentNode !== body) body.append(v.wrap)
    v.wrap.style.top = f.y + 'px'
  })
  while (b.views.length > frags.length) { const v = b.views.pop(); v.wrap.remove(); v.destroy() }
}

// ---------- 编辑 ----------
const undoStack = [], redoStack = []
function onTr(b, v, tr) {
  if (!tr.docChanged) { v.updateState(v.state.apply(tr)); syncSelFrom(b, v); return }
  const t0 = performance.now()
  undoStack.push({ bid: b.id, doc: b.doc, sel: selection }); redoStack.length = 0
  const ns = v.state.apply(tr)
  v.updateState(ns)
  const f = v.frag
  // 片段里的 cont / splitEnd 只是显示用，写回主文档前去掉
  const clean = []
  ns.doc.content.forEach((n) => clean.push(n.attrs.cont || n.attrs.splitEnd ? n.type.create({ ...n.attrs, cont: false, splitEnd: false }, n.content, n.marks) : n))
  const slice = new Slice(Fragment.fromArray(clean), f.openStart, f.openEnd)
  b.doc = b.doc.replace(f.from, f.to, slice)
  v.frag = { ...f, to: f.from + ns.doc.content.size - f.openStart - f.openEnd }
  selection = { bid: b.id, pos: f.from + ns.selection.head - f.openStart }
  // 输入法候选期间不重排：重建片段会打断候选（实测会把半截拼音提交上去），等 compositionend 再排
  if (v.composing) { pendingReflow.set(b, t0); return }
  reflowBlock(b, t0)
}
const pendingReflow = new Map()
document.addEventListener('compositionend', () => {
  // PM 在 compositionend 之后才把最后一笔交给 dispatch，下一拍再排
  setTimeout(() => { for (const [b, t0] of pendingReflow) reflowBlock(b, t0); pendingReflow.clear() }, 0)
}, true)
function syncSelFrom(b, v) { selection = { bid: b.id, pos: v.frag.from + v.state.selection.head - v.frag.openStart } }

function reflowBlock(b, t0 = performance.now()) {
  const i = blocks.indexOf(b)
  b.dirty = true; b.changed = true
  const { stoppedAt } = place(i)
  render(i, stoppedAt)
  spike.lastReplaced = stoppedAt - i
  restoreSelection()
  spike.layoutDone(performance.now() - t0)
  hud(`改动排版 ${(performance.now() - t0).toFixed(1)} ms，重摆 ${stoppedAt - i} 块`)
}
function restoreSelection() {
  if (!selection) return
  const b = blocks.find((x) => x.id === selection.bid)
  if (!b || !b.views) return
  const v = b.views.find((x) => selection.pos >= x.frag.from && selection.pos <= x.frag.to && !(selection.pos === x.frag.to && x !== b.views[b.views.length - 1] && x.frag.openEnd === 0)) || b.views[b.views.length - 1]
  const local = Math.max(1, Math.min(v.state.doc.content.size - 1, selection.pos - v.frag.from + v.frag.openStart))
  const sel = TextSelection.create(v.state.doc, local)
  if (!v.state.selection.eq(sel)) v.updateState(v.state.apply(v.state.tr.setSelection(sel)))
  if (!v.hasFocus()) v.focus()
}

function undo() { const e = undoStack.pop(); if (!e) return true; const b = blocks.find((x) => x.id === e.bid); redoStack.push({ bid: b.id, doc: b.doc, sel: selection }); b.doc = e.doc; selection = e.sel; reflowBlock(b); return true }
function redo() { const e = redoStack.pop(); if (!e) return true; const b = blocks.find((x) => x.id === e.bid); undoStack.push({ bid: b.id, doc: b.doc, sel: selection }); b.doc = e.doc; selection = e.sel; reflowBlock(b); return true }

// 片段之间上下键：在最后一行按下 → 下一个片段（可能在下一页）同一横坐标
function crossFrag(dir) {
  return (state, dispatch, view) => {
    if (!view.endOfTextblock(dir > 0 ? 'down' : 'up')) return false
    const $h = state.selection.$head
    const idx = $h.index(0)
    if (dir > 0 ? idx < state.doc.childCount - 1 : idx > 0) return false
    const all = blocks.filter((b) => b.views).flatMap((b) => b.views)
    const target = all[all.indexOf(view) + dir]
    if (!target) return false
    const x = view.coordsAtPos(state.selection.head).left
    const r = target.dom.getBoundingClientRect()
    const y = dir > 0 ? r.top + 4 : r.bottom - 4
    target.dom.scrollIntoView({ block: 'nearest' })
    const hit = target.posAtCoords({ left: x, top: dir > 0 ? target.dom.getBoundingClientRect().top + 4 : target.dom.getBoundingClientRect().bottom - 4 })
    const pos = hit ? hit.pos : (dir > 0 ? 1 : target.state.doc.content.size - 1)
    target.updateState(target.state.apply(target.state.tr.setSelection(TextSelection.create(target.state.doc, pos))))
    target.focus()
    const tb = blocks.find((b) => b.views && b.views.includes(target)); syncSelFrom(tb, target)
    return true
  }
}
// 片段开头按退格、片段末尾按 Delete：落到主文档上删
function crossDelete(dir) {
  return (state, dispatch, view) => {
    const s = state.selection
    if (!s.empty) return false
    const atStart = s.head <= 1 && dir < 0, atEnd = s.head >= state.doc.content.size - 1 && dir > 0
    if (!atStart && !atEnd) return false
    const b = blocks.find((x) => x.views && x.views.includes(view))
    const f = view.frag
    if ((dir < 0 && f.openStart === 0) || (dir > 0 && f.openEnd === 0)) return false
    const mpos = f.from + s.head - f.openStart
    undoStack.push({ bid: b.id, doc: b.doc, sel: selection }); redoStack.length = 0
    b.doc = dir < 0 ? b.doc.replace(mpos - 1, mpos, Slice.empty) : b.doc.replace(mpos, mpos + 1, Slice.empty)
    selection = { bid: b.id, pos: dir < 0 ? mpos - 1 : mpos }
    reflowBlock(b)
    return true
  }
}
function plugins() {
  return [keymap({ 'Mod-z': undo, 'Mod-y': redo, 'Shift-Mod-z': redo, ArrowDown: crossFrag(1), ArrowUp: crossFrag(-1), Backspace: crossDelete(-1), Delete: crossDelete(1) }), keymap(baseKeymap)]
}

// ---------- 块操作 ----------
function relayoutFrom(i, t0) {
  const { stoppedAt } = place(i)
  render(i, stoppedAt)
  spike.lastReplaced = stoppedAt - i
  spike.layoutDone(performance.now() - t0)
}
const api = {
  insertBlock(i, type = 'example') {
    const t0 = performance.now()
    const tpl = sample.find((b) => b.type === type)
    blocks.splice(i, 0, { ...tpl, id: 'n' + Math.random().toString(36).slice(2, 7), dirty: true, changed: true })
    placement.splice(i, 0, null)
    relayoutFrom(i, t0)
  },
  deleteBlock(i) {
    const t0 = performance.now()
    const [b] = blocks.splice(i, 1)
    placement.splice(i, 1)
    b.el?.remove(); b.mEl?.remove(); b.views?.forEach((v) => { v.wrap.remove(); v.destroy() })
    if (blocks[i]) blocks[i].changed = true
    relayoutFrom(i, t0)
  },
  moveBlock(from, to) {
    const t0 = performance.now()
    const [b] = blocks.splice(from, 1)
    const [p] = placement.splice(from, 1)
    blocks.splice(to, 0, b); placement.splice(to, 0, p)
    b.changed = true
    const lo = Math.min(from, to)
    if (blocks[lo]) blocks[lo].changed = true
    if (blocks[from]) blocks[from].changed = true
    relayoutFrom(lo, t0)
  },
  insertBlockBefore(bid, type) { api.insertBlock(blocks.findIndex((b) => b.id === bid), type) },
  deleteBlockById(bid) { api.deleteBlock(blocks.findIndex((b) => b.id === bid)) },
  moveBlockBefore(bid, beforeBid) { const from = blocks.findIndex((b) => b.id === bid); let to = blocks.findIndex((b) => b.id === beforeBid); if (from < to) to -= 1; api.moveBlock(from, to) },
  pageCount: () => sheets.length,
  summary: () => pageSummary(sheets, (s) => s.firstElementChild),
  pageOfPid(pid) { const s = sheets.findIndex((x) => x.querySelector(`[data-pid="${pid}"]`)); return s + 1 },
  pidsOnPage(n) { return [...new Set([...sheets[n - 1].querySelectorAll('[data-pid]')].map((e) => e.dataset.pid))] },
  // 把光标放进某段（start / end），真实按键由测量脚本发
  placeCaret(pid, where = 'end') {
    for (const b of blocks) {
      if (!b.doc) continue
      let pos = 0, found = null
      b.doc.forEach((n, off) => { if (n.attrs.pid === pid && found == null) found = where === 'start' ? off + 1 : off + n.nodeSize - 1; pos = off })
      if (found == null) continue
      selection = { bid: b.id, pos: found }
      restoreSelection()
      const v = b.views.find((x) => x.hasFocus())
      v?.dom.scrollIntoView({ block: 'center' })
      return true
    }
    return false
  },
  lastBlockOfPid(pid) { return blocks.find((b) => b.pids?.includes(pid))?.id },
  blockIndex(id) { return blocks.findIndex((b) => b.id === id) },
  blockCount: () => blocks.length,
  docText: () => blocks.filter((b) => b.doc).map((b) => b.doc.textContent).join('\n'),
  pageSel: '.sheet', clipSel: '.sheet-body',
}
Object.assign(spike, api)

function hud(t) { document.getElementById('hud').textContent = `做法 1 · ${sheets.length} 页 · ${t}` }

// ---------- 启动 ----------
;(async () => {
  await Promise.all(['400 16px Termes', '700 16px Termes', '400 16px SHS', '700 16px SHS'].map((f) => document.fonts.load(f, '字a')))
  await document.fonts.ready
  const t0 = performance.now()
  place(0)
  render(0, blocks.length)
  hud(`首排 ${(performance.now() - t0).toFixed(0)} ms`)
  spike.initialLayoutMs = performance.now() - t0
  spike.layoutDone(spike.initialLayoutMs)
  spike.ready = true
})()
