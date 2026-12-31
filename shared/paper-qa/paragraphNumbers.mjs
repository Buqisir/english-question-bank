// PN1, PN2 (BUB-679): a lecture that writes 「第 N 段」 by hand. The page counts paragraphs from the passage it
// shows (shared/analysis/readingProse.mjs), so a number typed into the prose goes wrong when the writer
// read it off the paragraph id (paper-960d0f8d names its first paragraph -title, its third -p2), or when
// two halves are joined later.
//   PN1: reading notes can carry [[paragraphId]], so a typed number is refused there in new lectures.
//        Published ones keep theirs: all 343 live papers were read on 2026-12-28 and none was wrong.
//   PN2: 七选五、完形、语法 have no such mark. There the English of the same clause settles it: it stands
//        in the passage, but in none of the paragraphs the clause names.
import { PARAGRAPH_TOKEN, passagePlace } from '../analysis/readingProse.mjs'

const DIGITS = '一二三四五六七八九'
const numberOf = text => {
  if (/^\d+$/u.test(text)) return Number(text)
  const [tens, ones] = text.includes('十') ? text.split('十') : ['0', text]
  return (tens === '0' ? 0 : tens ? DIGITS.indexOf(tens) + 1 : 1) * 10 + (ones ? DIGITS.indexOf(ones) + 1 : 0)
}
const NO = String.raw`(?:\d{1,2}|[一二三四五六七八九十]{1,3})`
const JOIN = String.raw`\s*(?:[、，,/]|和|与|及|至|到|[-–—~～])\s*(?:第\s*)?`
// 段 also counts stretches of life, time and sound: 第二段旅程, 第二段录音.
const STRETCH = '(?!旅程|旅途|旅行|路程|行程|经历|时间|时光|时期|日子|岁月|婚姻|感情|恋情|恋爱|友谊|关系|工作|职业|对话|独白|录音|听力|材料)'
const NAMED = new RegExp(String.raw`(?<!倒数)第\s*(${NO}(?:\s*段?${JOIN}${NO})*)\s*(?:自然)?段${STRETCH}|([首末尾]段|最后一段)`, 'gu')
const TYPED = new RegExp(String.raw`第\s*${NO}(?:${JOIN}${NO})*\s*(?:自然)?段${STRETCH}`, 'u')
const RANGE = new RegExp(String.raw`(${NO})\s*段?\s*(?:至|到|[-–—~～])\s*(?:第\s*)?(${NO})`, 'gu')

/** The paragraph numbers a piece of prose names, 首段 and 末段 included. */
export function namedParagraphs(prose, count) {
  const found = new Set()
  for (const [, list, edge] of String(prose ?? '').matchAll(NAMED)) {
    if (edge) { found.add(edge === '首段' ? 1 : count); continue }
    for (const no of list.match(new RegExp(NO, 'gu'))) found.add(numberOf(no))
    for (const [, from, to] of list.matchAll(RANGE)) for (let no = numberOf(from); no <= numberOf(to); no += 1) found.add(no)
  }
  return found
}

const words = text => ` ${String(text ?? '').normalize('NFKC').toLowerCase().replace(/[’‘]/gu, "'").replace(/\([^)]*\p{Script=Han}[^)]*\)/gu, ' ')
  .replace(/_{2,}\s*(?:\d{1,3}\s*_{2,})?/gu, ' ').replace(/[^\p{Script=Latin}\d']+/gu, ' ').trim()} `
// Quoted words worth looking up: two words together, or one long enough to be a content word.
const quotes = prose => (prose.match(/[A-Za-z][A-Za-z0-9’'‘\-]*(?:[\s,]+[A-Za-z0-9][A-Za-z0-9’'‘\-]*)*/gu) ?? []).filter(quote => /\s/u.test(quote.trim()) || quote.length >= 5)

/** Paragraphs as the page numbers them; null when the passage has section heads and no plain count. */
export function numberedParagraphs(group) {
  const numbered = new Map()
  for (const paragraph of group?.passage?.paragraphs ?? []) {
    const no = Number(/^第 (\d+) 段$/u.exec(passagePlace(group, paragraph.paragraphId))?.[1])
    if (no) numbered.set(no, `${numbered.get(no) ?? ''} ${paragraph.text}`)
  }
  return numbered.size ? new Map([...numbered].map(([no, text]) => [no, words(text)])) : null
}

