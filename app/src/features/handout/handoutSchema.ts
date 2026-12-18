// 讲义台文字块的 ProseMirror schema（BUB-535）。收紧到只有一行字：一块 = 一个段落或一个标题，回车分块。
// 画出来的标签和类名必须和 shared/handout/handoutHtml.mjs 的静态 HTML 一样，量的高度才对得上画的高度。
import { Fragment, Schema, type Mark, type Node as PMNode } from 'prosemirror-model'
import { HANDOUT_MARK_ORDER, HANDOUT_MARK_TAGS } from '../../../../shared/handout/handoutHtml.mjs'
import type { HandoutBlock, HandoutMark, HandoutRun } from '../../../../shared/handout/handoutRecipe.mjs'

const markSpecs = Object.fromEntries(HANDOUT_MARK_ORDER.map((mark) => {
  const [tag, className] = HANDOUT_MARK_TAGS[mark]
  return [mark, {
    parseDOM: [{ tag: className ? `${tag}.${className}` : tag }],
    toDOM: () => (className ? [tag, { class: className }, 0] : [tag, 0]) as [string, ...unknown[]],
  }]
}))

export const handoutSchema = new Schema({
  nodes: {
    doc: { content: 'textblock' },
    paragraph: {
      group: 'textblock',
      content: 'text*',
      marks: '_',
      parseDOM: [{ tag: 'p' }],
      toDOM: () => ['p', { class: 'hd-p' }, 0],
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
    (run.m ?? []).map(mark => handoutSchema.marks[mark].create()),
  )))
}

export function fragmentToRuns(fragment: Fragment): HandoutRun[] {
  const runs: HandoutRun[] = []
  fragment.forEach((node) => {
    if (!node.isText || !node.text) return
    const marks = node.marks.map((mark: Mark) => mark.type.name as HandoutMark)
    runs.push(marks.length ? { t: node.text, m: marks } : { t: node.text })
  })
  return runs
}

/** 一块的 ProseMirror 文档。 */
export function blockDoc(block: HandoutBlock): PMNode {
  const content = runsToFragment(block.text)
  const textblock = block.type === 'heading'
    ? handoutSchema.nodes.heading.create({ level: block.level }, content)
    : handoutSchema.nodes.paragraph.create(null, content)
  return handoutSchema.nodes.doc.create(null, textblock)
}

export function docText(doc: PMNode) {
  return doc.textContent
}
