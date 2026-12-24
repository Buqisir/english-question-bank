// A word found wrong after the speakers were settled (BUB-682). The speaker edit holds the whole passage
// and is applied last, so a word edit alone no longer matches it. The word goes in at its place in the
// text the speaker edit starts from, and the speaker edit is written again with the same word in it.
const label = /(^|\n)(?:M|W|Speaker \d+):[ \t]?(?=\S)/gu

// Offsets of the spoken characters; labels and white space are what a speaker edit may change.
function spoken(text) {
  const skip = new Set([...text.matchAll(label)].flatMap(match => Array.from({ length: match[0].length }, (_, i) => match.index + i)))
  return [...Array(text.length).keys()].filter(index => !skip.has(index) && !/\s/u.test(text[index]))
}

/** Existing edits followed by the new ones: speaker edits carry the new words, a turn given again replaces its old edit. */
export function listeningWordsUnderSpeakers(existing, added) {
  const words = added.filter(({ scope }) => !scope)
  const carried = existing.map(edit => {
    const mine = edit.scope === 'speaker' ? words.filter(({ segmentId }) => segmentId === edit.segmentId) : []
    if (!mine.length) return edit
    const refuse = word => { throw new Error(`${edit.segmentId}：「${word.before || word.after}」放不进已经更正过说话人的原文，请核对位置`) }
    const earlier = existing.filter(item => item.segmentId === edit.segmentId && item.scope !== 'speaker')
    const [from, to] = [spoken(edit.before), spoken(edit.after)]
    if (from.map(index => edit.before[index]).join('') !== to.map(index => edit.after[index]).join('')) refuse(mine[0])
    const next = { ...edit }
    for (const word of [...mine].sort((a, b) => b.start - a.start)) {
      const start = earlier.reduce((at, item) => item.start + item.before.length <= word.start
        ? at + item.after.length - item.before.length : at, word.start)
      if (edit.before.slice(start, start + word.before.length) !== word.before) refuse(word)
      // Anchor on the spoken character at or after the start, then step back over the same white space.
      const anchor = from.findIndex(index => index >= start)
      if (anchor < 0) refuse(word)
      const place = to[anchor] - (from[anchor] - start)
      if (place < 0 || edit.after.slice(place, to[anchor]) !== edit.before.slice(start, from[anchor])
        || edit.after.slice(place, place + word.before.length) !== word.before) refuse(word)
      next.before = next.before.slice(0, start) + word.after + next.before.slice(start + word.before.length)
      next.after = next.after.slice(0, place) + word.after + next.after.slice(place + word.before.length)
    }
    return next
  })
  // A turn is replaced whole, so a word inside an earlier replacement is mended by giving that turn again.
  const again = item => added.find(edit => edit.scope === 'turn' && item.scope === 'turn' && edit.segmentId === item.segmentId
    && edit.turnIndex === item.turnIndex && edit.start === item.start && edit.before === item.before)
  return [...carried.map(item => again(item) ?? item), ...added.filter(edit => !carried.some(item => again(item) === edit))]
}
