// 讲义台的 ProseMirror schema（BUB-535）。
// - 文字块：doc 里只有一行字（一个段落或一个标题），回车分块。
// - 构件的一栏、文本框：fdoc，几段字（回车分段，不分块）。
// 画出来的标签和类名必须和 shared/handout/handoutHtml.mjs 的静态 HTML 一样，量的高度才对得上画的高度。
import { Fragment, Schema, type Mark, type Node as PMNode } from 'prosemirror-model'
import { HANDOUT_MARK_ORDER, HANDOUT_MARK_TAGS } from '../../../../shared/handout/handoutHtml.mjs'
import type { HandoutBlock, HandoutMark, HandoutParas, HandoutRun } from '../../../../shared/handout/handoutRecipe.mjs'

const markSpecs = Object.fromEntries(HANDOUT_MARK_ORDER.map((mark) => {
  const [tag, className] = HANDOUT_MARK_TAGS[mark]
  if (mark === 'note') {
    return [mark, {
      attrs: { n: { default: '' } },
      // 同一处加注的字连成一段（相邻两段注不同就是两处）。
      excludes: 'note',
      parseDOM: [{ tag: `${tag}.${className}`, getAttrs: (dom: HTMLElement) => ({ n: dom.getAttribute('data-note') ?? '' }) }],
      toDOM: (m: Mark) => [tag, { class: className, 'data-note': m.attrs.n }, 0] as [string, ...unknown[]],
    }]
  }
  return [mark, {
    parseDOM: [{ tag: className ? `${tag}.${className}` : tag }],
    toDOM: () => (className ? [tag, { class: className }, 0] : [tag, 0]) as [string, ...unknown[]],
  }]
}))

export const handoutSchema = new Schema({
  nodes: {
    doc: { content: 'textblock' },
    fdoc: { content: 'paragraph+' },
    paragraph: {
      group: 'textblock',
      content: 'text*',
      marks: '_',
      parseDOM: [{ tag: 'p' }],
      // 整段加粗的段（段标题、题号行）加 hd-p--label：和服务端 PDF（handoutFieldHtml / handoutParaIsLabel）同一判断。
      toDOM: (node) => {
        const texts: { bold: boolean }[] = []
        node.forEach((child) => { if (child.text?.trim()) texts.push({ bold: child.marks.some(mark => mark.type.name === 'b') }) })
        return ['p', { class: texts.length && texts.every(text => text.bold) ? 'hd-p hd-p--label' : 'hd-p' }, 0]
      },
    },
    heading: {
      group: 'textblock',
      content: 'text*',
      marks: '_',
      attrs: { level: { default: 2 } },
      parseDOM: [{ tag: 'h1', attrs: { level: 1 } }, { tag: 'h2', attrs: { level: 2 } }],
      toDOM: node => [node.attrs.level === 1 ? 'h1' : 'h2', { class: `hd-h hd-h${node.attrs.level}` }, 0],
    },
    text: {},
  },
  marks: markSpecs,
})

export function runsToFragment(runs: HandoutRun[]): Fragment {
  return Fragment.fromArray(runs.filter(run => run.t).map(run => handoutSchema.text(
    run.t,
    (run.m ?? []).map(mark => (mark === 'note' ? handoutSchema.marks.note.create({ n: run.n ?? '' }) : handoutSchema.marks[mark].create())),
  )))
}

export function fragmentToRuns(fragment: Fragment): HandoutRun[] {
  const runs: HandoutRun[] = []
  fragment.forEach((node) => {
    if (!node.isText || !node.text) return
    const marks = node.marks.map((mark: Mark) => mark.type.name as HandoutMark)
    const note = node.marks.find(mark => mark.type.name === 'note')?.attrs.n as string | undefined
    runs.push({ t: node.text, ...(marks.length ? { m: marks } : {}), ...(note ? { n: note } : {}) })
  })
  return runs
}

/** 文字块的 ProseMirror 文档。 */
export function blockDoc(block: HandoutBlock): PMNode {
  const text = block.type === 'heading' || block.type === 'text' ? block.text : []
  const content = runsToFragment(text)
  const textblock = block.type === 'heading'
    ? handoutSchema.nodes.heading.create({ level: block.level }, content)
    : handoutSchema.nodes.paragraph.create(null, content)
  return handoutSchema.nodes.doc.create(null, textblock)
}

/** 一栏（几段字）的文档。 */
export function parasDoc(paras: HandoutParas): PMNode {
  const list = paras.length ? paras : [[]]
  return handoutSchema.nodes.fdoc.create(null, list.map(runs => handoutSchema.nodes.paragraph.create(null, runsToFragment(runs))))
}

export function docParas(doc: PMNode): HandoutParas {
  const out: HandoutParas = []
  doc.forEach(node => out.push(fragmentToRuns(node.content)))
  return out.length ? out : [[]]
}

/** 只该有一段的栏（标题、例号、出处）：多段并成一段。 */
export function docLine(doc: PMNode): HandoutRun[] {
  const paras = docParas(doc)
  return paras.flatMap((runs, index) => (index ? [{ t: ' ' }, ...runs] : runs))
}

export function emptyTextDoc(kind: 'h1' | 'h2' | 'text' = 'text'): PMNode {
  const node = kind === 'text' ? handoutSchema.nodes.paragraph.create() : handoutSchema.nodes.heading.create({ level: kind === 'h1' ? 1 : 2 })
  return handoutSchema.nodes.doc.create(null, node)
}
