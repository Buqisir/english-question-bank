// 挖空默写 rules: which words of a block's text become blanks. The recipe
// stores only the result (block.blanks, word indexes from copybookWords), so
// the printed page never depends on these rules; the editor runs them when
// the teacher presses a button. All rules, no model (Owner 2026-12-09).
//
// Studied before choosing (2026-12-10): Cognito's cloze generator offers
// "key words, every 5th, 7th or 10th word, or your own picks"; Anki Cloze
// Anything keeps cloze marks inline in the text; Chinese 首字母填空 shows
// the first letter. We keep the marks out of the text (an index list) so
// 描红 and 抄写 read the same text, and offer 连接词, 每 N 词 A/B 版 (two
// complementary versions against copying) and the teacher's own picks.

import { copybookSentences, copybookWords } from './copybookRecipe.mjs'

// Linking words and phrases high-school writing is marked on. A phrase
// blanks all its words.
const CONNECTIVES = [
  'however', 'therefore', 'moreover', 'furthermore', 'besides', 'meanwhile', 'otherwise', 'instead',
  'although', 'though', 'whereas', 'while', 'because', 'since', 'unless', 'thus', 'hence', 'finally',
  'firstly', 'secondly', 'thirdly', 'lastly', 'first', 'second', 'third', 'then', 'nevertheless',
  'additionally', 'consequently', 'similarly', 'overall', 'anyway',
  'in addition', 'as a result', 'what is more', "what's more", 'for example', 'for instance', 'in conclusion',
  'in a word', 'in short', 'on the other hand', 'on the one hand', 'not only', 'but also', 'as well as',
  'above all', 'after all', 'in fact', 'as long as', 'so that', 'even though', 'even if', 'in order to',
  'to begin with', 'last but not least', 'all in all', 'as a matter of fact', 'to sum up', 'at last',
].map(phrase => phrase.split(' '))

// Words never worth a blank in 每 N 词: articles, auxiliaries, pronouns and
// other short function words a student fills without recalling anything.
const SKIP = new Set(['a', 'an', 'the', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'at', 'for', 'by', 'with', 'is', 'am', 'are',
  'was', 'were', 'be', 'been', 'it', 'its', 'i', 'you', 'he', 'she', 'we', 'they', 'me', 'him', 'her', 'us', 'them', 'my',
  'your', 'his', 'our', 'their', 'this', 'that', 'these', 'those', 'do', 'does', 'did', 'have', 'has', 'had', 'will',
  'would', 'can', 'could', 'not', 'so', 'as', 'if', 'from', 'up'])

const key = word => word.core.toLowerCase().replace(/[’]/gu, "'")

export function connectiveBlanks(text) {
  const words = copybookWords(text)
  const picked = new Set()
  for (let at = 0; at < words.length; at += 1) {
    for (const phrase of CONNECTIVES) {
      if (phrase.every((part, offset) => words[at + offset] && key(words[at + offset]) === part)) {
        phrase.forEach((_, offset) => picked.add(at + offset))
      }
    }
  }
  return [...picked].sort((a, b) => a - b)
}

// Every nth content word, the first sentence left whole (classic cloze
// keeps an intact lead-in). version 'A' starts with the first counted word,
// 'B' half a step later, so the two versions share no blank.
export function everyNthBlanks(text, n = 5, version = 'A') {
  const words = copybookWords(text)
  const firstSentence = copybookWords(copybookSentences(text)[0] ?? '').length
  const counted = words.filter(word => word.index >= firstSentence && word.core.length >= 3 && !SKIP.has(key(word)) && /\p{L}/u.test(word.core))
  const offset = version === 'B' ? Math.floor(n / 2) : 0
  return counted.filter((_, at) => at % n === offset % n).map(word => word.index)
}

// After the teacher edits the text, a blank follows its word: the k-th
// occurrence of the same word (case-insensitive) keeps its blank.
export function remapBlanks(oldText, newText, blanks) {
  const before = copybookWords(oldText)
  const wanted = new Map()
  const seen = new Map()
  for (const word of before) {
    const k = key(word)
    const nth = seen.get(k) ?? 0
    seen.set(k, nth + 1)
    if (blanks.includes(word.index)) wanted.set(`${k}#${nth}`, true)
  }
  const after = copybookWords(newText)
  const count = new Map()
  const result = []
  for (const word of after) {
    const k = key(word)
    const nth = count.get(k) ?? 0
    count.set(k, nth + 1)
    if (wanted.has(`${k}#${nth}`)) result.push(word.index)
  }
  return result
}
