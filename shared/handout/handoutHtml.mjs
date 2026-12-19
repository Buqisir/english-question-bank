// 讲义台的块怎么画成 HTML：屏幕上量高度、纸面上的构件外框、服务端 PDF 都用这一份。
// 能改的字由 ProseMirror 画（app/src/features/handout/handoutSchema.ts），标签和类名要和这里一模一样，
// 否则量出来的高度和看到的对不上。构件里能改的每一栏是一个 .hd-pm[data-field]，编辑器直接挂在它上面。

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
  note: ['span', 'hd-note'],
})
export const HANDOUT_MARK_ORDER = Object.freeze(['b', 'u', 'dot', 'hl', 'blank', 'note'])

// 中英文不拆标签：字体栈先 Termes（只有拉丁字）后宋体，靠字体回退分开，两边画法自然一致。

export function handoutRunsHtml(runs) {
  if (!runs?.length) return '<br>'
  return runs.map((run) => {
    let html = escapeHandoutHtml(run.t)
    const marks = HANDOUT_MARK_ORDER.filter(mark => run.m?.includes(mark)).reverse()
    for (const mark of marks) {
      const [tag, className] = HANDOUT_MARK_TAGS[mark]
      const extra = mark === 'note' ? ` data-note="${escapeHandoutHtml(run.n || '')}"` : ''
      html = `<${tag}${className ? ` class="${className}"` : ''}${extra}>${html}</${tag}>`
    }
    return html
  }).join('')
}

/** 文字块里那一行字的元素（ProseMirror 的 textblock toDOM 要给出同样的标签和类名）。 */
export function handoutTextblockTag(block) {
  if (block.type === 'heading') return { tag: block.level === 1 ? 'h1' : 'h2', className: `hd-h hd-h${block.level}` }
  return { tag: 'p', className: 'hd-p' }
}

/** 构件的外观类：样式、颜色、宽度、间距各一个，都是档位。 */
function lookClass(block, styleKey) {
  const out = []
  if (styleKey) out.push(`hd-st-${block.style || 'default'}`)
  if (block.color) out.push(`hd-c-${block.color}`)
  if (block.width === 'half') out.push('hd-half')
  if (block.space && block.space !== 'normal') out.push(`hd-sp-${block.space}`)
  return out
}

export function handoutBlockClass(block) {
  if (block.type === 'heading') return `hd-block hd-block--h${block.level}`
  if (block.type === 'text') {
    return ['hd-block', 'hd-block--text', block.list ? `hd-li hd-li--${block.list}` : '', block.space && block.space !== 'normal' ? `hd-sp-${block.space}` : '']
      .filter(Boolean).join(' ')
  }
  if (block.type === 'box') return ['hd-block', 'hd-block--box', `hd-box--${block.variant}`, ...lookClass(block, true)].join(' ')
  return ['hd-block', `hd-block--${block.type}`, ...lookClass(block, true)].join(' ')
}

/** 一栏能改的字：.hd-pm[data-field] 里一段一个 p。 */
/**
 * 一段整段加粗（段标题「第 2 段材料（第 2 题）」、题号行「6. C」、「要点」）：类名加 hd-p--label，框里非首段的上方多留一点。
 * ProseMirror 的 paragraph toDOM 用同一个判断（handoutSchema.ts）。
 */
export function handoutParaIsLabel(runs) {
  const texts = (runs ?? []).filter(run => run.t && run.t.trim())
  return texts.length > 0 && texts.every(run => run.m?.includes('b'))
}

export function handoutFieldHtml(key, paras, extraClass = '') {
  const body = (paras?.length ? paras : [[]]).map(runs => `<p class="hd-p${handoutParaIsLabel(runs) ? ' hd-p--label' : ''}">${handoutRunsHtml(runs)}</p>`).join('')
  return `<div class="hd-pm hd-f${extraClass ? ` ${extraClass}` : ''}" data-field="${key}">${body}</div>`
}

function writingHtml(block) {
  const lines = Math.max(1, block.lines | 0)
  if (block.style === 'grid') return `<div class="hd-wr hd-wr--grid" style="height: calc(${lines} * var(--hd-wr-line))"></div>`
  return `<div class="hd-wr">${'<div class="hd-wr-line"></div>'.repeat(lines)}</div>`
}

