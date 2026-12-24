// Rules over the listening explanation (listening-analysis-v1.json), BUB-682: a review of ten published
// papers found lost turns and swapped speakers that a reader of the page cannot tell from the Chinese alone.
//
//   LA1.translation-incomplete: the translation has other turns than the script, or is far too short for it.
//   LA2.speaker-swapped: the explanation gives the man words that only the woman says, or the other way round.
//   LA3.internal-note: a note about our own transcript stands in the translation or the summary.
//   LA4.sentence-untranslated: a sentence has no Chinese of its own, so its line on the page is blank (BUB-679).

import { mergeLineWrappedSentences } from '../listening-sentences/lineWraps.mjs'

export const LISTENING_ANALYSIS_RULES_VERSION = 'listening-analysis-v1'

// Chinese characters per English word: the library's median is 1.45, abridged translations stay below 0.87.
const SHORT = 0.87
const SHORT_FROM_WORDS = 40

export const EN_TURN = /^\s*(?:\(?Text \d+\)?\s*)?([A-Z][A-Za-z.’' ]{0,14})\s*[:：]/u
export const ZH_TURN = /^\s*([^\s:：，。？！“”]{1,8})\s*[:：]/u

// Word lists and notes the book prints under a script (「★ 剑桥大学…」), and their translation.
const BOOK_NOTE = /^\s*(?:[★◆※☆●]|(?:词语|单词|附)注)/u

/** A printed line that opens without a speaker goes on with the turn above it; one line may hold two turns. */
export function turns(text, label) {
  const found = []
  const lines = String(text ?? '').replace(/(?<=[.!?。！？”"]) +(?=(?:[MW]|男|女)[:：])/gu, '\n').split('\n')
  for (const line of lines.filter(line => line.trim() && !BOOK_NOTE.test(line))) {
    const speaker = label.exec(line)
    if (speaker) found.push({ speaker: speaker[1].trim(), text: line.slice(speaker[0].length) })
    else if (found.length) found.at(-1).text += ` ${line}`
    else found.push({ speaker: '', text: line })
  }
  return found
}

const spoken = text => ` ${String(text).toLowerCase().replace(/[’']/gu, '').replace(/[^a-z0-9]+/gu, ' ').trim()} `

function incompleteTranslation({ segmentId, transcript, translationZh: translation }) {
  const translationZh = String(translation ?? '').replace(/^\s*注[:：].*$/gmu, '')
  const english = turns(transcript, EN_TURN)
  const chinese = turns(translationZh, ZH_TURN)
  const words = english.reduce((sum, turn) => sum + (turn.text.replace(/[’']/gu, '').match(/[A-Za-z0-9]+/gu) ?? []).length, 0)
  const characters = chinese.reduce((sum, turn) => sum + (turn.text.match(/[\u4e00-\u9fffA-Za-z0-9]/gu) ?? []).length, 0)
  const labelled = english.length > 1 && english.every(turn => turn.speaker) && chinese.length > 1 && chinese.every(turn => turn.speaker)
  if (labelled && english.length !== chinese.length) return `${segmentId}：原文 ${english.length} 轮，译文 ${chinese.length} 轮`
  if (words >= SHORT_FROM_WORDS && characters < words * SHORT) return `${segmentId}：原文 ${words} 词，译文只有 ${characters} 字`
  return null
}

// 「男士说……（English）」: only a plain saying verb right after the speaker, so that 「男士让女士……」 stays out,
// and so does 「女士让男士说明……」.
const SAID = /(?<![让请问]|不是|以为|当成)(男士|女士)(?:还|又|也|先|随后|后来|接着|最后|开头|一开始|明确)?(?:说|认为|提到|表示|觉得|回答|指出|承认|建议|提议|解释|抱怨)([^，。；！？（）男女]{0,30})（([A-Za-z][^（）]{6,})）/gu
// 「传球（passing）也是女士说……」
const SAID_AFTER = /（([A-Za-z][^（）]{4,})）(?:也|都|其实|只)?是(男士|女士)(?:[说提讲]的|说要|提议|建议|提到的)/gu

function swappedSpeakers(text, script) {
  const said = { M: '', W: '' }
  for (const { speaker, text: line } of script) {
    const who = { Man: 'M', Woman: 'W' }[speaker] ?? speaker
    if (Object.hasOwn(said, who)) said[who] += spoken(line)
  }
  if (!said.M || !said.W) return []
  const claims = [...[...String(text ?? '').matchAll(SAID)].map(([excerpt, who, , quote]) => ({ excerpt, who, quote })),
    ...[...String(text ?? '').matchAll(SAID_AFTER)].map(([excerpt, quote, who]) => ({ excerpt, who, quote }))]
  return claims.filter(({ who, quote }) => {
    // One may speak of a person the other has named.
    if (/^(?:(?:Mr|Mrs|Ms|Miss|Dr)\.? )?[A-Z][\w’'-]*(?:\s[A-Z][\w’'-]*)*\s?$/u.test(quote)) return false
    const words = spoken(quote.split(/…|\.{3}/u)[0])
    const [own, other] = who === '男士' ? [said.M, said.W] : [said.W, said.M]
    return words.trim() && !own.includes(words) && other.includes(words)
  }).map(({ excerpt }) => excerpt)
}

const NOTE = /(?:^|\n)\s*注[:：]|封存(?:原文|原稿|转写|稿)|当前原稿|请求指定|原转写|转写此处|录音稿|印刷稿|录音此处|I卷同音频|用词存疑|(?<![能资来电])源解析|送审(?:键|稿|版)|既有裁决|题面选项(?=[为是作列标写印])|原稿(?:说|强调|明确|并没有|把)|转写 (?=[A-Z])|(?<![\u4e00-\u9fff])转写/u

/** Sentences without Chinese, as the page shows them: the parts of a line the paper wrapped count as one. */
export function untranslatedSentences({ transcript, sentences } = {}) {
  return (mergeLineWrappedSentences(transcript, sentences) ?? []).filter(({ en, zh }) => /\p{Script=Latin}/u.test(en) && !zh?.trim?.())
}

/** Findings `{ ruleId, level, excerpt, message }`; LA1–LA3 are candidates until the library's false reports are read. */
export function checkListeningAnalysis(analysis) {
  const findings = []
  const add = (ruleId, excerpt, message, level = 'candidate') => findings.push({ ruleId, level, excerpt, message })
  const materials = Object.values(analysis?.materials ?? {}).filter(Boolean)
  // The oldest papers have no Chinese sentence by sentence at all; the page shows none, and that is no gap.
  const bySentence = materials.some(({ sentences }) => sentences?.some(({ zh }) => zh?.trim?.()))
  for (const material of materials) {
    if (bySentence) for (const { id, en } of untranslatedSentences(material)) {
      add('LA4.sentence-untranslated', `${id}：${en}`, '听力逐句译文缺这一句，学生点开是空白；照整段译文给这个句号补上中文', 'fail')
    }
    const incomplete = incompleteTranslation(material)
    if (incomplete) add('LA1.translation-incomplete', incomplete, '听力译文和原文对不齐，可能漏了整句；逐轮对照原文补全')
    for (const [name, text] of [['译文', String(material.translationZh ?? '').split('\n').filter(line => !BOOK_NOTE.test(line)).join('\n')], ['大意', material.summaryZh]]) {
      const note = NOTE.exec(text ?? '')
      if (note) add('LA3.internal-note', `${material.segmentId}：${text.slice(Math.max(0, note.index - 10), note.index + 40).trim()}`, `听力${name}里留着给内部看的注，学生会看到；删掉`)
    }
    const script = turns(material.transcript, EN_TURN)
    for (const questionId of material.questionIds ?? []) {
      const question = analysis.questions?.[questionId]
      for (const text of [question?.reasonZh, ...(Array.isArray(question?.distractors) ? question.distractors : []).map(entry => entry?.explanationZh)]) {
        const note = NOTE.exec(text ?? '')
        if (note) add('LA3.internal-note', `${questionId.split(':').at(-1)}：${text.slice(Math.max(0, note.index - 10), note.index + 40).trim()}`, '讲解里留着给内部看的注，学生会看到；删掉')
        for (const excerpt of swappedSpeakers(text, script)) add('LA2.speaker-swapped', `${questionId.split(':').at(-1)}：${excerpt}`, '讲解里这句英文是另一位说的；对照原文改说话人')
      }
    }
  }
  return findings
}
