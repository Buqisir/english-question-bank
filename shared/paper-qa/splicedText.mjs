// X1–X3 (BUB-673): text that belongs to another part of the source — answers, analysis, scoring notes, exam
// instructions, another section's prose — left at the end or the start of a listening transcript, a model answer,
// a stem, an option or a passage. The extractor ends a transcript or a sample at a heading it knows; when the source
// prints none of them it runs on. These rules read the result, so an unknown heading or a wrong declared end still fails.
//
// Pure: checkSplicedText({ listening, samples, texts }) → [{ ruleId, level, where, excerpt, message }].
export const SPLICED_TEXT_RULES_VERSION = 'paper-qa-spliced-text-v1'

const HAN = /\p{Script=Han}/gu
// Word glosses 「(摘录)」 and quoted Chinese names 「“萌趣小筑”」 are part of the English text.
const GLOSS = /[(（][^()（）\n]{0,40}[)）]|[“"'‘][^“”"'‘’\n]{0,20}[”"'’]/gu
// 「（第20题为推断题）」「(同义替换，prevent...)」 look like glosses but are teaching notes.
const NOTE = /[(（][^()（）\n]{0,80}(?:第\s*\d+\s*题|同义替换|推断题|主旨|细节题)[^()（）\n]{0,80}[)）]/u
const ANSWER_ROW = /\d{1,2}\s*[-–—~～]\s*\d{1,2}[.．:：]?\s*[A-G](?:\s?[A-G]){2,}/u
const PLACEHOLDER = /【[^】\n]{0,40}】|\[(?=[^\]\n]*\p{Script=Han})[^\]\n]{2,20}\]/u
const SAMPLE_LABEL = /^[\s【[]*(?:(?:参考)?(?:范文|示例|作文|样例)|(?:One )?Possible (?:Version|answer)|Sample|Version)\s*[一二三四五1-5]?[^\n]{0,14}$/iu
// Chinese lines this short are glosses the brackets missed, not a spliced passage.
const HAN_LINE = 4
// 344 papers, 2026-12-23: the longest real transcripts are 520 characters (Text 1–5) and 1,570 (Text 6–10).
const LISTENING_MAX = { short: 700, long: 2000 }
// The longest real samples are 270–290 words (application) and 330 (continuation) per printed version.
const SAMPLE_MAX_WORDS = { application: 340, continuation: 520 }
// Words per second, Text 1–5 read once and Text 6–10 twice. 1,604 long cuts, 2026-12-24: the fastest with both
// readings is 3.55; the 18 above 3.7 all hold one reading, the other left in the gap before the cut.
const MAX_WORDS_PER_SECOND = { short: 4, long: 3.7 }
const SHINGLE = 12

const hanCount = text => text.match(HAN)?.length ?? 0
const wordsOf = text => text.toLowerCase().match(/[a-z]+(?:[’'][a-z]+)*/gu) ?? []
const around = (text, index, width = 60) => text.slice(Math.max(0, index - 20), index + width).replace(/\s+/gu, ' ').trim()

/** The first place holding something that is not the English text itself, or null. */
function foreignSpot(text, { labels = false } = {}) {
  let offset = 0
  for (const line of text.split('\n')) {
    if (!(labels && SAMPLE_LABEL.test(line))) {
      const note = NOTE.exec(line) ?? ANSWER_ROW.exec(line) ?? PLACEHOLDER.exec(line)
      if (note) return offset + note.index
      if (hanCount(line.replace(GLOSS, '')) >= HAN_LINE) return offset + line.search(/\p{Script=Han}/u)
    }
    offset += line.length + 1
  }
  return null
}

/** A run of SHINGLE words that `words` shares with another part of the paper. */
function sharedRun(words, index, where) {
  for (let at = 0; at + SHINGLE <= words.length; at += 1) {
    const other = index.get(words.slice(at, at + SHINGLE).join(' '))
    if (other && other !== where) return { other, text: words.slice(at, at + SHINGLE).join(' ') }
  }
  return null
}

function shingleIndex(entries) {
  const index = new Map()
  for (const { where, text } of entries) {
    const words = wordsOf(text)
    for (let at = 0; at + SHINGLE <= words.length; at += 1) {
      const key = words.slice(at, at + SHINGLE).join(' ')
      if (!index.has(key)) index.set(key, where)
    }
  }
  return index
}

/**
 * listening: [{ where, number, text, seconds? }] — seconds is the length of the segment's cut in the recording;
 * samples: [{ where, taskType: 'application' | 'continuation', text }];
 * texts: [{ where, text }] — stems, options and passages of the English sections, not the writing prompts.
 */
export function checkSplicedText({ listening = [], samples = [], texts = [] }) {
  const findings = []
  const add = (ruleId, where, excerpt, message) => findings.push({ ruleId, level: 'fail', where, excerpt, message })
  const passages = shingleIndex(texts)
  const speech = shingleIndex(listening)

  for (const { where, number, text, seconds } of listening) {
    const spot = foreignSpot(text)
    if (spot !== null) add('X1.foreign-text', where, around(text, spot), `${where}的原文里有不是录音内容的文字`)
    const limit = number <= 5 ? LISTENING_MAX.short : LISTENING_MAX.long
    const words = wordsOf(text)
    if (text.length > limit) add('X2.too-long', where, around(text, text.length - 60), `${where}的原文长 ${text.length} 个字符，正常不超过 ${limit}`)
    else if (seconds > 0 && words.length > (number <= 5 ? seconds * MAX_WORDS_PER_SECOND.short : seconds / 2 * MAX_WORDS_PER_SECOND.long)) {
      add('X2.more-than-recorded', where, around(text, text.length - 60), `${where}的原文有 ${words.length} 个词，录音 ${Math.round(seconds)} 秒${
        number <= 5 ? '读不完' : '读不完两遍：先听录音是不是只切进了一遍，再看原文是不是多了内容'}`)
    }
    const shared = sharedRun(words, passages, where)
    if (shared) add('X3.repeats-other-part', where, shared.text, `${where}的原文和${shared.other}有整句相同`)
  }
  for (const { where, taskType, text } of samples) {
    const spot = foreignSpot(text, { labels: true })
    if (spot !== null) add('X1.foreign-text', where, around(text, spot), `${where}里有不是范文的文字`)
    const versions = Math.max(1, text.split('\n').filter(line => SAMPLE_LABEL.test(line)).length)
    const words = wordsOf(text)
    const limit = (SAMPLE_MAX_WORDS[taskType] ?? SAMPLE_MAX_WORDS.continuation) * versions
    if (words.length > limit) add('X2.too-long', where, around(text, text.length - 60), `${where}有 ${words.length} 个词，正常不超过 ${limit}`)
    const shared = sharedRun(words, speech, where) ?? sharedRun(words, passages, where)
    if (shared) add('X3.repeats-other-part', where, shared.text, `${where}和${shared.other}有整句相同`)
  }
  for (const { where, text } of texts) {
    const spot = foreignSpot(text)
    if (spot !== null) add('X1.foreign-text', where, around(text, spot), `${where}里有不是题目的文字`)
  }
  return findings
}
