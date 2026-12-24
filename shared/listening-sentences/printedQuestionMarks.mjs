// 有的卷把答案依据的题号印在听力原文里（「[6] Sorry about that…」「[8]② It’s…」，BUB-638；
// 「…my attention. (5)」「(6) (7)」「(8,9)We’re…」「…is so good(Q5)!」「⑥I just paid…」，BUB-665），
// 页面和解析 PDF 又按依据原句自己标一次题号，同一个号就出现两遍。存着的原文不动，读出来给人看时去掉印着的那个。
// 只去本段题目的题号，而且这道题的依据原句在原文里找得到（页面一定会标出它的号）；别的括号内容原样留着。
// 只看号码：真的括号数字正好等于本段题号时分不出来（全库 323 份逐处看过，没有这种）。
// 题本只收了一段里的部分题时，没收的题的号也去掉：读的人手上没有那道题。
import { mergeLineWrappedAnalysis } from './lineWraps.mjs'

const MARK = /(?:\[(\d{1,3})\][\u2460-\u2473]?|[(（]Q?([1-9]\d?(?:[,，、] ?[1-9]\d?)*)[)）]|([\u2460-\u2473]))[ \t]*/gu
const HAN_AFTER = /^\p{Script=Han}/u
// 标记紧跟在词或标点后面（「out[6] and」）时，后面的空格留着，免得两个词粘在一起；开引号、开括号后面不用留。
// 直引号看前面：紧跟在词或标点后面的是收尾的引号。
const GLUED = /[^\s“‘"'(（]["']?$/u
// 标记后面直接是换行、结尾或标点时，前面的空格也一起去掉。
const NOTHING_AFTER = /^(?:$|[\n.,;:!?…])/u

/** 比对两句是不是同一句时用：不管是不是题号，印着的标记和空白都不看。 */
export const withoutPrintedMarks = text => text.replace(MARK, '').replace(/\s+/gu, '')

const numberOf = questionId => String(questionId).split(':').at(-1)

/** 一处标记写的题号；「(8,9)」是两道。 */
const markNumbers = ([, square, round, circled]) => (circled
  ? [String(circled.codePointAt(0) - 0x245f)]
  : (square ?? round).split(/[,，、]/u).map(number => String(Number(number))))

/**
 * 单独的带圈数字有两种用法：题号「⑥I just paid…」，和发音注释的脚注「①I listened…」「①本句中…」。
 * 这段里有一个不是本段的题号，或者后面直接跟着中文注释，就当脚注，一个都不去。
 */
function printedMarks(text, ownNumbers) {
  const marks = [...text.matchAll(MARK)]
  const circled = marks.filter(match => match[3])
  const footnotes = circled.some(match => !ownNumbers.has(markNumbers(match)[0])
    || HAN_AFTER.test(text.slice(match.index + match[0].length)))
  return { marks: footnotes ? marks.filter(match => !match[3]) : marks, footnotes }
}

/** 要去掉的几段 [{ start, end }]（UTF-16 偏移，按顺序、不相连）。 */
function markCuts(text, marks, numbers) {
  const cuts = []
  for (const match of marks) {
    if (!markNumbers(match).every(number => numbers.has(number))) continue
    const end = match.index + match[0].length
    if (cuts.at(-1)?.end === match.index) cuts.at(-1).end = end
    else cuts.push({ start: match.index, end })
  }
  for (const cut of cuts) {
    if (GLUED.test(text.slice(0, cut.start))) cut.end -= /[ \t]*$/u.exec(text.slice(cut.start, cut.end))[0].length
    if (!NOTHING_AFTER.test(text.slice(cut.end, cut.end + 1))) continue
    while (cut.start > 0 && /[ \t]/u.test(text[cut.start - 1])) cut.start -= 1
  }
  return cuts
}

const cutText = (text, cuts) => {
  let from = 0
  let out = ''
  for (const cut of cuts) {
    out += text.slice(from, cut.start)
    from = cut.end
  }
  return out + text.slice(from)
}

/** 原来的偏移 → 去掉标记后的偏移；落在标记里的算到标记开头。 */
const moved = (cuts, offset) => offset
  - cuts.reduce((sum, cut) => sum + Math.max(0, Math.min(offset, cut.end) - cut.start), 0)

/** 原文里的一段（一句、一条引文）去掉标记后的位置；标记去掉后露在两头的空白不算在内。 */
function placed(cuts, transcript, start, end) {
  let from = moved(cuts, start)
  let to = moved(cuts, end)
  if (to - from !== end - start) {
    while (from < to && /\s/u.test(transcript[from])) from += 1
    while (to > from && /\s/u.test(transcript[to - 1])) to -= 1
  }
  return [from, to]
}

/** 译文照着原文也抄了题号「（1）有什么建议吗？」，跟原文去掉同样的几道；译文没有偏移要跟着走。 */
function stripTranslation(text, numbers, footnotes) {
  if (typeof text !== 'string') return text
  return cutText(text, markCuts(text, [...text.matchAll(MARK)].filter(match => !footnotes || !match[3]), numbers))
}

/** 一段材料要去掉的标记、去掉后的原文和各题的依据原句；没有要去的返回 null。 */
function stripMaterial(material, questions) {
  if (typeof material?.transcript !== 'string') return null
  const { marks, footnotes } = printedMarks(material.transcript, new Set((material.questionIds ?? []).map(numberOf)))
  if (!marks.length) return null
  const quotes = (material.questionIds ?? []).flatMap(id => {
    const quote = questions?.[id]?.evidence?.quote
    const start = quote ? material.transcript.indexOf(quote) : -1
    return start < 0 ? [] : [{ id, start, end: start + quote.length }]
  })
  const numbers = new Set(quotes.map(({ id }) => numberOf(id)))
  for (;;) {
    const cuts = markCuts(material.transcript, marks, numbers)
    if (!cuts.length) return null
    const transcript = cutText(material.transcript, cuts)
    const shown = quotes.map(({ id, start, end }) => {
      const [from, to] = placed(cuts, transcript, start, end)
      return { id, from, quote: transcript.slice(from, to) }
    })
    // 引文按第一次出现的地方标高亮：去掉题号后和前面某句同文的，这道题的题号和引文里印着的题号
    // 都留着，不让高亮跳过去；还留不住就整段不动。
    const lost = quotes.filter((_, index) => !shown[index].quote || transcript.indexOf(shown[index].quote) !== shown[index].from)
    if (!lost.length) return { cuts, transcript, shown, translationZh: stripTranslation(material.translationZh, numbers, footnotes) }
    const before = numbers.size
    for (const { id, start, end } of lost) {
      numbers.delete(numberOf(id))
      for (const match of marks) if (match.index >= start && match.index < end) markNumbers(match).forEach(number => numbers.delete(number))
    }
    if (numbers.size === before) return null
  }
}

/** 去掉印在听力原文里的题号：整段原文、译文、逐句的文字和偏移、依据原句一起改。没有这种标记时返回原对象。 */
export function stripPrintedQuestionMarks(analysis) {
  if (!analysis?.materials || typeof analysis.materials !== 'object') return analysis
  const materials = { ...analysis.materials }
  const questions = { ...analysis.questions }
  let changed = false
  for (const [key, material] of Object.entries(analysis.materials)) {
    const stripped = stripMaterial(material, analysis.questions)
    if (!stripped) continue
    changed = true
    const { cuts, transcript, shown, translationZh } = stripped
    materials[key] = { ...material, transcript, ...(typeof translationZh === 'string' && { translationZh }) }
    if (Array.isArray(material.sentences)) {
      materials[key].sentences = material.sentences.map(sentence => {
        const [utf16Start, utf16End] = placed(cuts, transcript, sentence.utf16Start, sentence.utf16End)
        return { ...sentence, en: transcript.slice(utf16Start, utf16End), utf16Start, utf16End }
      }).filter(sentence => sentence.utf16Start < sentence.utf16End)
    }
    for (const { id, quote } of shown) {
      const question = analysis.questions[id]
      if (quote !== question.evidence.quote) questions[id] = { ...question, evidence: { ...question.evidence, quote } }
    }
  }
  return changed ? { ...analysis, materials, questions } : analysis
}

/** 听力讲评给人看之前的统一处理：先合印刷折行（BUB-478），再去掉印着的题号（BUB-638）。 */
export function listeningAnalysisForReading(analysis) {
  return stripPrintedQuestionMarks(mergeLineWrappedAnalysis(analysis))
}

/**
 * 连读标注 { 句 id: marks[] } 跟着挪。material 的句子和 marks 的偏移都是去标记之前的（折行已合并）；
 * questions 是讲评里的 questions。整个落在标记里的标注丢掉。
 */
export function stripPrintedMarkOffsets(material, questions, marks) {
  const stripped = stripMaterial(material, questions)
  if (!stripped) return marks
  const { cuts, transcript } = stripped
  const out = { ...marks }
  for (const sentence of material.sentences ?? []) {
    if (!Array.isArray(out[sentence.id])) continue
    const [head] = placed(cuts, transcript, sentence.utf16Start, sentence.utf16End)
    const at = offset => Math.max(0, moved(cuts, sentence.utf16Start + offset) - head)
    out[sentence.id] = out[sentence.id].map(mark => ({ ...mark, from: at(mark.from), to: at(mark.to) }))
      .filter(mark => mark.from < mark.to)
  }
  return out
}
