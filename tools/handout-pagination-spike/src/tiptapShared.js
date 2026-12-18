// 做法 2、3 共用的 Tiptap 扩展：段落带 pid、标题带 bid、非文字构件是一个原子节点（widget）
import { Node, Extension, Mark } from '@tiptap/core'
import { widgetHtml } from './widgets.js'

export const Ids = Extension.create({
  name: 'ids',
  addGlobalAttributes() {
    return [{
      types: ['paragraph', 'heading'],
      attributes: {
        pid: { default: null, parseHTML: (e) => e.getAttribute('data-pid'), renderHTML: (a) => (a.pid ? { 'data-pid': a.pid } : {}) },
        bid: { default: null, parseHTML: (e) => e.getAttribute('data-bid'), renderHTML: (a) => (a.bid ? { 'data-bid': a.bid } : {}) },
        pageBreak: { default: false, parseHTML: (e) => e.classList.contains('pb'), renderHTML: (a) => (a.pageBreak ? { class: 'pb' } : {}) },
      },
    }]
  },
})

export const En = Mark.create({
  name: 'en',
  parseHTML: () => [{ tag: 'span[lang=en]' }],
  renderHTML: () => ['span', { lang: 'en' }, 0],
})

export const Widget = Node.create({
  name: 'widget',
  group: 'block',
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return { bid: { default: null }, data: { default: null } }
  },
  parseHTML: () => [{ tag: 'div[data-widget]', getAttrs: (e) => ({ bid: e.getAttribute('data-bid'), data: JSON.parse(e.getAttribute('data-widget')) }) }],
  renderHTML({ node }) {
    const dom = document.createElement('div')
    dom.setAttribute('data-widget', JSON.stringify(node.attrs.data))
    dom.setAttribute('data-bid', node.attrs.bid)
    dom.className = 'widget'
    dom.contentEditable = 'false'
    dom.innerHTML = widgetHtml(node.attrs.data)
    return dom
  },
})

// 样本块列表 → 一整篇 HTML（做法 2、3 的初始内容）
export function sampleToHtml(blocks) {
  return blocks.map((b) => {
    if (b.type === 'heading') return `<h${b.level} data-bid="${b.id}"${b.pageBreak ? ' class="pb"' : ''}>${b.text}</h${b.level}>`
    if (b.type === 'text') return b.paras.map((p, i) => `<p data-pid="${b.pids[i]}" data-bid="${b.id}">${p}</p>`).join('')
    return `<div data-widget='${JSON.stringify(b).replace(/'/g, '&#39;')}' data-bid="${b.id}"></div>`
  }).join('')
}
