// 「在卷子里」列到完形的选项时，光一个词看不出考的是什么：把那个空所在的原句一起给出（BUB-786）。
// 只说空在哪一句，不说哪个选项是答案；别的空也只留空。
import { indexSentences } from '../../shared/paper-selection/indexSentences.mjs'

const ANY_BLANK = /_{2,}\s*(\d+)\s*_{2,}/gu // 和 otterMatch 的 gapWords 同一写法：__45__、____45____
const SHOWN = '____'
const numberOf = questionId => /[:-](\d+)$/u.exec(questionId ?? '')?.[1] ?? null
// 切句前先把空换成同样长的一个词：句首的空（He sat. __7__, he left.）后面跟着小写，直接切会和上一句连成一句。
const asWord = blank => `X${'x'.repeat(blank.length - 1)}`

/**
 * questionId 那个空在 texts（这一组的正文各段）里的一句：{ text, ranges }，ranges 是空在句内的 code point 区间。
 * 找不到，或同一题号出现两处（分不清是哪一处）时返回 null，照旧只显示选项。
 */
export function clozeBlank(texts, questionId) {
  const number = numberOf(questionId)
  if (!number) return null
  const found = texts.flatMap(text => [...text.matchAll(ANY_BLANK)]
    .filter(match => Number(match[1]) === Number(number)).map(match => ({ text, at: match.index })))
  if (found.length !== 1) return null
  const [{ text, at }] = found
  const sentence = indexSentences(text.replace(ANY_BLANK, asWord)).find(item => item.start <= at && at < item.end)
  if (!sentence) return null
  const before = text.slice(sentence.start, at).replace(ANY_BLANK, SHOWN).trimStart()
  const after = text.slice(at, sentence.end).replace(ANY_BLANK, SHOWN).trimEnd()
  const start = [...before].length
  return { text: before + after, ranges: [[start, start + SHOWN.length]] }
}
