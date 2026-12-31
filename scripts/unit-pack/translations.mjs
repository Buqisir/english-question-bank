// 单元包「给中文写英文」用的句级译文：从各卷讲评文件里取，压成一份小 JSON，预制时按句查。
// 只读：调用方给讲评 JSON 对象，本模块不碰文件和数据库。
//
// 句级译文的四个来源（可信度从高到低，method 字段写明）：
//   listening        听力原文 listening-analysis-v1 每句自带 zh（按 segmentId + 句 id 对）
//   annotation       讲评 teachingContent.annotations 里 sourceRanges ↔ translationRanges 成对的片段（证据句、长难句结构）
//   long-sentence    旧格式 selectedLongSentences[].sourceText ↔ translationZh
//   paragraph-split  段落译文按句号切开，且中英句数相等时按顺序配对（可信度最低，只在前三种都没有时用）

const ANALYSIS_FILES = ['reading-choice-analysis-v1.json', 'seven-choices-analysis-v1.json', 'cloze-analysis-v1.json', 'grammar-fill-analysis-v1.json']
export const LISTENING_FILE = 'listening-analysis-v1.json'
export { ANALYSIS_FILES }

const norm = text => String(text ?? '').toLowerCase().replace(/[‘’]/gu, "'").replace(/[“”]/gu, '"').replace(/\s+/gu, ' ').trim()
const cpLen = text => Array.from(text).length

// 中文按句末标点切句；引号、括号跟在句末标点后的一起算进这一句。
export function splitZh(text) {
  return (String(text ?? '').match(/[^。！？!?…]+(?:[。！？!?]+|…+)[”’」』）)]*|[^。！？!?…]+$/gu) ?? []).map(s => s.trim()).filter(Boolean)
}

// 一卷的讲评 → 紧凑译文记录。analyses = { 'reading-choice-analysis-v1.json': obj, …, 'listening-analysis-v1.json': obj }
export function extractPaperTranslations(paperId, analyses) {
  const out = { paperId, pairs: [], paragraphs: [], listening: {} }
  for (const file of ANALYSIS_FILES) {
    const analysis = analyses[file]
    if (!analysis || (analysis.paperId && analysis.paperId !== paperId)) continue
    for (const [groupId, group] of Object.entries(analysis.groups ?? {})) {
      const tc = group?.teachingContent
      if (tc?.schemaVersion === 'objective-teaching-content-v1') {
        for (const p of tc.translation?.paragraphs ?? []) {
          if (typeof p.quote !== 'string' || !p.quote.trim()) continue
          out.paragraphs.push({ groupId, paragraphIds: p.sourceParagraphIds ?? [], zh: splitZh(p.quote) })
        }
        for (const a of tc.annotations ?? []) {
          if (a.kind === 'answer-insertion') continue
          const en = (a.sourceRanges ?? []).filter(r => r.textId === tc.sourceTextId && typeof r.quote === 'string')
          const zh = (a.translationRanges ?? []).filter(r => typeof r.quote === 'string')
          // 只收一段英文对一段中文的：多段拼起来的对不准句子。
          if (en.length !== 1 || !zh.length) continue
          out.pairs.push({ method: 'annotation', paragraphId: en[0].paragraphId ?? null, en: en[0].quote, zh: zh.map(r => r.quote).join('') })
        }
      }
      for (const s of group?.selectedLongSentences ?? []) {
        if (typeof s?.sourceText === 'string' && typeof s.translationZh === 'string' && s.translationZh.trim()) {
          out.pairs.push({ method: 'long-sentence', paragraphId: s.paragraphId ?? null, en: s.sourceText, zh: s.translationZh.trim() })
        }
      }
    }
  }
  const listening = analyses[LISTENING_FILE]
  if (listening && (!listening.paperId || listening.paperId === paperId)) {
    for (const [segmentId, material] of Object.entries(listening.materials ?? {})) {
      for (const s of material?.sentences ?? []) {
        if (s?.id !== undefined && typeof s.zh === 'string' && s.zh.trim()) out.listening[`${segmentId}|${s.id}`] = s.zh.trim()
      }
    }
  }
  return out
}

// 预制时查句：occ 来自 collectOccurrences（paperId、paragraphId、blockKind、sourceSentenceId、sentence 序号、sentenceCount），
// sentence = 这句原文（整理前）。返回 { zh, method } 或 null。
export function createTranslationLookup(papers) {
  const byPaper = new Map((papers ?? []).map(p => [p.paperId, p]))
  return function zhFor(occ, sentence) {
    const paper = byPaper.get(occ.paperId)
    if (!paper || !sentence) return null
    if (occ.blockKind === 'transcript') {
      const zh = paper.listening[`${occ.paragraphId}|${occ.sourceSentenceId}`]
      return zh ? { zh, method: 'listening' } : null
    }
    const want = norm(sentence)
    const len = cpLen(want)
    for (const method of ['annotation', 'long-sentence']) {
      // 英文片段要包住这一句，且不比这句长出三成（片段是整段或两三句时不用）。
      const hit = paper.pairs.find(p => p.method === method && (!p.paragraphId || p.paragraphId === occ.paragraphId)
        && norm(p.en).includes(want) && cpLen(norm(p.en)) <= len * 1.3)
      if (hit) return { zh: hit.zh, method }
    }
    const para = paper.paragraphs.find(p => p.paragraphIds.length === 1 && p.paragraphIds[0] === occ.paragraphId)
    if (para && occ.sentenceCount && para.zh.length === occ.sentenceCount && para.zh[occ.sentence - 1]) {
      return { zh: para.zh[occ.sentence - 1], method: 'paragraph-split' }
    }
    return null
  }
}
