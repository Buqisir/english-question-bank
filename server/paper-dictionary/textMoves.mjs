// 正文改过字重新发布后，没改到的词的判义跟着挂到新原文上（BUB-720，契约见 docs/cuts/otter-index/contract.md §3.2）。
// 块原文逐字没变的由 placeMoves.mjs 管；这里只看改过的块：旧原文和新原文按词比，标点、引号、空格不算改动。
// 同一题组里拆段、并段、改段号都比得到：以两边都只出现一次的连续三个词为锚，向两头延伸到第一个不同的词。
// 不到六个词的短截另要旁证（dropLooseRuns）。一条判义要挂过去：它的词全在没改的一截里，左右各还有一个没改的词（或两边都在句首、句尾），原来的写法逐字相同。
import { sentenceSpans } from './placeMoves.mjs'

const RUN = 3
// 不到这么多个词的短截，三个词碰巧一样就可能认到别的段落去（all of my life 改成 all my life 以后，of my life 只剩另一段里有）。
const SURE = 6
const NEARBY = 2
const WORD = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu
const straight = text => text.replaceAll('‘', "'").replaceAll('’', "'")
const BLANK = /__\d+__/u

function tokensOf(text) {
  const wide = /[\u{10000}-\u{10FFFF}]/u.test(text)
  const at = wide ? offset => [...text.slice(0, offset)].length : offset => offset
  return [...text.matchAll(WORD)].map(found => ({ word: straight(found[0]), start: at(found.index), end: at(found.index + found[0].length) }))
}

const grams = function* (tokens) {
  for (let i = 0; i + RUN <= tokens.length; i++) yield [tokens.slice(i, i + RUN).map(token => token.word).join(' '), i]
}

/** 两边都只出现一次的三连词：{ 三连词: [块序号, 词序号] }，出现两次以上的记 null。 */
function uniqueGrams(sides) {
  const found = new Map()
  for (const [index, side] of sides.entries()) {
    for (const [gram, i] of grams(side.tokens)) found.set(gram, found.has(gram) ? null : [index, i])
  }
  return found
}

/** 每个词是不是一句的头一个、末一个。 */
function markSentences(side) {
  const { tokens, block } = side
  const spans = sentenceSpans(block.text, block.sentenceRule ?? null)
  side.spans = spans
  let sentence = 0
  let previous = -1
  for (const [i, token] of tokens.entries()) {
    while (sentence < spans.length - 1 && token.start >= spans[sentence][1]) sentence++
    if (sentence !== previous) {
      token.first = true
      if (i) tokens[i - 1].last = true
      previous = sentence
    }
  }
  if (tokens.length) tokens.at(-1).last = true
}

/** 每个词所在那一句的词；缩写按撇号拆开，there's 和 there is 差不多算一样。 */
const sentenceWords = side => side.words ??= (() => {
  const of = []
  let from = 0
  for (const [i, token] of side.tokens.entries()) {
    if (!token.last) continue
    const words = side.tokens.slice(from, i + 1).flatMap(item => item.word.toLowerCase().split("'"))
    for (; from <= i; from++) of[from] = words
  }
  return of
})()
/** 两句话有多像：共同的词占两句总词数的比例（0–1）。 */
function alike(a, b) {
  const left = new Map()
  for (const word of a) left.set(word, (left.get(word) ?? 0) + 1)
  let common = 0
  for (const word of b) if (left.get(word)) { common++; left.set(word, left.get(word) - 1) }
  return 2 * common / (a.length + b.length)
}

/** 短截要有旁证：所在的两句话大半一样，或同一句里相邻的另一截认得准、两截之间隔的词数也没怎么变。没有的不认。
 * 一截跨着两边都断句的地方就切开各算各的：后一句对得上，说明不了前一句句尾那几个词还是原来的。 */
