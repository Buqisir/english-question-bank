// 有的卷把答案依据的题号印在听力原文里（「[6] Sorry about that…」「[8]② It’s…」，BUB-638），
// 页面和解析 PDF 又按依据原句自己标一次题号，同一个号就出现两遍。存着的原文不动，读出来给人看时去掉印着的那个。
// 只去本段题目的题号，而且这道题的依据原句在原文里找得到（页面一定会标出它的号）；别的方括号内容原样留着。
import { mergeLineWrappedAnalysis } from './lineWraps.mjs'

const MARK = /\[(\d{1,3})\][\u2460-\u2473]?[ \t]*/gu
// 标记后面直接是换行、结尾或标点时，前面的空格也一起去掉。
const NOTHING_AFTER = /^(?:$|[\n.,;:!?])/u

const numberOf = questionId => String(questionId).split(':').at(-1)

/** 要去掉的几段 [{ start, end }]（UTF-16 偏移，按顺序、不相连）。 */
function markCuts(text, numbers) {
  const cuts = []
  for (const match of text.matchAll(MARK)) {
    if (!numbers.has(String(Number(match[1])))) continue
    const end = match.index + match[0].length
    if (cuts.at(-1)?.end === match.index) cuts.at(-1).end = end
    else cuts.push({ start: match.index, end })
  }
  for (const cut of cuts) {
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

function materialCuts(material, questions) {
  if (typeof material?.transcript !== 'string' || !material.transcript.includes('[')) return []
  const numbers = new Set((material.questionIds ?? []).filter(id => {
    const quote = questions?.[id]?.evidence?.quote
    return quote && material.transcript.includes(quote)
  }).map(numberOf))
  return markCuts(material.transcript, numbers)
}

function stripSentence(sentence, transcript, cuts) {
  const utf16Start = moved(cuts, sentence.utf16Start)
  const utf16End = moved(cuts, sentence.utf16End)
  return { ...sentence, en: transcript.slice(utf16Start, utf16End), utf16Start, utf16End }
}

/** 去掉印在听力原文里的题号：整段原文、逐句的文字和偏移、依据原句一起改。没有这种标记时返回原对象。 */
export function stripPrintedQuestionMarks(analysis) {
  if (!analysis?.materials || typeof analysis.materials !== 'object') return analysis
  const materials = { ...analysis.materials }
  const questions = { ...analysis.questions }
  let changed = false
  for (const [key, material] of Object.entries(analysis.materials)) {
    const cuts = materialCuts(material, analysis.questions)
    if (!cuts.length) continue
    changed = true
    const transcript = cutText(material.transcript, cuts)
    materials[key] = { ...material, transcript }
    if (Array.isArray(material.sentences)) {
      materials[key].sentences = material.sentences.map(sentence => stripSentence(sentence, transcript, cuts))
        .filter(sentence => sentence.utf16Start < sentence.utf16End)
    }
    for (const id of material.questionIds) {
      const question = analysis.questions?.[id]
      const start = question?.evidence?.quote ? material.transcript.indexOf(question.evidence.quote) : -1
      if (start < 0) continue
      const quote = transcript.slice(moved(cuts, start), moved(cuts, start + question.evidence.quote.length))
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
  const cuts = materialCuts(material, questions)
  if (!cuts.length) return marks
  const out = { ...marks }
  for (const sentence of material.sentences ?? []) {
    if (!Array.isArray(out[sentence.id])) continue
    const head = moved(cuts, sentence.utf16Start)
    out[sentence.id] = out[sentence.id].map(mark => ({ ...mark,
      from: moved(cuts, sentence.utf16Start + mark.from) - head, to: moved(cuts, sentence.utf16Start + mark.to) - head }))
      .filter(mark => mark.from < mark.to)
  }
  return out
}
