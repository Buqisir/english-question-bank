// X1–X3 (BUB-673): text that belongs to another part of the source — answers, analysis, scoring notes, exam
// instructions, another section's prose — left at the end or the start of a listening transcript, a model answer,
// a stem, an option or a passage. The extractor ends a transcript or a sample at a heading it knows; when the source
// prints none of them it runs on. These rules read the result, so an unknown heading or a wrong declared end still fails.
//
// Pure: checkSplicedText({ listening, samples, texts }) → [{ ruleId, level, where, excerpt, message }].
export const SPLICED_TEXT_RULES_VERSION = 'paper-qa-spliced-text-v2'

const HAN = /\p{Script=Han}/gu
// Word glosses 「(摘录)」 and quoted Chinese names 「“萌趣小筑”」 are part of the English text.
const GLOSS = /[(（][^()（）\n]{0,40}[)）]|[“"][^“”"\n]{0,20}[”"]|(?<![A-Za-z])['‘][^'‘’\n]{0,20}['’]/gu
// 「（第20题为推断题）」「(同义替换，prevent...)」 look like glosses but are teaching notes.
const NOTE = /[(（][^()（）\n]{0,80}(?:第\s*\d+\s*题|同义替换|推断题|主旨|细节题|解析|答案|本题|根据第)[^()（）\n]{0,80}[)）]/u
// 「21-25 ABCDA」 and 「21. A 22. B 23. C」, not 「60-50 BCE」 or 「10-12 BAGS」.
const ANSWER_ROW = /\d{1,2}\s*[-–—~～]\s*\d{1,2}[.．:：]?\s*(?!BCE\b)[A-G](?:\s?[A-G]){2,}\b|(?:\b\d{1,2}[.．、]\s*[A-G]\b[\s,，;；]*){3}/u
const PLACEHOLDER = /【[^】\n]{0,40}】|\[(?=[^\]\n]{0,20}\p{Script=Han})[^\]\n]{2,20}\]/u
const SAMPLE_LABEL = /^[\s【[]*(?:(?:参考)?(?:范文|示例|作文|样例)|(?:One )?Possible (?:Version|answer)|Sample|Version)\s*[一二三四五1-5]?(?![^\n]*(?:点评|解析|分析|点拨|评析|评分|评价|标准|要点))[^\n]{0,14}$/iu
// Chinese lines this short are glosses the brackets missed, not a spliced passage.
const HAN_LINE = 4
// Printed beside a transcript and never spoken: 「◆ due date」, 「①本句中…」, 「停10秒」, 「(Q12)」 where an answer is heard, the question number in 「4. M:」 or before the first word.
const BESIDE_SCRIPT = /[（(]Q ?\d{1,2}[)）]|[◆◇★☆●■▲△◎※➢►▶→①-⑳⑴-⑽]|停顿?\s*\d+\s*秒|播报|[（(]\s*\d+\s*秒|^\s*\d{1,2}\s*[.．、]?\s*(?=(?:[MW]|Man|Woman)\s*[:：])/u
const FIRST_NUMBER = /^\s*\d{1,2}[.．、]\s*(?=[A-Z])/u
const CHINESE_SPEAKER = /(?<!\p{Script=Han})[男女][士生声]?\s*\d?\s*[:：]/gu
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

/** Runs of lines holding something that is not the English text itself. One run is one finding: its excerpt
 *  carries the length, so a decision on a printed mark never covers text spliced in next to it or further down. */
function foreignSpots(text, { labels = false, spoken = false } = {}) {
  const spots = []
  let offset = 0
  let run = null
  for (const line of text.split('\n')) {
    let at = null
    if (!(labels && SAMPLE_LABEL.test(line))) {
      const note = NOTE.exec(line) ?? ANSWER_ROW.exec(line) ?? PLACEHOLDER.exec(line) ?? (spoken ? BESIDE_SCRIPT.exec(line) ?? (text.slice(0, offset).trim() ? null : FIRST_NUMBER.exec(line)) : null)
      const english = line.replace(GLOSS, '')
      if (hanCount(spoken ? english.replace(CHINESE_SPEAKER, '') : english) >= (spoken ? 1 : HAN_LINE)) at = line.search(/\p{Script=Han}/u)
      if (note && (at === null || note.index < at)) at = note.index
    }
    if (at !== null) {
      if (!run) spots.push(run = { at: offset + at, end: 0 })
      run.end = offset + line.length
    } else if (line.trim()) run = null
    offset += line.length + 1
  }
  return spots.map(({ at, end }) => {
    const excerpt = around(text, at)
    return end - at > 60 ? `${excerpt}…（到这一处结尾共 ${end - at} 个字符）` : excerpt
  })
}

/** Runs of SHINGLE or more words that `words` shares with another part of the paper. */
function sharedRuns(words, indexes, where) {
  const runs = []
  let run = null
  for (let at = 0; at + SHINGLE <= words.length; at += 1) {
    const key = words.slice(at, at + SHINGLE).join(' ')
    const other = indexes.map(index => index.get(key)).find(found => found && found !== where)
    if (!other) run = null
    else if (run?.other === other) run.end = at + SHINGLE
    else runs.push(run = { other, at, end: at + SHINGLE })
  }
  return runs.map(({ other, at, end }) => ({ other, text: words.slice(at, at + SHINGLE).join(' ') + (end - at > SHINGLE ? `…（共 ${end - at} 个词）` : '') }))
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
  const printed = shingleIndex(samples)

  for (const { where, number, text, seconds } of listening) {
    for (const spot of foreignSpots(text, { spoken: true })) add('X1.foreign-text', where, spot, `${where}的原文里有不是录音内容的文字`)
    const limit = number <= 5 ? LISTENING_MAX.short : LISTENING_MAX.long
    const words = wordsOf(text)
    if (text.length > limit) add('X2.too-long', where, around(text, text.length - 60), `${where}的原文长 ${text.length} 个字符，正常不超过 ${limit}`)
    else if (seconds > 0 && words.length > (number <= 5 ? seconds * MAX_WORDS_PER_SECOND.short : seconds / 2 * MAX_WORDS_PER_SECOND.long)) {
      add('X2.more-than-recorded', where, around(text, text.length - 60), `${where}的原文有 ${words.length} 个词，录音 ${Math.round(seconds)} 秒${
        number <= 5 ? '读不完' : '读不完两遍：先听录音是不是只切进了一遍，再看原文是不是多了内容'}`)
    }
    for (const shared of sharedRuns(words, [passages, speech], where)) add('X3.repeats-other-part', where, shared.text, `${where}的原文和${shared.other}有整句相同`)
  }
  for (const { where, taskType, text } of samples) {
    for (const spot of foreignSpots(text, { labels: true })) add('X1.foreign-text', where, spot, `${where}里有不是范文的文字`)
    const versions = Math.max(1, text.split('\n').filter(line => SAMPLE_LABEL.test(line)).length)
    const words = wordsOf(text)
    const limit = (SAMPLE_MAX_WORDS[taskType] ?? SAMPLE_MAX_WORDS.continuation) * versions
    if (words.length > limit) add('X2.too-long', where, around(text, text.length - 60), `${where}有 ${words.length} 个词，正常不超过 ${limit}`)
    for (const shared of sharedRuns(words, [speech, passages, printed], where)) add('X3.repeats-other-part', where, shared.text, `${where}和${shared.other}有整句相同`)
  }
  for (const { where, text } of texts) {
    for (const spot of foreignSpots(text)) add('X1.foreign-text', where, spot, `${where}里有不是题目的文字`)
  }
  return findings
}
