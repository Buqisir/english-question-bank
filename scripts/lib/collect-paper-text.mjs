// Evaluated in the browser by both the census and the glyph-provider check.
// The supplied root identifies the paper lane, independently of its CSS font.
export function collectPaperText(roots, { probe = false, paperLaneOnly = true } = {}) {
  const regular = new Set()
  const bold = new Set()
  const styles = new Set()
  const visible = new WeakMap()
  const seen = new Set()
  const probes = []
  function isVisible(element) {
    if (!element) return true
    if (visible.has(element)) return visible.get(element)
    const style = getComputedStyle(element)
    const result = style.display !== 'none' && style.visibility === 'visible'
      && style.contentVisibility !== 'hidden' && Number(style.opacity) !== 0 && isVisible(element.parentElement)
    visible.set(element, result)
    return result
  }

  function renderedSpaces(nodes, style) {
    const spaces = new Set()
    const range = document.createRange()
    const vertical = /^(vertical|sideways)-/.test(style.writingMode)
    const preservesBreaks = ['pre', 'pre-wrap', 'break-spaces', 'pre-line'].includes(style.whiteSpace)
    for (const node of nodes) {
      for (const match of node.data.matchAll(/[\p{Zs}\t\r\n\f]/gu)) {
        const char = match[0]
        const collapsesTab = style.whiteSpace === 'pre-line' && char === '\t'
        if (preservesBreaks && !collapsesTab && !/\p{Zs}/u.test(char)) continue
        range.setStart(node, match.index)
        range.setEnd(node, match.index + char.length)
        if ([...range.getClientRects()].some(rect => vertical ? rect.height > 0 : rect.width > 0)) {
          spaces.add(/\p{Zs}/u.test(char) ? char : ' ')
        }
      }
    }
    return [...spaces]
  }

  for (const root of roots) {
    for (const element of [root, ...root.querySelectorAll('*')]) {
      if (seen.has(element)) continue
      seen.add(element)
      if (element.closest('style, script, .visually-hidden, [data-paper-ui], .paper-browse-placeholder')) continue
      if (!paperLaneOnly && element.closest('button, [role="button"]')) continue
      if (!isVisible(element)) continue
      const textNodes = [...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE)
      const texts = textNodes.map(node => node.data)
      const text = texts.join('')
      const hasText = Boolean(text.replace(/[\s\p{Cf}\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu, ''))
      if (!hasText && !(probe && paperLaneOnly && /[\p{Zs}\t\r\n\f]/u.test(text))) continue
      const style = getComputedStyle(element)
      const spaces = probe && paperLaneOnly ? renderedSpaces(textNodes, style) : []
      if (!hasText && !spaces.length) continue
      const weight = Number(style.fontWeight) >= 600 ? 700 : 400
      const italic = /^(italic|oblique)/.test(style.fontStyle)
      if (hasText) {
        const characters = weight === 700 ? bold : regular
        styles.add(`${style.fontStyle}:${weight}`)
        for (const char of text) characters.add(char.codePointAt(0))
      }
      if (probe) {
        element.setAttribute('data-font-probe', String(probes.length))
        probes.push({
          text, texts, spaces, weight, italic,
          pseudos: ['::before', '::after', ...(style.display === 'list-item' && style.listStyleType !== 'none' ? ['::marker'] : [])]
            .map(pseudo => {
              const generated = getComputedStyle(element, pseudo)
              return {
                pseudo, content: generated.content, weight: Number(generated.fontWeight) >= 600 ? 700 : 400,
                italic: /^(italic|oblique)/.test(generated.fontStyle),
              }
            }).filter(({ pseudo, content }) => pseudo === '::marker'
              ? content !== 'none' : !['none', 'normal', '""', "''"].includes(content)),
          element: element.tagName + "." + element.className,
        })
      }
    }
  }
  const chars = new Set([...regular, ...bold])
  return {
    probes,
    placeholders: roots.reduce((n, root) => n + root.querySelectorAll('.paper-browse-placeholder').length, 0),
    groups: roots.reduce((n, root) => n + root.querySelectorAll('.ps-page, .wp-page').length, 0),
    captions: roots.reduce((n, root) => n + root.querySelectorAll('figcaption, caption').length, 0),
    tables: roots.reduce((n, root) => n + root.querySelectorAll('table').length, 0),
    regular: regular.size, bold: bold.size, styles: [...styles].sort(),
    regularChars: String.fromCodePoint(...regular), boldChars: String.fromCodePoint(...bold),
    union: chars.size, chars: String.fromCodePoint(...chars),
  }
}
