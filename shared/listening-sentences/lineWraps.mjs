// 印刷原文的折行（"…During the\nfestival, you can…"）不是句子边界（BUB-478）。
// 导题切句（scripts/import-pipeline/listening-sentence-align.mjs）和服务端读句子时的合并
// 用同一套判断：上一行没有句末标点、下一行不是说话人标签开头，这个换行就是折行。

import { periodsInsideSentence } from './sentencePeriods.mjs'

const SENTENCE_END = /[.!?…。！？]["'’”)\]）」]*\s*$/u
// 行尾是说话人标签（"W:" 后面换行才是话）也不算折行。
const TRAILING_SPEAKER = /(?:^|[^A-Za-z])(?:[A-Z]\d?|Speaker \d+|Man|Woman):\s*$/u
// 换行一边是中文、讲解符号（★ ◆、（第 20 题为推断题）这类批注）不并进英文句子。
const NOT_ENGLISH_START = /^[ \t]*[^\x00-\x7F‘’“”…—–]/u
const NOT_ENGLISH_END = /[^\x00-\x7F‘’“”…—–]\s*$/u
// 和切句的说话人标签同一写法（W:/M:、A:、Speaker 1:、Man:、Woman:）。
const SPEAKER_LABEL = /^[ \t]*(?:[A-Z]\d?|Speaker \d+|Man|Woman):/u
/** 折行两边的录音间隔超过这么多秒就不合（口语里一行没句末标点很常见）。 */
export const LINE_WRAP_MAX_PAUSE_SECONDS = 1.5
/**
 * 服务端合并句的规则版本。改这个文件里会改变合并结果的判断（标点、标签、间隔秒数等）时加一：
 * 獭獭词典索引用它做听力原文的输入版本，变了只重建有听力原文的卷（otterIndexer.mjs）。
 * 推这类提交前先告诉「搭好獭獭词典存储和自动进词」线程定上线时机。
 */
export const LINE_WRAP_RULE_VERSION = 'listening-input-2'

/** before 以换行前的一行结尾、after 以换行后的一行开头；返回这个换行是不是印刷折行。 */
export function isLineWrapBreak(before, after) {
  return /\S/u.test(before) && !SENTENCE_END.test(before) && !TRAILING_SPEAKER.test(before)
    && !NOT_ENGLISH_END.test(before)
    && !SPEAKER_LABEL.test(after) && !NOT_ENGLISH_START.test(after)
}

// 旧卷把缩写的点当句号断开的（「by Pearl S. | Buck」，BUB-751）：点和下一截之间只有空格，按现在的切句规则不是句末。
function cutAtAbbreviation(transcript, previous, next) {
  if (transcript[previous.utf16End - 1] !== '.') return false
  const lineStart = transcript.lastIndexOf('\n', previous.utf16Start) + 1
  // 看到行尾：「J. | K. | Simmons」里 J. 后面要看见姓才认得出。
  const lineEnd = transcript.indexOf('\n', next.utf16Start)
  return periodsInsideSentence(transcript.slice(lineStart, lineEnd < 0 ? undefined : lineEnd)).has(previous.utf16End - 1 - lineStart)
}

function wraps(transcript, previous, next) {
  const gap = transcript.slice(previous.utf16End, next.utf16Start)
  const spaces = /^[ \t]+$/u.test(gap)
  if (!spaces && !/^[ \t]*\n[ \t]*$/u.test(gap)) return false
  if ((previous.speaker ?? null) !== (next.speaker ?? null)) return false
  if (!Array.isArray(previous.passes) || !Array.isArray(next.passes) || previous.passes.length !== next.passes.length) return false
  if (previous.passes.some((pass, n) => !pass || !next.passes[n])) return false
  // 缩写的点不靠停顿判断：切句时不看停顿，这里也不看，两边才对得上（「the Mt. | Qomolangma」录音停了 1.56 秒）。
  if (spaces) return cutAtAbbreviation(transcript, previous, next)
  if (previous.passes.some((pass, n) => next.passes[n].start - pass.end > LINE_WRAP_MAX_PAUSE_SECONDS)) return false
  return isLineWrapBreak(transcript.slice(0, previous.utf16End), transcript.slice(next.utf16Start))
}

/** 按原顺序分组：每组是要合成一句的原句序号。 */
export function lineWrapGroups(transcript, sentences) {
  const groups = []
  sentences.forEach((sentence, index) => {
    const last = groups.at(-1)
    if (last && typeof transcript === 'string' && wraps(transcript, sentences[last.at(-1)], sentence)) last.push(index)
    else groups.push([index])
  })
  return groups
}

function mergeGroup(transcript, parts) {
  const [first] = parts
  const last = parts.at(-1)
  const questionNumbers = [...new Set(parts.flatMap(part => part.questionNumbers ?? []))]
  const zh = parts.map(part => typeof part.zh === 'string' ? part.zh.trim() : '').filter(Boolean).join('')
  const merged = {
    ...first,
    en: transcript.slice(first.utf16Start, last.utf16End),
    utf16End: last.utf16End,
    passes: first.passes.map((pass, n) => ({ start: pass.start, end: last.passes[n].end })),
    mergedIds: parts.map(part => part.id),
  }
  if (zh) merged.zh = zh
  else delete merged.zh
  if (questionNumbers.length) merged.questionNumbers = questionNumbers
  return merged
}

/** 句子数组里把折行拆开的相邻句合回一句；沿用首句 id，mergedIds 列出原句 id。没有可合的原样返回。 */
export function mergeLineWrappedSentences(transcript, sentences) {
  if (!Array.isArray(sentences) || sentences.length < 2) return sentences
  const groups = lineWrapGroups(transcript, sentences)
  if (groups.length === sentences.length) return sentences
  return groups.map(group => group.length === 1 ? sentences[group[0]] : mergeGroup(transcript, group.map(index => sentences[index])))
}

/** listening-analysis-v1（或带 materials 的同形对象）：每段材料的句子合折行。没变返回原对象。 */
export function mergeLineWrappedAnalysis(analysis) {
  if (!analysis?.materials || typeof analysis.materials !== 'object') return analysis
  let changed = false
  const materials = {}
  for (const [key, material] of Object.entries(analysis.materials)) {
    const sentences = mergeLineWrappedSentences(material?.transcript, material?.sentences)
    if (sentences !== material?.sentences) {
      changed = true
      materials[key] = { ...material, sentences }
    } else materials[key] = material
  }
  return changed ? { ...analysis, materials } : analysis
}

/** 连读标注 { 句 id: marks[] }（偏移按那句 en 算）挪到合成句上：首句 id，后面几句的偏移加上它在合成句里的起点。 */
export function mergeLineWrappedMarks(transcript, sentences, marks) {
  if (!marks || !Array.isArray(sentences)) return marks
  const groups = lineWrapGroups(transcript, sentences)
  if (groups.length === sentences.length) return marks
  const out = { ...marks }
  for (const group of groups) {
    if (group.length === 1) continue
    const head = sentences[group[0]]
    const list = []
    let any = false
    for (const index of group) {
      const sentence = sentences[index]
      const own = out[sentence.id]
      if (index !== group[0]) delete out[sentence.id]
      if (!Array.isArray(own)) continue
      any = true
      const shift = sentence.utf16Start - head.utf16Start
      for (const mark of own) list.push(shift ? { ...mark, from: mark.from + shift, to: mark.to + shift } : mark)
    }
    if (any) out[head.id] = list
  }
  return out
}