/** 站内资源块：块名和出处一行，下面是快照的一段一段（不能在纸上改，整块换新版）。 */
function resHtml(block) {
  const snap = block.snap || {}
  const source = snap.source?.length ? `<span class="hd-res-source">${handoutRunsHtml(snap.source)}</span>` : ''
  const head = `<div class="hd-res-head"><span class="hd-res-title">${handoutRunsHtml(snap.title)}</span>${source}</div>`
  const para = item => `<p class="hd-rp hd-res-${item.k}">${handoutRunsHtml(item.t)}</p>`
  let body = ''
  const list = snap.body || []
  for (let i = 0; i < list.length; i += 1) {
    // 两栏生词：连着的词条装进一个两列网格，左右对齐成行（分页按行截，和文字一样）。
    if (block.kind === 'words' && block.cols !== 1 && list[i].k === 'w') {
      let j = i
      while (j < list.length && list[j].k === 'w') j += 1
      body += `<div class="hd-res-wgrid">${list.slice(i, j).map(para).join('')}</div>`
      i = j - 1
    } else body += para(list[i])
  }
  return `<div class="hd-res hd-res--${block.kind}" contenteditable="false">${head}${body}</div>`
}

/** 块里面（外层 .hd-block 以内）的 HTML。 */
export function handoutBlockInnerHtml(block) {
  if (block.type === 'heading' || block.type === 'text') {
    const { tag, className } = handoutTextblockTag(block)
    return `<div class="hd-pm"><${tag} class="${className}">${handoutRunsHtml(block.text)}</${tag}></div>`
  }
  if (block.type === 'box') {
    return `<div class="hd-box">${handoutFieldHtml('title', [block.title], 'hd-box-title')}${handoutFieldHtml('body', block.body, 'hd-box-body')}</div>`
  }
  if (block.type === 'example') {
    return `<div class="hd-ex"><div class="hd-ex-top"><div class="hd-ex-meta">${handoutFieldHtml('label', [block.label], 'hd-ex-label')}${handoutFieldHtml('source', [block.source], 'hd-ex-source')}</div>`
      + `${handoutFieldHtml('stem', block.stem, 'hd-ex-stem')}</div>`
      + `<div class="hd-ex-ana"><span class="hd-ex-tag" contenteditable="false">解析</span>${handoutFieldHtml('analysis', block.analysis, 'hd-ex-analysis')}</div></div>`
  }
  if (block.type === 'table') {
    const cols = block.rows[0]?.length || 1
    const rows = block.rows.map((row, r) => `<tr${r === 0 ? ' class="hd-tb-head"' : ''}>${row.map((cell, c) => `<td>${handoutFieldHtml(`c${r}-${c}`, cell)}</td>`).join('')}</tr>`).join('')
    return `<table class="hd-tb" data-cols="${cols}"><tbody>${rows}</tbody></table>`
  }
  if (block.type === 'writing') return writingHtml(block)
  if (block.type === 'res') return resHtml(block)
  return ''
}

/** 一块的静态 HTML。ctx.n：编号列表的号（排版时按相邻的编号段落数出来）。 */
export function handoutBlockHtml(block, ctx = {}) {
  const n = block.type === 'text' && block.list === 'number' && ctx.n ? ` data-n="${ctx.n}."` : ''
  return `<div class="${handoutBlockClass(block)}" data-bid="${escapeHandoutHtml(block.id)}"${n}>${handoutBlockInnerHtml(block)}</div>`
}

/** 文本框（浮动层）：外层定位，里面一栏 body。 */
export function handoutFloatHtml(item) {
  return `<div class="hd-float hd-float--${item.style}" data-fid="${escapeHandoutHtml(item.id)}" style="left: ${item.x}mm; top: ${item.y}mm; width: ${item.w}mm">${handoutFieldHtml('body', item.body)}</div>`
}

/**
 * 每页纸边上的东西（第 4 步）：页码（下居中）、班级姓名行（第一页右上）、页眉（讲义名，左上，第一页不印：和大标题重复）、
 * 页脚（自己写的一行字，左下，每页）。不占版心，开关不影响分页。屏幕和服务端 PDF 用同一个函数。
 */
export function handoutSheetChromeHtml(page = {}, { index = 0, title = '' } = {}) {
  const parts = []
  if (page.header && title && index > 0) parts.push(`<div class="hd-header">${escapeHandoutHtml(title)}</div>`)
  if (index === 0 && page.nameLine !== false) parts.push('<div class="hd-nameline">班级 ________    姓名 ________</div>')
  if (page.footer && page.footerText) parts.push(`<div class="hd-footer">${escapeHandoutHtml(page.footerText)}</div>`)
  if (page.folio !== false) parts.push(`<div class="hd-folio">${index + 1}</div>`)
  return parts.join('')
}
