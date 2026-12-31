// How a paper's wording is compared in independent answering (BUB-624) and in the list of print errors (BUB-754).

// Glyphs and spacing a repair may tidy without changing the question (2026-12-24, BUB-626: two dashes made
// a whole paper stale). The marks themselves stay, for a comma or a full stop decides what a blank can take;
// so do the line breaks, for a stem may ask about "Paragraph 2".
const plainGlyphs = value => value.replace(/[‘’`]/gu, "'").replace(/[“”]/gu, '"').replace(/[‐-―−-]+/gu, '-')
export const typographic = asked => JSON.parse(JSON.stringify(asked), (_, value) => typeof value === 'string'
  ? plainGlyphs(value).replace(/[^\S\n]+/gu, ' ').replace(/ ?([-\n]) ?/gu, '$1').replace(/ ([,.;:!?)])/gu, '$1').trim() : value)

export const flat = value => plainGlyphs(String(value ?? '')).replace(/\s+/gu, '').toLowerCase()
