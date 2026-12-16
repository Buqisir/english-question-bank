// 拆词卡（BUB-518）：獭獭词典没有词条的派生词，查词落空时给拆解和释义，不再只说「该词暂未加入」。
// 数据是预制的 otter-data/word-breakdowns.json（scripts/paper-dictionary/word-breakdown/build-word-breakdowns.mjs，
// 释义取自 eqb-dictionary.sqlite，生产上没有那个库）；运行时只读这张表，不分类、不调模型。
// 表约 0.6 MB，第一次用时异步读进来，之后常驻。
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { affixNote } from '../../shared/paper-dictionary/affixes.mjs'
import { numberCompound } from '../../shared/paper-dictionary/numberCompound.mjs'
import { createWordGuess } from './wordGuess.mjs'

export const WORD_BREAKDOWN_SCHEMA = 'eqb-word-breakdown-v1'
const DEFAULT_FILE = path.join(import.meta.dirname, 'otter-data/word-breakdowns.json')
const WORD = /^[a-z]+(?:-[a-z]+)*$/u

/** 复数、三单（rebuilds、unhappinesses）表里不单收，退一步找原形。 */
function candidates(word) {
  const out = [word]
  if (word.endsWith('ies')) out.push(`${word.slice(0, -3)}y`)
  if (/(?:ss|sh|ch|x)es$/u.test(word)) out.push(word.slice(0, -2))
  if (word.endsWith('s') && !word.endsWith('ss')) out.push(word.slice(0, -1))
  return out
}

/** -ing/-ed（enforcing、reconsidered）：表里只收原形，退回去的原形还得有动词义才算。 */
function verbCandidates(word) {
  const out = []
  const stem = word.match(/^(.{3,})(?:ing|ed)$/u)?.[1]
  if (!stem) return out
  out.push(stem, `${stem}e`)
  if (/([b-df-hj-np-tv-z])\1$/u.test(stem)) out.push(stem.slice(0, -1))
  if (word.endsWith('ied')) out.push(`${word.slice(0, -3)}y`)
  return out
}
const hasVerbSense = row => row.senses?.some(sense => /^v/u.test(sense.pos ?? ''))

/**
 * createWordBreakdowns({ file, entryById, find }) → { lookup(surface) }
 *   entryById(id)：词条（要 headword）；词根词条不在了（被并掉、删了）就不给拆解和词根链接，只给释义。
 *   find(form)：按词头、变体、屈折形找词条；表里没有的词靠它现场拆（wordGuess.mjs）。
 */
export function createWordBreakdowns({ file = DEFAULT_FILE, entryById = () => null, find = () => null } = {}) {
  const guess = createWordGuess({ find })
  let loading = null
  const load = () => {
    loading ??= readFile(file, 'utf8').then(text => JSON.parse(text)).catch(error => {
      loading = null
      throw error
    })
    return loading
  }

  async function lookup(surface) {
    const word = String(surface ?? '').normalize('NFC').trim().toLowerCase().replace(/[‐‑–]/gu, '-')
    if (!WORD.test(word) || word.length > 48) return null
    const table = await load()
    const found = candidates(word).find(form => Object.hasOwn(table.words, form))
      ?? verbCandidates(word).find(form => Object.hasOwn(table.words, form) && hasVerbSense(table.words[form]))
    if (!found) return numberLookup(word, table.version) ?? guessLookup(word, table.version)
    const row = table.words[found]
    const link = entry => entry ? { entryId: entry.entryId, headword: entry.headword } : null
    const kind = row.kind === 'compound' ? 'compound' : 'derivation'
    let base = null
    let parts = null
    if (kind === 'compound') {
      // 合成词每个部件都要还在词典里，缺一个就只给释义。
      const entries = (row.parts ?? []).map(([, , id]) => entryById(id))
      if (row.parts && entries.every(Boolean)) parts = row.parts.map(([text], at) => ({ text, kind: 'part', entryId: entries[at].entryId }))
    } else {
      base = row.base ? entryById(row.base) : null
      // 只有名词义的词，末尾后缀按构成名词讲（recovery 的 -y 不是 rainy 的 -y）。
      const noun = row.senses.length > 0 && row.senses.every(sense => sense.pos === 'n.')
      parts = base && row.parts ? row.parts.map(([text, partKind], at) => {
        if (partKind === 'base') return { text, kind: partKind, entryId: base.entryId }
        const note = affixNote(text, partKind, { noun: noun && at === row.parts.length - 1 })
        return { text, kind: partKind, ...(note ? { zh: note.zh, examples: note.examples } : {}) }
      }) : null
    }
    return {
      schemaVersion: WORD_BREAKDOWN_SCHEMA,
      version: table.version,
      word: found,
      kind,
      base: base && parts ? link(base) : null,
      // 合成词两部分连起来正好是短语词条（breakthrough ↔ break through）：卡片上先指短语。
      phrase: parts && row.phrase ? link(entryById(row.phrase)) : null,
      parts,
      senses: row.senses,
      attribution: '释义：Open Dictionary / Wiktionary 衍生数据（CC BY-SA 4.0）',
    }
  }

  // 数词组合（one-tenth、twenty-first）按规则现算：部件能链到词条的链上（thirds → third，halves → half）。
  function numberLookup(word, version) {
    const number = numberCompound(word)
    if (!number) return null
    const entryOf = piece => piece === 'a' ? null
      : entryById(`w:${piece}`) ?? entryById(`w:${piece === 'halves' ? 'half' : piece.replace(/s$/u, '')}`)
    return {
      schemaVersion: WORD_BREAKDOWN_SCHEMA,
      version,
      word,
      kind: 'compound',
      base: null,
      phrase: null,
      parts: number.parts.map(piece => {
        const entry = entryOf(piece)
        return { text: piece, kind: 'part', ...(entry ? { entryId: entry.entryId } : {}) }
      }),
      senses: number.senses,
      attribution: '',
    }
  }

  // 现场拆（superteams → super- + team）：部件各给常用义或词缀说明，不替整个词编释义。
  function guessLookup(word, version) {
    for (const form of candidates(word)) {
      const guessed = guess(form)
      if (!guessed) continue
      return {
        schemaVersion: WORD_BREAKDOWN_SCHEMA,
        version,
        word: form,
        kind: guessed.kind,
        guessed: true,
        base: guessed.base ? { entryId: guessed.base.entryId, headword: guessed.base.headword } : null,
        phrase: guessed.phrase ? { entryId: guessed.phrase.entryId, headword: guessed.phrase.headword } : null,
        parts: guessed.parts,
        senses: [],
        attribution: '',
      }
    }
    return null
  }

  return { lookup, load }
}
