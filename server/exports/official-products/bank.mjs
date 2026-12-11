// Real exam items for an official handout, read from a paper asset and its
// grammar-fill analysis. Every other blank in the sentence is filled with its
// authoritative answer; the target blank is kept as a marker so one sentence
// can print as a practice line or as a worked example.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { sentenceAround } from '../companion-analysis/grammarFill.mjs'
import { grammarTopic } from '../companion-analysis/grammarTopic.mjs'
import { escapeHtml } from '../companion-analysis/text.mjs'

const MARK = '\u0001'

// 官方答案里「which/that」「When,As」是几个都对的写法。语料（句子里填回去的词）只印第一个，
// 「两个都行」由编者的文字去说（规划线程 12-11 定）。
export const answerAlternatives = (answer) => String(answer).split(/\s*[/,，]\s*/u).filter(Boolean)
const corpusAnswer = (answer) => answerAlternatives(answer)[0]
const BLANK = /\s*__(\d+)__\s*(?:[（(]\s*([^)）]*?)\s*[)）])?/gu

export function paperLabel(paperId) {
  const zj = paperId.match(/^paper-zj-(\d{4})-(jan|jun|jul)$/u)
  if (zj) return `${zj[1]} 浙江卷（${{ jan: 1, jun: 6, jul: 7 }[zj[2]]} 月）`
  const national = paperId.match(/^paper-(\d{4})-(i|ii|jia|yi|bing)$/u)
  if (!national) return paperId
  const [, year, kind] = national
  return { i: `${year} 新课标Ⅰ卷`, ii: `${year} 新课标Ⅱ卷`, jia: `${year} 全国甲卷`, yi: `${year} 全国乙卷`, bing: `${year} 全国丙卷` }[kind]
}

export function createBank(paperAssetsDir) {
  const cache = new Map()
  const load = (paperId) => {
    if (!cache.has(paperId)) {
      const dir = path.join(paperAssetsDir, paperId, 'latest')
      cache.set(paperId, {
        asset: JSON.parse(readFileSync(path.join(dir, 'paper-asset.json'), 'utf8')),
        analysis: JSON.parse(readFileSync(path.join(dir, 'analyses', 'grammar-fill-analysis-v1.json'), 'utf8')),
      })
    }
    return cache.get(paperId)
  }

  function item(paperId, no) {
    const { asset, analysis } = load(paperId)
    const [questionId, entry] = Object.entries(analysis.blanks).find(([, blank]) => blank.blankNo === no) || []
    if (!entry) throw new Error(`${paperId} 没有第 ${no} 空的分析`)
    const answerOf = (number) => {
      const question = Object.values(asset.content.questions).find((q) => q.questionNo === number)
      return asset.answerKey.answers[question?.questionId]?.answer
    }
    const answer = answerOf(no)
    if (!answer) throw new Error(`${paperId} 第 ${no} 空没有官方答案`)
    const paragraph = Object.values(asset.content.groups)
      .flatMap((group) => group.passage?.paragraphs || [])
      .find((p) => p.text.includes(`__${no}__`))
    let hint = null
    const text = paragraph.text.replace(BLANK, (match, number, given) => {
      if (Number(number) === no) { hint = given || null; return ` ${MARK} ` }
      const other = answerOf(Number(number))
      if (!other) throw new Error(`${paperId} 第 ${number} 空没有答案，句子拼不完整`)
      return ` ${corpusAnswer(other)} `
    }).replace(/\s+/gu, ' ').replace(/\s+([,.;:!?，。；：！？）)])/gu, '$1').replace(/([（(])\s+/gu, '$1').trim()
    const points = Array.from(text)
    const at = points.indexOf(MARK)
    const [from, to] = sentenceAround(points, at, at + 1)
    const sentence = points.slice(from, to).join('').trim()
    const lead = sentence.slice(0, sentence.indexOf(MARK))
    const clues = (entry.evidence || []).filter((e) => e.signalSide === 'passage' && e.signalText).map((e) => e.signalText)
    return {
      paperId, no, label: paperLabel(paperId), source: `${paperLabel(paperId)} 第 ${no} 题`,
      answer, answers: answerAlternatives(answer), corpusAnswer: corpusAnswer(answer), hint: hint ?? entry.hint ?? null, entry,
      topic: grammarTopic(entry, lead),
      sentence, clues,
      filledText: sentence.replace(MARK, corpusAnswer(answer)),
    }
  }

  // The sentence as HTML: the target as a write-in blank, or the answer in bold
  // with the analysis' clue words on the tint.
  function sentenceHtml(it, { mode }) {
    const parts = it.sentence.split(MARK)
    const tint = (plain) => {
      let html = escapeHtml(plain)
      if (mode !== 'filled') return html
      for (const clue of it.clues) {
        const safe = escapeHtml(clue).replace(/\s*__\d+__\s*/gu, ' ').trim()
        if (safe.length > 2 && html.includes(safe)) html = html.replace(safe, `<span class="source-underline">${safe}</span>`)
      }
      return html
    }
    const middle = mode === 'filled'
      ? `<b class="answer-fill">${escapeHtml(it.corpusAnswer ?? it.answer)}</b>`
      : `<span class="practice-blank"></span>${it.hint ? `<span class="practice-hint">(${escapeHtml(it.hint)})</span>` : ''}`
    return `${tint(parts[0])}${parts[0].endsWith(' ') || !parts[0] ? '' : ' '}${middle}${/^[\s,.;:!?’”]/u.test(parts[1]) ? '' : ' '}${tint(parts[1])}`
  }

  // Every blank of one facet across the bank: the 考点卡 counts come from here.
  function facetStats(facet, paperIds) {
    const blanks = paperIds.flatMap((paperId) => Object.values(load(paperId).analysis.blanks || {})
      .filter((blank) => blank.facetKey === facet).map((blank) => ({ paperId, ...blank })))
    return { paperCount: paperIds.length, papersWith: new Set(blanks.map((b) => b.paperId)).size, blanks }
  }

  return { item, sentenceHtml, load, facetStats }
}
