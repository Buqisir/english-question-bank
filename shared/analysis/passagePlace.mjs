// 段落位置标签（讲评册和课件共用）：「第 N 段」；分节的文章用小标题（一节几段时带「第 k 段」）；
// 标题、小标题本身是「标题」「小标题」。从 server/exports/companion-analysis/reading.mjs 搬来，规则不变。
const array = value => (Array.isArray(value) ? value : [])
const nonEmptyString = value => (typeof value === 'string' && value.trim() ? value.trim() : '')

function isShortHeading(text) {
  return text.length > 0 && !/^(?:[-•\u00b7●]|\d+[.)])\s/u.test(text)
    && !/[.!?。！？"”’)）:：]$/u.test(text) && text.split(/\s+/u).length <= 12
}

// One label per paragraph: 「第 N 段」 in a plain passage; the section head in
// a passage of headed sections (with 「第 k 段」 when a section has several);
// 「标题」 and 「小标题」 for the heads themselves.
export function passagePlace(group, paragraphId) {
  const paragraphs = array(group?.passage?.paragraphs)
  const texts = paragraphs.map(paragraph => nonEmptyString(paragraph?.text).trim())
  // Short lines in a row that share one shape (Week 1 | July 8 -- 12,
  // Week 2 | July 15 -- 19: the same first two words once digits are set
  // aside) are a list, not section heads; a marked subtitle stays a head.
  const short = texts.map(isShortHeading)
  const shape = index => texts[index].replace(/\d+/gu, '#').split(/\s+/u).slice(0, 2).join(' ')
  const listed = index => index > 0 && ((index > 1 && short[index - 1] && shape(index - 1) === shape(index))
    || (short[index + 1] && shape(index + 1) === shape(index)))
  // A short "Label: value" line whose label comes back elsewhere in the
  // passage (Walk Duration: 6 hours, Walk Duration: 1.5 hours) is an info
  // line under a section, not a head; Walk 1: The Natural World stays a head.
  // A line with the next head glued on (Tickets: £12–£96Jodie’s Fitness
  // Summer Classes) still opens the next section.
  const label = index => {
    const text = texts[index]
    return /[a-z0-9][A-Z][a-z]/u.test(text) ? undefined : (text.match(/^([^:：]{2,30})[:：]\s*\S/u) || [])[1]?.trim()
  }
  const labels = paragraphs.map((_, index) => short[index] ? label(index) : undefined)
  const field = index => labels[index] !== undefined && labels.filter(other => other === labels[index]).length >= 2
  // A short last line heads nothing (Park Place, Cardiff CF10 3LN under the
  // last venue), nor does a source credit (©2026 The Pew Charitable Trusts):
  // both stay in the section above.
  const hasTitle = paragraphs.some(paragraph => paragraph?.role === 'title')
  const headingRoles = paragraphs.map((paragraph, index) => {
    if (paragraph?.role === 'title' || paragraph?.role === 'subtitle') return paragraph.role
    if (!short[index] || /^[©◎]/u.test(texts[index])) return null
    if (index === 0) return hasTitle ? null : 'title'
    return index < paragraphs.length - 1 && !listed(index) && !field(index) ? 'subtitle' : null
  })
  // On such a glued line the head is the part after the join (New Theatre in
  // Senghennydd Road, Cardiff CF24 4YEwww. shermancymru. co. ukNew Theatre);
  // the address before it is still the last line of the section above.
  const glued = index => {
    if (paragraphs[index].role === 'subtitle') return undefined
    const text = texts[index]
    const join = [...text.matchAll(/[a-z0-9](?=[A-Z][a-z])/gu)].at(-1)
    return index > 0 && join && /\d/u.test(text.slice(0, join.index)) ? text.slice(join.index + 1).trim() : undefined
  }
  const sections = []
  for (const [index, paragraph] of paragraphs.entries()) {
    const role = headingRoles[index]
    if (role === 'title') continue
    if (role === 'subtitle') {
      const tail = glued(index)
      if (tail) {
        if (sections.length === 0) sections.push({ heading: '', ids: [] })
        sections.at(-1).ids.push(paragraph.paragraphId)
      }
      sections.push({ heading: tail || texts[index], ids: [] })
      continue
    }
    if (sections.length === 0) sections.push({ heading: '', ids: [] })
    const ids = sections.at(-1).ids
    // A paragraph cut at a page break comes in as two; the second half starts
    // in lower case and still counts as the paragraph it continues.
    // A postposed name and initial after a standalone quote shares its location.
    const signedQuote = /^["“].*["”]$/su.test(texts[index - 1] ?? '')
      && /^\p{Lu}[\p{L}’'-]*(?: \p{Lu}[\p{L}’'-]*)* \p{Lu}\.$/u.test(texts[index])
    if (ids.length > 0 && (signedQuote || /^[“"‘']?[a-z]/u.test(texts[index]))) ids.push([ids.pop(), paragraph.paragraphId].flat())
    else ids.push(paragraph.paragraphId)
  }
  const headingIndex = paragraphs.findIndex(paragraph => paragraph.paragraphId === paragraphId)
  const role = headingRoles[headingIndex]
  if (role === 'title') return '标题'
  if (role === 'subtitle' && !glued(headingIndex)) return '小标题'
  const headed = paragraphs.some(paragraph => paragraph?.role === 'subtitle')
    || sections.filter(section => section.heading).length >= 2
  if (!headed) {
    const index = sections.flatMap(section => section.ids).findIndex(id => [id].flat().includes(paragraphId))
    return index >= 0 ? `第 ${index + 1} 段` : ''
  }
  for (const section of sections) {
    const index = section.ids.findIndex(id => [id].flat().includes(paragraphId))
    if (index < 0) continue
    if (!section.heading) return section.ids.length > 1 ? `开头第 ${index + 1} 段` : '开头'
    return section.ids.length > 1 ? `${section.heading} 第 ${index + 1} 段` : section.heading
  }
  return ''
}
