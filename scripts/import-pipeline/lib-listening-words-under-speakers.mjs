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

const end = ({ start, before }) => start + before.length

/**
 * Earlier word edits that new ones take the place of (BUB-748): [{ edit, olds }]. A printed 「 (13)」 once removed with
 * its space can only come back when the words are corrected again as a whole, from what the paper prints.
 * Partly covered ones stop everything. So does a different wording, unless `replaceReason` says why; where the Owner
 * settled the old one, only white space may differ.
 * Words once put in right where the new edit ends are beside it, not in it; `replaceReason` says they go too:
 * 「Barnum& Bailey」 given 「and 」 before 「Bailey」 reads 「Barnum& and Bailey」 until 「& 」 and 「and 」 go together.
 */
export function replacedListeningEdits(existing, added) {
  const plain = edits => edits.filter(({ scope }) => !scope)
  return plain(added).flatMap(edit => {
    const olds = plain(existing).filter(old => old.segmentId === edit.segmentId
      && (old.start === edit.start || old.start < end(edit) && edit.start < end(old)
        || edit.replaceReason?.trim() && !old.before && old.start === end(edit)))
    if (!olds.length) return []
    const name = `${edit.segmentId}：「${edit.before || edit.after}」`
    let text = edit.before
    for (const old of olds.toSorted((a, b) => b.start - a.start)) {
      const at = old.start - edit.start
      if (at < 0 || end(old) > end(edit)) throw new Error(`${name}只盖住旧更正「${old.before}」→「${old.after}」的一部分，请把旧更正整个写进来`)
      if (edit.before.slice(at, at + old.before.length) !== old.before) throw new Error(`${name}和旧更正「${old.before}」写的原文对不上，请核对位置`)
      text = text.slice(0, at) + old.after + text.slice(at + old.before.length)
    }
    const letters = value => value.replace(/\s/gu, '')
    if (letters(text) !== letters(edit.after)) {
      if (olds.some(({ reason, evidence }) => /owner/iu.test(JSON.stringify([reason, evidence])))) {
        throw new Error(`${name}旧更正是 Owner 定的，只能改空格：原来改成「${text}」，现在要改成「${edit.after}」`)
      }
      if (!edit.replaceReason?.trim()) throw new Error(`${name}和旧更正改出来的字不一样：原来「${text}」，现在「${edit.after}」。确实要换就写 replaceReason`)
    }
    return [{ edit, olds }]
  })
}

// The stored edit has no field for what it replaced, so its reason keeps it.
const withHistory = ({ edit: { replaceReason, ...edit }, olds }) => ({ ...edit, reason: [edit.reason,
  ...(replaceReason?.trim() ? [`换掉旧更正的理由：${replaceReason.trim()}`] : []),
  ...olds.map(old => `换掉的旧更正：「${old.before}」→「${old.after}」，理由：${old.reason}，依据：${JSON.stringify(old.evidence)}`)].join('\n') })

// `words` put into both sides of a speaker edit that starts from the text `earlier` left. `undo` takes them out again.
function carryWords(edit, words, earlier, undo = false) {
  const refuse = word => { throw new Error(`${edit.segmentId}：「${word.before || word.after}」放不进已经更正过说话人的原文，请核对位置`) }
  const to = spoken(edit.after)
  const speech = to.map(index => edit.after[index]).join('')
  const from = [label, inlineLabel].map(labels => spoken(edit.before, labels))
    .find(indexes => indexes.map(index => edit.before[index]).join('') === speech)
  if (!from) refuse(words[0])
  const next = { ...edit }
  for (const word of [...words].sort((a, b) => b.start - a.start)) {
    const start = earlier.reduce((at, item) => item !== word && end(item) <= word.start
      ? at + item.after.length - item.before.length : at, word.start)
    const [before, after] = undo ? [word.after, word.before] : [word.before, word.after]
    if (edit.before.slice(start, start + before.length) !== before) refuse(word)
    // Anchor on the spoken character at or after the start, then step back over the same white space.
    const anchor = from.findIndex(index => index >= start)
    if (anchor < 0) refuse(word)
    // Words added in the white space where the speaker changes could belong to either one.
    // What an old edit removed right there could too, with or without white space.
    if (!before.trim() && (undo || start < from[anchor]) && !edit.before.slice(start, from[anchor]).trim()
      && [...edit.after.matchAll(label)].some(match => match.index + match[0].length === to[anchor])) {
      throw new Error(`${edit.segmentId}：「${after.trim()}」加在换人的地方，分不清是谁说的，请连同前一个或后一个词一起写`)
    }
    const place = to[anchor] - (from[anchor] - start)
    if (place < 0 || edit.after.slice(place, to[anchor]) !== edit.before.slice(start, from[anchor])
      || edit.after.slice(place, place + before.length) !== before) refuse(word)
    next.before = next.before.slice(0, start) + after + next.before.slice(start + before.length)
    next.after = next.after.slice(0, place) + after + next.after.slice(place + before.length)
  }
  return next
}

/**
 * Existing edits followed by the new ones: speaker edits carry the new words, a turn given again replaces its old edit,
 * and a word edit replaces the earlier ones it covers. The speaker edit then starts again from the text without them.
 * A turn given again in a passage that also has a speaker edit is not carried into it; the server refuses that pair.
 */
export function listeningWordsUnderSpeakers(existing, incoming) {
  const replacements = replacedListeningEdits(existing, incoming)
  const added = incoming.map(edit => {
    const replacement = replacements.find(item => item.edit === edit)
    if (replacement) return withHistory(replacement)
    if (edit.replaceReason !== undefined) throw new Error(`${edit.segmentId}：「${edit.before || edit.after}」没有盖住旧更正，不用写 replaceReason`)
    return edit
  })
  const gone = replacements.flatMap(({ olds }) => olds)
  const words = added.filter(({ scope }) => !scope)
  const carried = existing.filter(item => !gone.includes(item)).map(edit => {
    const inSegment = item => item.segmentId === edit.segmentId && item.scope !== 'speaker'
    const mine = edit.scope === 'speaker' ? words.filter(inSegment) : []
    if (!mine.length) return edit
    const earlier = existing.filter(inSegment)
    const undone = earlier.filter(item => gone.includes(item))
    const kept = earlier.filter(item => !gone.includes(item))
    const printed = undone.length ? carryWords(edit, undone, earlier, true) : edit
    return carryWords(printed, mine, kept)
  })
  // A turn is replaced whole, so a word inside an earlier replacement is mended by giving that turn again.
  const again = item => added.find(edit => edit.scope === 'turn' && item.scope === 'turn' && edit.segmentId === item.segmentId
    && edit.turnIndex === item.turnIndex && edit.start === item.start && edit.before === item.before)
  return [...carried.map(item => again(item) ?? item), ...added.filter(edit => !carried.some(item => again(item) === edit))]
}
