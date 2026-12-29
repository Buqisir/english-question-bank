// Which place of the list of print errors a text of the paper belongs to, and back (BUB-754).
export const FAMILIES = new Set(['reading', 'seven-choices', 'cloze', 'grammar-fill'])
// The writing passages: nobody answers them, but their summary writer reports print errors too.
export const WRITING = new Set(['application-writing', 'continuation-writing'])

// Where the text review keeps a place of the list, and back. What nobody answers or summarises (a model
// essay, a title) is its own place, `target:` and its pointer.
const atPointer = (value, pointer) => pointer.split('/').slice(1).reduce((node, key) => node?.[key], value)
export const otherPlace = (materialization, groupId) => ({ groupId, asked: { section: /officialModelAnswer$/u.test(groupId) ? '范文' : '其他文字', text: atPointer(materialization, groupId.slice('target:'.length)) ?? '', questions: [] } })
export function placeOfPointer(materialization, pointer) {
  const { groups, listening } = materialization, parts = pointer.split('/').slice(1).map(part => /^\d+$/u.test(part) ? Number(part) : part)
  const inQuestion = (question, prefix, rest) => rest[0] === 'stem' ? `${prefix}${question.canonicalNumber}`
    : rest[0] === 'options' ? `${prefix}${question.canonicalNumber}.${question.options[rest[1]].label}` : null
  if (parts[0] === 'listening' && parts[1] === 'transcript') return { groupId: listening.transcript[parts[2]].segmentId, at: null }
  if (parts[0] === 'listening' && parts[1] === 'questions') {
    const question = listening.questions[parts[2]], at = inQuestion(question, 'L', parts.slice(3))
    const segment = listening.transcript?.find(({ questionNumbers }) => questionNumbers.includes(question.canonicalNumber))
    if (at && segment) return { groupId: segment.segmentId, at }
  }
  const group = parts[0] === 'groups' ? groups[parts[1]] : null
  if (group && (FAMILIES.has(group.family) || WRITING.has(group.family))) {
    if (parts[2] === 'blocks') return { groupId: group.groupId, at: null }
    if (parts[2] === 'optionBank') return { groupId: group.groupId, at: `Q${group.questions[0].canonicalNumber}.${group.optionBank[parts[3]].label}` }
    const at = parts[2] === 'questions' && inQuestion(group.questions[parts[3]], 'Q', parts.slice(4))
    if (at) return { groupId: group.groupId, at }
  }
  return { groupId: `target:${pointer}`, at: null }
}
// Pointers the text review reads for a place of the list: the first must hold the wording, `also` may repeat it.
export function pointersOfPlace(materialization, pointers, { groupId, at }) {
  if (groupId.startsWith('target:')) return { pointers: [groupId.slice('target:'.length)], also: [] }
  const bank = value => value?.replace(/^Q\d+(?=\.)/u, '')
  const seven = materialization.groups.some(group => group.groupId === groupId && group.family === 'seven-choices')
  const here = pointers.filter(pointer => {
    const place = placeOfPointer(materialization, pointer)
    return place.groupId === groupId && ((place.at ?? 'text') === (at ?? 'text') || (seven && /\/optionBank\//u.test(pointer) && bank(place.at) === bank(at)))
  })
  const index = materialization.groups.findIndex(group => group.groupId === groupId)
  const repeats = index === -1 || (at ?? 'text') !== 'text' ? [] : pointers.filter(pointer => new RegExp(`^/groups/${index}/(?:writingTask/(?:material|starters|givenSkeleton)/|questions/\\d+/prompt$)`, 'u').test(pointer))
  return { pointers: here, also: repeats }
}
