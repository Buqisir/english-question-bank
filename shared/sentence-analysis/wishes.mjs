// 「想看某句的分析」（BUB-739）里能选的句子：阅读、七选五、完形、语法填空的正文，照卷面一句一句切。
// 页面拿它给人选，服务器拿它核对，两边切出来一定是同一句。这个文件浏览器也用，不要引 node 模块。
import { LIST_MARKER, analysisSentences } from './resolveTarget.mjs'
import { MIN_KEY, sentenceKey } from './premade.mjs'

export const WISH_SENTENCE_MAX = 2000

/** 卷面上空的地方只印题号；断句、交给写稿的人都要写成「__63__」。at 把写成以后的位置换回卷面的位置。 */
function withBlanks(text, blanks = []) {
  let marked = ''
  let from = 0
  const shifts = []
  for (const blank of blanks) {
    marked += `${text.slice(from, blank.start)}__${text.slice(blank.start, blank.end)}__`
    shifts.push({ end: marked.length, grown: 4 * (shifts.length + 1), start: marked.length - (blank.end - blank.start) - 4, page: [blank.start, blank.end] })
    from = blank.end
  }
  marked += text.slice(from)
  const at = (index, closing) => {
    let grown = 0
    for (const shift of shifts) {
      if (index <= shift.start) break
      if (index < shift.end) return shift.page[closing ? 1 : 0]
      grown = shift.grown
    }
    return index - grown
  }
  return { marked, at }
}

/** 一份卷（或其中一组）能选的句子，按卷面顺序：{ key, sentence, groupId, streamId, start, end }，start/end 是 stream 里的位置。 */
export function pickableSentences(source, onlyGroupId = null) {
  return source.streams.flatMap(stream => {
    if (stream.role !== 'passage-body' || !stream.groupId || (onlyGroupId !== null && stream.groupId !== onlyGroupId)) return []
    return stream.leaves.filter(leaf => leaf.kind === 'paragraph').flatMap(leaf => {
      const { marked, at } = withBlanks(stream.text.slice(leaf.start, leaf.end), leaf.blanks)
      return analysisSentences(marked).flatMap(piece => {
        const text = marked.slice(piece.start, piece.end)
        const opening = text.trimStart()
        const start = piece.start + text.length - opening.length + (opening.match(LIST_MARKER)?.[0].length ?? 0)
        const end = piece.start + text.trimEnd().length
        const sentence = marked.slice(start, end)
        const key = sentenceKey(sentence)
        if (key.length < MIN_KEY || sentence.length > WISH_SENTENCE_MAX) return []
        return [{ key, sentence, groupId: stream.groupId, streamId: stream.streamId, start: leaf.start + at(start, false), end: leaf.start + at(end, true) }]
      })
    })
  })
}
