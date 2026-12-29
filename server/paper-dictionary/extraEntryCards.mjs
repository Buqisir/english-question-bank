// 查词查不到 w: 词条时退到超纲词条（BUB-595）：otter-data/extra-entries.json 里的 ECDICT 释义，换成词条卡认的形状。
// 屈折形还原和游离词分类用同一份（strayWord.mjs 的 plainFormsOf、名词所有格），这里不另写规则。
import { nounPossessiveBase } from '../../shared/paper-dictionary/nounPossessive.mjs'
import { houseIpa } from '../../shared/paper-dictionary/ipaNotation.mjs'
import { withoutAccents } from '../../shared/paper-dictionary/spelledForms.mjs'
import { plainFormsOf } from '../../shared/paper-dictionary/strayWord.mjs'

export const isExtraEntryId = id => typeof id === 'string' && id.startsWith('x:')

// ECDICT 的词性 → 词典现有写法。动词不分及物不及物，和 w: 词条一样写 v.。
const POS = { 'a.': 'adj.', 'ad.': 'adv.', 'vt.': 'v.', 'vi.': 'v.', 'int.': 'interj.', 'pref.': '前缀', 'pl.': 'n.' }
// 释义开头的学科标记（[计]、[医]、[汽车]）学生用不上；[古]、[俚] 这类说明用法的留着。
const FIELD_TAG = /^(?:\[(?:[计医化机植动修法经建电农微乐鱼疾摄地商]|汽车|眼科)\]\s*)+/u

/** ECDICT 的一条释义 → { pos, glossZh }。 */
export function extraGloss({ pos = '', zh = '' }) {
  let text = zh.replace(FIELD_TAG, '').trim()
  let kind = pos
  // 少数词性写在释义开头：「vi. (使)自动化」；已经标了词性的也有（v. + 「vi. 降低」），去掉重复的。
  const inline = /^(vt|vi|v|n|a|ad|adv|adj)\.\s*(?=\S)/u.exec(text)
  if (inline) {
    kind ||= `${inline[1]}.`
    text = text.slice(inline[0].length)
  }
  return { pos: POS[kind] ?? kind, glossZh: text.replace(/\s*,\s*/gu, '；').trim() }
}

const IPA = [[/\\+:/gu, 'ɜː'], [/ou/gu, 'əʊ'], [/[әə]:/gu, 'ɜː'], [/ә/gu, 'ə'], [/[єε]/gu, 'e'], [/[g^]/gu, 'ɡ'], [/ɒ:/gu, 'ɔː'], [/ɒi/gu, 'ɔɪ'],
  [/i(?!:|$)/gu, 'ɪ'], [/u(?!:|$)/gu, 'ʊ'], [/([aeəɔ])i$/gu, '$1ɪ'], [/([aə])u$/gu, '$1ʊ'], [/:/gu, 'ː'], [/'/gu, 'ˈ'], [/[.,]/gu, 'ˌ']]

/** ECDICT 的音标（ә'nælәsis）→ 词典现有写法（/əˈnæləsɪs/）；有几种读法的取第一种，写坏了认不出的返回 null。 */
export function extraIpa(phonetic, word = '') {
  const first = String(phonetic ?? '').trim().split(/;|[.,]\s|,(?=[-'])/u)[0].trim()
  if (!first) return null
  const text = IPA.reduce((out, [from, to]) => out.replace(from, to), first)
  return /^[a-zæɑɒɔəɜɛɪʊʌθðʃʒŋɡɚɝːˈˌ()]+$/u.test(text) ? houseIpa(`/${text}/`, 'uk', word) : null
}

function cardOf(entryId, data, version) {
  const seen = new Set()
  const pronunciationId = `${entryId}#p-main`
  const none = { gaokao: 0, mock: 0 }
  const senses = (data.glosses ?? []).map(extraGloss).filter(({ pos, glossZh }) => {
    const key = `${pos}\n${glossZh}`
    return glossZh && !seen.has(key) && seen.add(key)
  }).map(({ pos, glossZh }, at) => ({ senseId: `${entryId}#s${at + 1}`, pos, glossZh, pronunciationId, origin: 'dictionary',
    counts: { ...none }, folded: true, examples: [] }))
  if (!senses.length) return null
  const ipa = { uk: extraIpa(data.phonetic, data.headword), us: null }
  const audio = { uk: null, us: null }
  return { entryId, version, headword: data.headword, kind: 'word', ...(data.name ? { properName: true } : {}), lists: [], variants: [], forms: [], ipa, audio,
    pronunciations: [{ pronunciationId, ipa, audio }], counts: none, senses }
}

/**
 * doc = extra-entries.json，lemmas = ecdict-lemmas.json 的 lemmas，breakdowns = word-breakdowns.json 的 words。
 * 拆词表专门收了的词形（barbed「带倒刺的」、deranged）不还原到超纲词条，留给拆词卡的人工释义。
 * findId(surface)：这个写法对应的 x: 词条 id（本身 → 原形；名词所有格先去尾），没有返回 null。
 */
export function createExtraEntryCards({ doc, lemmas, breakdowns = {} }) {
  const entries = doc?.entries ?? {}
  const has = word => Object.hasOwn(entries, `x:${word}`)
  function formsOf(word) {
    if (has(word)) return `x:${word}`
    if (Object.hasOwn(breakdowns, word)) return null
    const form = plainFormsOf(word, lemmas).find(has)
    return form === undefined ? null : `x:${form}`
  }
  function findId(surface) {
    const word = String(surface ?? '').normalize('NFC').trim().toLowerCase().replace(/[‘’]/gu, "'").replace(/[‐‑]/gu, '-')
    // 编号只收 a–z：résumé、Galápagos 去掉重音再找；去掉就成了另一个词的不找（lamé 不是 lame）。
    const plain = /[^\u0000-\u007f]/u.test(word) ? withoutAccents(word) : word
    if (plain === null || !/^[a-z][a-z'-]*$/u.test(plain)) return null
    const base = nounPossessiveBase(plain)
    return formsOf(plain) ?? (base ? formsOf(base) : null)
  }
  return { size: Object.keys(entries).length, findId,
    entryById: id => Object.hasOwn(entries, id) ? cardOf(id, entries[id], doc.version) : null }
}
