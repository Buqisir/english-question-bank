// A word found wrong after the speakers were settled (BUB-682). The speaker edit holds the whole passage
// and is applied last, so a word edit alone no longer matches it. The word goes in at its place in the
// text the speaker edit starts from, and the speaker edit is written again with the same word in it.
const label = /(^|\n)(?:M|W|Speaker \d+):[ \t]?(?=\S)/gu
// Where the speaker edit gave a label its own line, the text it starts from has that label inside a line.
const inlineLabel = /(^|\n|(?<=[.!?…]["'’”)]?)[ \t]+)(?:M|W|Speaker \d+):[ \t]?(?=\S)/gu

// Offsets of the spoken characters; labels and white space are what a speaker edit may change.
function spoken(text, labels = label) {
  const skip = new Set([...text.matchAll(labels)].flatMap(match => Array.from({ length: match[0].length }, (_, i) => match.index + i)))
  return [...Array(text.length).keys()].filter(index => !skip.has(index) && !/\s/u.test(text[index]))
}

/**
 * Existing edits followed by the new ones: speaker edits carry the new words, a turn given again replaces its old edit.
 * A turn given again in a passage that also has a speaker edit is not carried into it; the server refuses that pair.
 */
export function listeningWordsUnderSpeakers(existing, added) {
  const words = added.filter(({ scope }) => !scope)
  const carried = existing.map(edit => {
    const mine = edit.scope === 'speaker' ? words.filter(({ segmentId }) => segmentId === edit.segmentId) : []
    if (!mine.length) return edit
    const refuse = word => { throw new Error(`${edit.segmentId}：「${word.before || word.after}」放不进已经更正过说话人的原文，请核对位置`) }
    const earlier = existing.filter(item => item.segmentId === edit.segmentId && item.scope !== 'speaker')
    const to = spoken(edit.after)
    const speech = to.map(index => edit.after[index]).join('')
    const from = [label, inlineLabel].map(labels => spoken(edit.before, labels))
      .find(indexes => indexes.map(index => edit.before[index]).join('') === speech)
    if (!from) refuse(mine[0])
    const next = { ...edit }
    for (const word of [...mine].sort((a, b) => b.start - a.start)) {
      const start = earlier.reduce((at, item) => item.start + item.before.length <= word.start
        ? at + item.after.length - item.before.length : at, word.start)
      if (edit.before.slice(start, start + word.before.length) !== word.before) refuse(word)
      // Anchor on the spoken character at or after the start, then step back over the same white space.
      const anchor = from.findIndex(index => index >= start)
      if (anchor < 0) refuse(word)
      // Words added in the white space where the speaker changes could belong to either one.
      if (!word.before.trim() && start < from[anchor] && !edit.before.slice(start, from[anchor]).trim()
        && [...edit.after.matchAll(label)].some(match => match.index + match[0].length === to[anchor])) {
        throw new Error(`${edit.segmentId}：「${word.after.trim()}」加在换人的地方，分不清是谁说的，请连同前一个或后一个词一起写`)
      }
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