function dropLooseRuns(side, map, news) {
  const runs = []
  for (const [i, to] of map.entries()) {
    if (!to) continue
    const last = runs.at(-1)
    if (last && last.i + last.length === i && last.b === to[0] && last.j + last.length === to[1]
      && !(side.tokens[i].first && news[to[0]].tokens[to[1]].first)) last.length++
    else runs.push({ i, b: to[0], j: to[1], length: 1, sure: false })
  }
  for (const run of runs) {
    run.sure = run.length >= SURE || alike(sentenceWords(side)[run.i], sentenceWords(news[run.b])[run.j]) >= 0.6
  }
  const crosses = (tokens, from, to) => tokens.slice(from, to).some(token => token.last)
  const follows = (run, next) => {
    if (!run || !next || run.b !== next.b) return false
    const [oldEnd, newEnd] = [run.i + run.length, run.j + run.length]
    return newEnd <= next.j && Math.abs((next.i - oldEnd) - (next.j - newEnd)) <= NEARBY
      && !(crosses(side.tokens, oldEnd - 1, next.i) && crosses(news[run.b].tokens, newEnd - 1, next.j))
  }
  for (let again = true; again;) {
    again = false
    for (const [at, run] of runs.entries()) {
      if (run.sure) continue
      if (runs[at - 1]?.sure && follows(runs[at - 1], run) || runs[at + 1]?.sure && follows(run, runs[at + 1])) run.sure = again = true
    }
  }
  for (const run of runs) if (!run.sure) for (let k = 0; k < run.length; k++) map[run.i + k] = null
}

function alignGroup(oldBlocks, newBlocks) {
  const sidesOf = blocks => blocks.map(block => ({ block, tokens: tokensOf(block.text), chars: null }))
  const olds = sidesOf(oldBlocks)
  const news = sidesOf(newBlocks)
  for (const side of [...olds, ...news]) markSentences(side)
  const before = uniqueGrams(olds)
  const after = uniqueGrams(news)
  // forward[旧块][词] = [新块, 词]；一个词对上两处的，两处都不要。
  const forward = olds.map(side => new Array(side.tokens.length).fill(undefined))
  const back = news.map(side => new Array(side.tokens.length).fill(undefined))
  const link = (a, i, b, j) => {
    const there = forward[a][i]
    const here = back[b][j]
    if (there === undefined && here === undefined) {
      forward[a][i] = [b, j]
      back[b][j] = [a, i]
      return true
    }
    if (there && there[0] === b && there[1] === j) return false
    if (there) back[there[0]][there[1]] = null
    if (here) forward[here[0]][here[1]] = null
    forward[a][i] = null
    back[b][j] = null
    return false
  }
  for (const [gram, from] of before) {
    const to = from && after.get(gram)
    if (!to) continue
    const [a, i] = from
    const [b, j] = to
    for (let k = 0; k < RUN; k++) link(a, i + k, b, j + k)
    const same = k => olds[a].tokens[i + k]?.word !== undefined && olds[a].tokens[i + k].word === news[b].tokens[j + k]?.word
    for (let k = -1; same(k) && link(a, i + k, b, j + k); k--);
    for (let k = RUN; same(k) && link(a, i + k, b, j + k); k++);
  }
  for (const [a, side] of olds.entries()) dropLooseRuns(side, forward[a], news)
  return { olds, news, forward }
}

