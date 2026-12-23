// ADR-0032: writing-box text the notice promises but only the original answer sheet printed, when the
// prompt itself settles it. A title (「以 X 为题」) is the exact prompt range. A letter's salutation
// and ending (Owner 2026-12-21) are composed by the fixed rules below from the recipient and writer
// the prompt names. Such a part stores the prompt range only, so its text cannot be hand-typed.
// What the Owner found and supplied (source `owner_provided`) is the one kind that stores its text.
export function blockText(block) {
  return (block?.inlines || []).map(inline => inline.text || '').join('')
}

const exact = named => named
const writer = text => named => (named === '李华' ? text : null)
export const PROMPT_GIVENS = new Map([
  ['title', { source: 'prompt_derived', compose: exact }],
  ['salutation', { source: 'prompt_composed',
    compose: named => (/^[A-Z][A-Za-z.' -]*[A-Za-z]$/u.test(named) ? `Dear ${named},` : null) }],
  ['closing', { source: 'prompt_composed', compose: writer('Yours,') }],
  ['signature', { source: 'prompt_composed', compose: writer('Li Hua') }],
])

const TOP_ROLES = new Set(['title', 'salutation', 'opening'])
const BOTTOM_ROLES = new Set(['closing', 'signature'])
/** Where a given role is printed in the writing box, or null for an unknown role. */
export function givenPlacement(role) {
  return TOP_ROLES.has(role) ? 'answer_region_top' : BOTTOM_ROLES.has(role) ? 'answer_region_bottom' : null
}

// One line of English, as an answer sheet prints it.
const OWNER_TEXT = /^[\x21-\x7E‘’“”–—](?:[\x20-\x7E‘’“”–—]{0,198}[\x21-\x7E‘’“”–—])?$/u

const PART_KEYS = ['givenPartId', 'role', 'placement', 'source', 'authorityAssertionRef']
/** The fields a part that is not source text carries, by its source. */
export function settledPartKeys(part) {
  return [...PART_KEYS, part?.source === 'owner_provided' ? 'text' : 'promptRef']
}

/**
 * The printed text of a part that is not source text (prompt-settled or Owner-provided), or null when
 * its role, source, place, range or text is wrong.
 */
export function settledGivenText(part, blocksById) {
  if (part?.source === 'owner_provided') {
    return givenPlacement(part.role) !== null && part.placement === givenPlacement(part.role) && OWNER_TEXT.test(part.text ?? '') ? part.text : null
  }
  const rule = PROMPT_GIVENS.get(part?.role)
  const ref = part?.promptRef
  const block = blocksById.get(ref?.blockRef)
  if (!rule || part.source !== rule.source || part.placement !== givenPlacement(part.role)
    || !ref || Object.keys(ref).sort().join() !== 'blockRef,end,start' || block?.kind !== 'paragraph'
    || !Number.isInteger(ref.start) || !Number.isInteger(ref.end) || ref.start < 0) return null
  const text = blockText(block)
  if (ref.end <= ref.start || ref.end > text.length) return null
  const named = text.slice(ref.start, ref.end)
  return named && named === named.trim() ? rule.compose(named) : null
}
