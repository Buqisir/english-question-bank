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

  for (const root of roots) {
    for (const element of [root, ...root.querySelectorAll('*')]) {
      if (seen.has(element)) continue
      seen.add(element)
      if (element.closest('style, script, .visually-hidden, [data-paper-ui], .paper-browse-placeholder')) continue
      if (!paperLaneOnly && element.closest('button, [role="button"]')) continue
      if (!isVisible(element)) continue
      const texts = [...element.childNodes].filter(node => node.nodeType === Node.TEXT_NODE).map(node => node.data)
      const text = texts.join('')
      if (!text.replace(/[\s\p{Cf}\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu, '')) continue
      const style = getComputedStyle(element)
      const weight = Number(style.fontWeight) >= 600 ? 700 : 400
      const italic = /^(italic|oblique)/.test(style.fontStyle)
      const characters = weight === 700 ? bold : regular
      styles.add(`${style.fontStyle}:${weight}`)
      for (const char of text) characters.add(char.codePointAt(0))
      if (probe) {
        element.setAttribute('data-font-probe', String(probes.length))
        probes.push({
          text, texts, weight, italic,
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
