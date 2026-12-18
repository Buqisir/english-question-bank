// 讲义台的块怎么画成 HTML：屏幕上量高度、没聚焦的块、服务端 PDF 都用这一份，
// 编辑器里聚焦的块由 ProseMirror 画，标签和类名要和这里一模一样（app/src/features/handout/handoutSchema.ts），
// 否则量出来的高度和看到的对不上。

export function escapeHandoutHtml(text) {
  return String(text).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
}

// 记号的外层标签。顺序固定（外 → 内），和 ProseMirror schema 里 marks 的登记顺序一致。
export const HANDOUT_MARK_TAGS = Object.freeze({
  b: ['strong', ''],
  u: ['u', ''],
  dot: ['em', 'hd-dot'],
  hl: ['mark', 'hd-hl'],
  blank: ['span', 'hd-blank'],
})
export const HANDOUT_MARK_ORDER = Object.freeze(['b', 'u', 'dot', 'hl', 'blank'])

// 中英文不拆标签：字体栈先 Termes（只有拉丁字）后宋体，靠字体回退分开，两边画法自然一致。

export function handoutRunsHtml(runs) {
  if (!runs?.length) return '<br>'
  return runs.map((run) => {
    let html = escapeHandoutHtml(run.t)
    const marks = HANDOUT_MARK_ORDER.filter(mark => run.m?.includes(mark)).reverse()
    for (const mark of marks) {
      const [tag, className] = HANDOUT_MARK_TAGS[mark]
      html = `<${tag}${className ? ` class="${className}"` : ''}>${html}</${tag}>`
    }
    return html
  }).join('')
}

/** 文字块里那一行字的元素（ProseMirror 的 textblock toDOM 要给出同样的标签和类名）。 */
export function handoutTextblockTag(block) {
  if (block.type === 'heading') return { tag: block.level === 1 ? 'h1' : 'h2', className: `hd-h hd-h${block.level}` }
  return { tag: 'p', className: 'hd-p' }
}

export function handoutBlockClass(block) {
  if (block.type === 'heading') return `hd-block hd-block--h${block.level}`
  return 'hd-block hd-block--text'
}

/** 一块的静态 HTML（外层 .hd-block，里面一层 .hd-pm 对应编辑器的 ProseMirror 根）。 */
export function handoutBlockHtml(block) {
  const { tag, className } = handoutTextblockTag(block)
  return `<div class="${handoutBlockClass(block)}" data-bid="${escapeHandoutHtml(block.id)}"><div class="hd-pm"><${tag} class="${className}">${handoutRunsHtml(block.text)}</${tag}></div></div>`
}
