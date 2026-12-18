// 非文字构件的 HTML，三种做法共用同一份，保证块高度一致
const esc = (s) => s
export function widgetHtml(b) {
  switch (b.type) {
    case 'knowledge': return `<div class="w-knowledge"><div class="w-k-title">${esc(b.title)}</div><div class="w-k-cards">${b.cards.map((c) => `<div class="w-k-card"><div class="w-k-card-title" lang="en">${c.title}</div><div>${c.body}</div></div>`).join('')}</div></div>`
    case 'example': return `<div class="w-example"><div class="w-ex-stem">${b.stem}</div><div class="w-ex-analysis">${b.analysis}</div></div>`
    case 'warn': return `<div class="w-warn">${b.text}</div>`
    case 'table': return `<table class="w-table"><thead><tr>${b.head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${b.rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`
    case 'twocol': return `<div class="w-twocol"><div>${b.left}</div><div>${b.right}</div></div>`
    case 'lines': return `<div class="w-lines">${'<div class="w-line"></div>'.repeat(b.n)}</div>`
    default: return ''
  }
}