/** 完形里空那一句改过的题：[{ groupId, number, before, after }]。选项自己没动的照样显示，词义要不要改得有人看一眼。 */
export function changedBlankSentences(oldBlocks, newBlocks) {
  const sentencesOf = blocks => {
    const found = new Map()
    for (const block of blocks) {
      if (block.locator.includes('#option=') || !BLANK.test(block.text)) continue
      const chars = [...block.text]
      for (const [start, end] of sentenceSpans(block.text, block.sentenceRule ?? null)) {
        const text = chars.slice(start, end).join('').trim()
        for (const [, number] of text.matchAll(/__(\d+)__/gu)) found.set(JSON.stringify([block.groupId, number]), text)
      }
    }
    return found
  }
  const words = text => tokensOf(text).map(token => token.word).join(' ')
  const after = sentencesOf(newBlocks)
  return [...sentencesOf(oldBlocks)].flatMap(([key, before]) => {
    const [groupId, number] = JSON.parse(key)
    const now = after.get(key)
    // 只是断句或分段不同，一句含着另一句的，不算改。
    const [was, is] = [` ${words(before)} `, now === undefined ? '' : ` ${words(now)} `]
    return now === undefined || was.includes(is) || is.includes(was) ? [] : [{ groupId, number: Number(number), before, after: now }]
  })
}

/**
 * 改过字的块怎么对。changed：原文变了的旧块；oldBlocks、newBlocks：整份卷的旧块、新块（找重复要看全）。
 * 返回 (旧块, 标注) → { next, locator, sentence, start, end, surface } 或原因：
 * edited 词改了或跨着改动处，beside 紧挨着改动，choice 完形选项。
 * 标注：{ sentence, start, end, surface }；不是按这版原文存的返回 null。
 */
export function createTextMover(changed, oldBlocks, newBlocks) {
  const groups = new Map()
  const newByGroup = Map.groupBy(newBlocks, block => block.groupId)
  const oldByGroup = Map.groupBy(oldBlocks, block => block.groupId)
  const wanted = new Set(changed)
  function groupOf(block) {
    if (!wanted.has(block)) return null
    if (!groups.has(block.groupId)) {
      const olds = oldByGroup.get(block.groupId) ?? []
      groups.set(block.groupId, { ...alignGroup(olds, newByGroup.get(block.groupId) ?? []), at: new Map(olds.map((old, index) => [old, index])),
        blanks: olds.some(old => !old.locator.includes('#option=') && BLANK.test(old.text)) })
    }
    return groups.get(block.groupId)
  }
  return (block, row) => {
    const group = groupOf(block)
    if (!group) return null
    const index = group.at.get(block)
    const old = group.olds[index]
    const [origin, until] = old.spans[row.sentence - 1] ?? []
    if (origin === undefined || origin + row.end > until) return null
    const start = origin + row.start
    const end = origin + row.end
    old.chars ??= [...block.text]
    const surface = old.chars.slice(start, end).join('')
    if (row.surface && straight(row.surface) !== straight(surface)) return null
    if (group.blanks && block.locator.includes('#option=')) return 'choice'
    const first = old.tokens.findIndex(token => token.end > start)
    let last = first
    if (first < 0 || old.tokens[first].start >= end) return 'edited'
    while (old.tokens[last + 1]?.start < end) last++
    const map = group.forward[index]
    if (!map[first]) return 'edited'
    const [b, j] = map[first]
    const linked = (i, k) => Boolean(map[i]) && map[i][0] === b && map[i][1] === k
    for (let i = first; i <= last; i++) if (!linked(i, j + i - first)) return 'edited'
    const next = group.news[b]
    const jLast = j + last - first
    const left = first > 0 && linked(first - 1, j - 1) || old.tokens[first].first && next.tokens[j].first
    const right = linked(last + 1, jLast + 1) || old.tokens[last].last && next.tokens[jLast].last
    if (!left || !right) return 'beside'
    const newStart = next.tokens[j].start + start - old.tokens[first].start
    const newEnd = next.tokens[jLast].end + end - old.tokens[last].end
    next.chars ??= [...next.block.text]
    const words = next.chars.slice(newStart, newEnd).join('')
    if (straight(words) !== straight(surface)) return 'edited'
    const at = next.spans.findIndex(([from, to]) => newStart >= from && newEnd <= to)
    if (at < 0) return 'edited'
    return { next: next.block, locator: next.block.locator, sentence: at + 1, start: newStart - next.spans[at][0], end: newEnd - next.spans[at][0], surface: words }
  }
}
