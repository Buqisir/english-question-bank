export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

// Passage words as printed: a line separator inside a paragraph (a lecture
// list keeps each lecture's name and date on lines of their own) stays a
// line break, so 「下一行」 on the page means the next line of the paper.
export function passageHtml(value) {
  return escapeHtml(value).replaceAll('\u2028', '<br>')
}

export function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : ''
}

export function withoutClosingPunctuation(value) {
  return nonEmptyString(value).replace(/[。．.!！?？；;，,]+$/u, '')
}

export function innerQuote(value) {
  return String(value ?? '').replace(/"([^"]*)"/gu, '‘$1’').replaceAll('“', '‘').replaceAll('”', '’')
}

// 摘句会再套一层引号，所以先去掉它自己最外面的那一对。只去两种：整段正好是一对引号，
// 或另一半不在摘句里。“……,” he said 这种引号在中间就收了的要留着，去掉会剩一个落单的收引号。
// 返回去掉后的起止位置（相对传入的文字）。
export function trimOuterQuotes(value) {
  const text = String(value ?? '')
  let start = 0
  let end = text.length
  while (start < end) {
    const pairs = quotePairs(text.slice(start, end))
    const last = end - start - 1
    const opening = pairs.find(pair => pair.open === 0)
    const closing = pairs.find(pair => pair.close === last)
    const dropOpening = opening && (opening.close === null || opening.close === last)
    const dropClosing = closing && (closing.open === null || closing.open === 0)
    if (!dropOpening && !dropClosing) break
    if (dropOpening) start += 1
    if (dropClosing) end -= 1
  }
  return { start, end: Math.max(start, end) }
}

// 单引号只在词前、标点后才算引号，dogs’ 和 it’s 里的是撇号。
function quotePairs(text) {
  const pairs = []
  const open = { double: [], single: [] }
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    const before = text[index - 1] ?? ' '
    const after = text[index + 1] ?? ' '
    let kind = null
    let opens = false
    if (char === '“' || char === '”') [kind, opens] = ['double', char === '“']
    else if (char === '"') [kind, opens] = ['double', !open.double.length]
    else if (char === '‘' || (char === "'" && /[\s“"(]/u.test(before) && /\S/u.test(after))) [kind, opens] = ['single', true]
    else if ((char === '’' || char === "'") && /[.,!?…—]/u.test(before) && !/\p{L}/u.test(after)) kind = 'single'
    if (!kind) continue
    if (opens) {
      const pair = { open: index, close: null }
      open[kind].push(pair)
      pairs.push(pair)
    } else {
      const pair = open[kind].pop()
      if (pair) pair.close = index
      else pairs.push({ open: null, close: index })
    }
  }
  return pairs
}

export function array(value) {
  return Array.isArray(value) ? value : []
}

export function paragraphLines(value) {
  return nonEmptyString(value)
    .split(/\n\s*\n|\n/u)
    .map((part) => part.trim())
    .filter(Boolean)
}

export function paragraphBlocks(value, className = '') {
  return paragraphLines(value).map((paragraph) =>
    `<p${className ? ` class="${className}"` : ''}>${escapeHtml(paragraph)}</p>`)
}

export function exactTextRange(text, { start, end, quote }) {
  return typeof text === 'string' && Number.isSafeInteger(start) && Number.isSafeInteger(end)
    && start >= 0 && end > start && end <= Array.from(text).length
    && Array.from(text).slice(start, end).join('') === quote
}
