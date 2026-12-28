// 拆词卡（BUB-518）：獭獭词典没有词条的派生词，查词落空时给拆解和释义，不再只说「该词暂未加入」。
// 数据是预制的 otter-data/word-breakdowns.json（scripts/paper-dictionary/word-breakdown/build-word-breakdowns.mjs，
// 释义取自 eqb-dictionary.sqlite，生产上没有那个库）；运行时只读这张表，不分类、不调模型。
// 表约 0.6 MB，第一次用时异步读进来，之后常驻。
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { affixNote } from '../../shared/paper-dictionary/affixes.mjs'
import { measureCompound, numberCompound } from '../../shared/paper-dictionary/numberCompound.mjs'
import { plainSenses } from '../../shared/paper-dictionary/plainGloss.mjs'
import { nounPossessiveBase } from '../../shared/paper-dictionary/nounPossessive.mjs'
import { contractionReadings } from '../../shared/paper-dictionary/contractions.mjs'
import { createWordGuess } from './wordGuess.mjs'

export const WORD_BREAKDOWN_SCHEMA = 'eqb-word-breakdown-v1'
const DEFAULT_FILE = path.join(import.meta.dirname, 'otter-data/word-breakdowns.json')
const DEFAULT_STRAY_FILE = path.join(import.meta.dirname, 'otter-data/stray-glosses.json')
const DEFAULT_GUESS_FILE = path.join(import.meta.dirname, 'otter-data/word-guess-judgments.json')
// 连字符词里可以有带撇号的段（bird's-eye）。
const WORD = /^(?:[a-z0-9]+|[a-z0-9]+(?:'[a-z]+)*(?:-[a-z0-9]+(?:'[a-z]+)*)+)$/u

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
 *   findPart(form)：连字符词的一段怎么找（正式词条，没有再退超纲词条）。
 */