/**
 * Each clause of `prose` that names a paragraph by number, with what the passage says about it.
 * 「第三段说这很费力（Sustaining the hut network）」: the English of the same clause should stand in that paragraph.
 * @returns {{ clause: string, named: number[], state: 'fits' | 'elsewhere' | 'beyond' | 'open', at: number[], quote: string }[]}
 *   elsewhere: the quoted words stand in the passage, but in none of the named paragraphs;
 *   beyond: the passage has no such paragraph; open: nothing quoted that would settle it
 */
export function namedParagraphClauses(prose, numbered) {
  if (!numbered) return []
  const count = Math.max(...numbered.keys())
  const out = []
  for (const clause of String(prose ?? '').replace(PARAGRAPH_TOKEN, ' ').split(/[，。；;！？\n]/u)) {
    const named = [...namedParagraphs(clause, count)]
    if (!named.length) continue
    const looked = quotes(clause).map(quote => ({ quote, at: [...numbered].filter(([, text]) => text.includes(words(quote))).map(([no]) => no) })).filter(({ at }) => at.length)
    const base = { clause: clause.trim(), named }
    if (named.some(no => no > count)) out.push({ ...base, state: 'beyond', at: [], quote: '' })
    else if (!looked.length) out.push({ ...base, state: 'open', at: [], quote: '' })
    else if (looked.some(({ at }) => at.some(no => named.includes(no)))) out.push({ ...base, state: 'fits', at: [], quote: '' })
    else out.push({ ...base, state: 'elsewhere', ...looked[0] })
  }
  return out
}

const SIDECARS = [['reading-choice', 'questions'], ['seven-choices', 'questions'], ['cloze', 'blanks'], ['grammar-fill', 'blanks']]
const TRANSLATION = /TranslationZh$/u
function proseOf(value, key = '') {
  if (typeof value === 'string') return /段/u.test(value) && !TRANSLATION.test(key) ? [value] : []
  return value && typeof value === 'object' ? Object.entries(value).flatMap(([name, item]) => proseOf(item, Array.isArray(value) ? key : name)) : []
}
// The reading prose whose marks validateReadingAnalysisShape already checks.
const markedProse = entry => [...(entry.locationParaphrases ?? []).map(relation => relation?.note),
  ...(entry.optionAnalysis ?? []).filter(option => option?.status === 'wrong').flatMap(option => [option.trap?.explanation, option.trap?.relationNote])].filter(text => typeof text === 'string')

/**
 * @param {{ analyses: object, groups: object, questions?: object }} input analyses by file stem (reading-choice, cloze, …)
 * @returns {{ ruleId: string, level: 'fail' | 'candidate', groupId: string, no: number | null, excerpt: string, message: string }[]}
 */
export function paragraphNumberFindings({ analyses, groups, questions = {} }) {
  const findings = []
  for (const [stem, field] of SIDECARS) for (const [groupId, group] of Object.entries(groups ?? {})) {
    const entries = (group.questionIds ?? []).map(id => [id, analyses[stem]?.[field]?.[id]]).filter(([, entry]) => entry)
    if (!entries.length) continue
    const numbered = numberedParagraphs(group)
    for (const [id, entry] of [...entries, [null, analyses[stem].groups?.[groupId]]]) {
      const no = questions[id]?.questionNo ?? null
      const add = (ruleId, level, excerpt, message) => findings.push({ ruleId, level, groupId, no, excerpt, message })
      if (stem === 'reading-choice' && id) for (const prose of markedProse(entry)) {
        const [typed] = prose.replace(PARAGRAPH_TOKEN, ' ').match(TYPED) ?? []
        if (typed) add('PN1.typed-paragraph-number', 'fail', prose, `讲解里手写了「${typed}」，改成 [[paragraphId]]，由页面数第几段（段落编号里的 p2、p3 不是第几段）`)
      }
      for (const { clause, state, named, at, quote } of new Map(proseOf(entry).flatMap(prose => namedParagraphClauses(prose, numbered)).map(item => [item.clause, item])).values()) {
        if (state === 'beyond') add('PN2.paragraph-number-mismatch', 'fail', clause, `写到第 ${Math.max(...named)} 段，这篇只有 ${Math.max(...numbered.keys())} 段`)
        if (state === 'elsewhere') add('PN2.paragraph-number-mismatch', 'candidate', clause, `「${quote}」在第 ${at.join('、')} 段，讲解写的是第 ${named.join('、')} 段；对原文，写错就改`)
      }
    }
  }
  return findings
}
