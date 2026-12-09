// Answer-key rules shared by the online walk-through and the import data checks (2026-12-09).
// Pure functions over the canonical passage text and the answer key, no I/O.
//
// A1: a grammar-fill answer capitalized in the middle of a sentence. The walk found
// 2020 浙江 1 月 60 "Compared" / 65 "And" and 2021 浙江 1 月 62 "Studied": the answer sheet lists
// each answer capitalized, the import copied it, and a case-sensitive scorer (or a student
// checking their own work) reads "compared" as wrong. Sentence-initial answers ("What", "The")
// and proper nouns stay as they are.

export const ANSWER_KEY_RULES_VERSION = 'answer-key-rules-v1'

const BLANK = /_{2,}\s*(\d{1,3})\s*_{2,}/gu
// Text before the blank that ends a sentence, or nothing at all (paragraph start).
const SENTENCE_END = /(?:^|[.!?。！？:：;；]["”’)）]*|["“‘(（])\s*$/u

function alternatives(answer) {
  return String(answer ?? '').split(/\s*(?:\/|／|;|；|\bor\b)\s*/u).map((part) => part.trim()).filter(Boolean)
}

// A word the passage itself capitalizes mid-sentence is a name (the US, Monday), so its answer
// keeps the capital.
function capitalizedMidSentence(word, paragraphs) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
  const pattern = new RegExp(`[a-z,]\\s+${escaped}\\b`, 'u')
  return paragraphs.some((text) => pattern.test(text.replace(BLANK, ' ')))
}

function isExempt(word, paragraphs) {
  return word === 'I' || /^I['’]/u.test(word)
    || /^[A-Z]{2,}\b/u.test(word) // acronyms
    || capitalizedMidSentence(word, paragraphs)
}

/**
 * @param {{ paragraphs: string[], answers: Map<number, string> | Record<string, string> }} input
 *   paragraphs: the grammar passage with blanks as __N__; answers: question number → answer.
 * @returns {{ ruleId, level, message, questionNo, answer, suggested, context }[]}
 */
export function checkGrammarAnswerCase({ paragraphs, answers }) {
  const byNo = answers instanceof Map ? answers : new Map(Object.entries(answers || {}).map(([no, value]) => [Number(no), value]))
  const findings = []
  for (const text of paragraphs || []) {
    for (const match of String(text).matchAll(BLANK)) {
      const questionNo = Number(match[1])
      const answer = byNo.get(questionNo)
      if (typeof answer !== 'string' || !answer.trim()) continue
      const before = text.slice(0, match.index)
      if (SENTENCE_END.test(before)) continue
      // A capitalized hint after the blank ("__56__ (China) food" → Chinese) asks for a proper
      // adjective, which keeps its capital.
      const hint = /^\s*[(（]\s*([^)）]*)[)）]/u.exec(text.slice(match.index + match[0].length))
      if (hint && /^\p{Lu}/u.test(hint[1])) continue
      const capitalized = alternatives(answer).filter((part) => /^\p{Lu}/u.test(part))
        .filter((part) => !isExempt(part.split(/\s+/u)[0], paragraphs))
      if (!capitalized.length) continue
      const suggested = alternatives(answer).length === 1
        ? answer.replace(/^\s*\p{Lu}/u, (letter) => letter.toLowerCase())
        : null
      findings.push({
        ruleId: 'A1.grammar-answer-capitalized-mid-sentence',
        level: 'fail',
        message: `语法填空第 ${questionNo} 题答案「${answer}」在句中却首字母大写`,
        questionNo, answer, suggested,
        context: `${before.slice(-40)}__${questionNo}__`,
      })
    }
  }
  return findings
}