export function createWordBreakdowns({ file = DEFAULT_FILE, strayFile = DEFAULT_STRAY_FILE, guessFile = DEFAULT_GUESS_FILE,
  entryById = () => null, find = () => null, findPart = find } = {}) {
  // 现场拆的离线判定（word-guess-judgments.json）：缺文件就只按安全规则拆。
  let guessLoading = null
  const loadGuess = () => {
    guessLoading ??= readFile(guessFile, 'utf8').then(text => {
      const table = JSON.parse(text)
      return createWordGuess({ find, findPart, judged: { allow: new Set(table.allow ?? []), block: new Set(table.block ?? []) }, parts: table.parts })
    }).catch(error => {
      if (error.code !== 'ENOENT') guessLoading = null
      return createWordGuess({ find, findPart })
    })
    return guessLoading
  }
  let loading = null
  const load = () => {
    loading ??= readFile(file, 'utf8').then(text => JSON.parse(text)).catch(error => {
      loading = null
      throw error
    })
    return loading
  }
  // 游离词原文义侧表（stray-glosses.json）：缺文件就当没有，不影响拆词卡。
  let strayLoading = null
  const loadStray = () => {
    strayLoading ??= readFile(strayFile, 'utf8').then(text => {
      const table = JSON.parse(text)
      const byForm = new Map()
      for (const [lemma, row] of Object.entries(table.words ?? {})) {
        if (row.status !== 'active') continue
        for (const form of [lemma, ...(row.forms ?? [])]) if (!byForm.has(form)) byForm.set(form, lemma)
      }
      return { table, byForm }
    }).catch(error => {
      if (error.code !== 'ENOENT') strayLoading = null
      return { table: { words: {} }, byForm: new Map() }
    })
    return strayLoading
  }
  const squash = text => String(text ?? '').normalize('NFC').toLowerCase().replace(/[‘’]/gu, "'").replace(/[“”]/gu, '"')
    .replace(/\s+/gu, ' ').trim()
  // 原句里挖空（____、41.____）在卷面上的样子不一样：只拿词所在、不跨空格线的那一截（前后各约 40 字）去比。
  const snippet = (sentence, forms) => {
    const text = squash(sentence)
    const piece = text.split(/_{2,}/u).find(part => forms.some(form => part.includes(form))) ?? text
    const at = Math.max(0, ...forms.map(form => piece.indexOf(form)))
    return piece.slice(Math.max(0, at - 40), at + 40).trim()
  }
  /** 侧表义项：锚点原句在点词所在段落里的排第一，标 inContext。 */
  async function straySenses(word, context) {
    const { table, byForm } = await loadStray()
    const lemma = candidates(word).map(form => byForm.get(form)).find(Boolean)
    if (!lemma) return null
    const here = context ? squash(context) : ''
    const forms = [lemma, ...(table.words[lemma].forms ?? [])]
    const senses = table.words[lemma].senses.map(sense => ({
      pos: sense.pos, zh: sense.zh,
      ...(here && sense.anchors?.some(anchor => here.includes(snippet(anchor.sentence, forms))) ? { inContext: true } : {}),
    }))
    return { lemma, transparent: table.words[lemma].transparent !== false,
      senses: [...senses.filter(sense => sense.inContext), ...senses.filter(sense => !sense.inContext)] }
  }

  /**
   * lookup(surface, { context }) → 拆词卡；context 是点词所在段落的文字，用来给侧表义项排序。
   * 拆词表/数词规则/现场拆的结果和侧表原文义合在一起：侧表义项排在前面，同样的释义不重复。
   */
  async function lookup(surface, { context = '' } = {}) {
    const typed = String(surface ?? '').normalize('NFC').trim().toLowerCase().replace(/[‐‑–]/gu, '-').replace(/[‘’]/gu, "'")
    // 缩写（U.S.A.、LED，认大小写）和数字写的序数词、年代（20th、1980s）：只给释义。
    const plain = plainSenses(surface)
    if (plain) {
      return { schemaVersion: WORD_BREAKDOWN_SCHEMA, version: (await load()).version, word: String(surface).normalize('NFC').trim(), kind: 'gloss',
        base: null, phrase: null, parts: null, senses: plain, attribution: '' }
    }
    const shortened = contractionLookup(typed)
    if (shortened) return { ...shortened, version: (await load()).version }
    // mother-in-law's、passers-by'：按去掉所有格的词拆。
    const word = nounPossessiveBase(typed) ?? typed
    if (!WORD.test(word) || word.length > 48) return null
    const [base, stray] = await Promise.all([breakdownOf(word), straySenses(word, context)])
    if (!stray) return base
    if (!base) {
      const { version } = await load()
      return { schemaVersion: WORD_BREAKDOWN_SCHEMA, version, word: stray.lemma, kind: 'gloss', base: null, phrase: null,
        parts: null, senses: stray.senses, attribution: '' }
    }
    const seen = new Set(stray.senses.map(sense => sense.zh))
    const senses = [...stray.senses, ...base.senses.filter(sense => !seen.has(sense.zh))]
    // 侧表判了意思不透明（generative 不是「generate + -ive」能看出来的）：拆解一律不显示，只给释义。
    if (!stray.transparent) return { ...base, base: null, phrase: null, parts: null, guessed: undefined, senses }
    return { ...base, senses }
  }

  async function breakdownOf(word) {
    const table = await load()
    const found = candidates(word).find(form => Object.hasOwn(table.words, form))
      ?? verbCandidates(word).find(form => Object.hasOwn(table.words, form) && hasVerbSense(table.words[form]))
    if (!found) return numberLookup(word, table.version) ?? guessLookup(word, table.version, await loadGuess())
    const row = table.words[found]
    const link = entry => entry ? { entryId: entry.entryId, headword: entry.headword } : null
    // 课标只收了派生词的词根（contribute ← contribution）：只给释义和「相关词」链接。
    if (row.kind === 'rootOf') {
      return { schemaVersion: WORD_BREAKDOWN_SCHEMA, version: table.version, word: found, kind: 'rootOf', base: null, phrase: null,
        parts: null, related: link(entryById(row.related)), senses: row.senses,
        attribution: '释义：Open Dictionary / Wiktionary 衍生数据（CC BY-SA 4.0）' }
    }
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

  // 缩写（don't → do + not）逐词给链接，一种以上的读法放 alsoParts；everyone's 这类代词所有格给去尾后的词。
  function contractionLookup(word) {
    const link = text => {
      const entry = findPart(text.toLowerCase())
      return { text, kind: 'part', ...(entry ? { entryId: entry.entryId } : {}) }
    }
    const card = (kind, parts, alsoParts = []) => ({ schemaVersion: WORD_BREAKDOWN_SCHEMA, word, kind, base: null, phrase: null, parts,
      ...(alsoParts.length ? { alsoParts } : {}), senses: [], attribution: '' })
    const [first, ...others] = contractionReadings(word) ?? []
    if (first) return card('contraction', first.map(link), others.map(words => words.map(link)))
    const pronoun = /^([a-z]+)'s$/u.exec(word)?.[1]
    if (!pronoun || !findPart(pronoun)) return null
    return card('possessive', [link(pronoun), { text: "'s", kind: 'ending' }])
  }

  // 数词组合（one-tenth、twenty-first）按规则现算：部件能链到词条的链上（thirds → third，halves → half）。
  function numberLookup(word, version) {
    const number = numberCompound(word) ?? measureCompound(word)
    if (!number) return null
    const entryOf = piece => piece === 'a' || /\d/u.test(piece) ? null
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
  function guessLookup(word, version, guess) {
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

  return { lookup, load, loadStray }
}
