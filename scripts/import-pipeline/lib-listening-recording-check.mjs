// Listening transcript against the recording (BUB-687, Owner 2026-12-24: the recording decides what
// a listening transcript says, also when we write it ourselves).
//
// Two local engines (Parakeet v2, Whisper turbo) hear every reading of a material. Each word of the
// effective transcript needs one of them behind it; words both engines hear must be written. What
// does not hold is a difference, and stays open until someone writes a reason for that spot.
//   unheard   no engine heard this wording
//   extra     both engines hear words the transcript does not have
//   disputed  a negation, number, time, amount or question word that at most half of the readings hear;
//             also one the transcript leaves out and half of them hear
//   gap       both engines hear words between two readings that belong to neither
//   speaker   the recording has man and woman the other way round for the whole material
//   untimed   nobody found where the sentence is said, so a tap would play silence (BUB-700)
//   mismatch  the recording is about something else (wrong cut); no reason settles this
// Reminders, never open: a name written another way (it stops when the questions print it the way
// it was heard: then the transcript is wrong, or both spellings matter), a short turn whose pitch fits the other label, and
// `weak`: only a weak the / a / their or a plural that sounds like a possessive differs, and not both
// readings of the recording have it alike (PF55B 2026-12-24; engines guess these from the grammar);
// `gapUnclear`: one engine alone hears words between two readings, or the place could not be compared.
//
// The record keeps what the engines heard, so an edited transcript is compared again without
// listening again. listening-recording-check.mjs runs the engines and writes the record.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { LISTENING_RECORDING_CHECK_FILE, RECORDING_CHECK_SCHEMA } from '../../server/paper-import/listeningRecordingCheckFile.mjs'
import { RECORDING_TRANSCRIPT_ID } from '../../server/paper-import/nck1DocxMaterializationProducer.mjs'
import { listeningEditSpeakerLabels } from '../../server/paper-import/spellingReview.mjs'
import { align, units } from './listening-transcript-check-alignment.mjs'
import { alignReviewedListeningSentences } from './listening-sentence-align.mjs'
import { projectListeningSpokenText } from './lib-listening-segment-rule.mjs'
import { SPEAKER_BACKFILL } from './backfill-listening-speakers.mjs'

const MISMATCH_BELOW = 0.55
const NEGATIONS = new Set(['not', 'no', 'never', 'none', 'nothing', 'nobody', 'nowhere', 'neither', 'nor', 'without', 'hardly', 'seldom', 'rarely', "aren't", "ain't"])
const AMOUNTS = /^(?:cents?|dollars?|pounds?|euros?|yuan|yen|percent|hundreds?|thousands?|millions?|billions?|half|quarter|double|twice|once|dozen|noon|midnight|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|january|february|march|april|june|july|august|september|october|november|december)$/u
const MONTH = /^(?:january|february|march|april|may|june|july|august|september|october|november|december)$/u
const ORDINALS = { one: 'first', two: 'second', three: 'third', four: 'fourth', five: 'fifth', six: 'sixth', seven: 'seventh', eight: 'eighth',
  nine: 'ninth', ten: 'tenth', eleven: 'eleventh', twelve: 'twelfth', thirteen: 'thirteenth', fourteen: 'fourteenth', fifteen: 'fifteenth',
  sixteen: 'sixteenth', seventeen: 'seventeenth', eighteen: 'eighteenth', nineteen: 'nineteenth', twenty: 'twentieth', thirty: 'thirtieth', forty: 'fortieth', fifty: 'fiftieth', sixty: 'sixtieth', seventy: 'seventieth', eighty: 'eightieth', ninety: 'ninetieth', hundred: 'hundredth' }
const FILLERS = new Set(['uh', 'um', 'er', 'err', 'erm', 'ah', 'hm', 'hmm', 'mm', 'mmm', 'mhm'])
const STOPWORDS = new Set(('a an the and or but if so as at by for from in into of off on onto out over to up with about after before than then there here this that these those '
  + 'what which who whom whose when where why how is are was were be been being am do does did done doing have has had having will would can could shall should may might must '
  + 'i you he she it we they me him her us them my your his its our their mine yours hers ours theirs man woman speaker speakers conversation probably mostly mainly according').split(' '))
const OR_STEM = /^((?:mis|dis)?(?:col|fav|neighb|hon|flav|behavi|harb|lab|hum|rum|sav|vap|endeav))our/u
const DOUBLED = /^(travel|cancel|label|model|counsel|jewel|marvel|signal|fuel|level|total|quarrel|channel|wool)l(?=(?:ed|ing|ers?|ery|ors?|en)$)/u
const SPELLINGS = { grey: 'gray', programme: 'program', programmes: 'programs', cheque: 'check', cheques: 'checks', tyre: 'tire', tyres: 'tires',
  litre: 'liter', litres: 'liters', metre: 'meter', metres: 'meters', kilometre: 'kilometer', kilometres: 'kilometers', fibre: 'fiber',
  defence: 'defense', offence: 'offense', licence: 'license', practise: 'practice', practised: 'practiced', practising: 'practicing',
  catalogue: 'catalog', dialogue: 'dialog', learnt: 'learned', burnt: 'burned', spelt: 'spelled', dreamt: 'dreamed', mum: 'mom', mums: 'moms',
  "mum's": "mom's", mummy: 'mommy', pyjamas: 'pajamas', aeroplane: 'airplane', till: 'until', til: 'until', cosy: 'cozy', sceptical: 'skeptical',
  storey: 'story', storeys: 'stories', plough: 'plow', enrol: 'enroll', skilful: 'skillful', jewellery: 'jewelry', maths: 'math', ageing: 'aging',
  "ma'am": 'maam', mam: 'maam', cuz: 'because', "'cause": 'because', alright: 'allright' }
const canonical = token => SPELLINGS[token] ?? token.replace(OR_STEM, '$1or').replace(DOUBLED, '$1')
  .replace(/^(.{4,})is(e|ed|es|ing|ers?|ations?)$/u, '$1iz$2').replace(/^(.{3,})ys(e|ed|es|ing)$/u, '$1yz$2')
// Only where 's can hardly be a possessive.
const IS = /^(it|that|what|he|she|there|here|where|how|who)'s$/u
const CURRENCY = /^(?:dollars?|pounds?|euros?)$/u
const SYMBOLS = { '%': 'percent', '％': 'percent', '€': 'euros', '&': 'and' }

const SMALL = new Map('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ').map((word, i) => [word, i]).concat([['oh', 0]]))
const TENS = new Map('twenty thirty forty fifty sixty seventy eighty ninety'.split(' ').map((word, i) => [word, (i + 2) * 10]))
const SCALES = { thousand: 1e3, million: 1e6, billion: 1e9 }

/** The digits of a number however it is read out ("nineteen eighty-five", "a quarter past seven"); null when other words are in it. */
function digits(tokens) {
  const clock = /^(?:a )?(quarter|half) (past|to) (.+)$/u.exec(tokens.join(' '))
  if (clock) {
    const hour = Number(digits(clock[3].split(' ')) ?? NaN)
    if (!(hour >= 1 && hour <= 12)) return null
    return clock[2] === 'past' ? `${hour}${clock[1] === 'half' ? 30 : 15}` : clock[1] === 'half' ? null : `${hour === 1 ? 12 : hour - 1}45`
  }
  let out = '', total = 0, part = null, last = null
  const flush = () => { if (part !== null) out += total + part; total = 0; part = null; last = null }
  for (const [i, token] of tokens.entries()) {
    const small = token === 'a' && /^(?:hundred|thousand|million|billion)$/u.test(tokens[i + 1]) ? 1 : SMALL.get(token)
    if (token === 'and' && (last === 'hundred' || last === 'scale')) continue
    if (small !== undefined) {
      if (small === 0 || !(last === null || last === 'hundred' || last === 'scale' || last === 'tens' && small < 10)) flush()
      part = (part ?? 0) + small
      last = 'small'
      if (small === 0) flush()
    } else if (TENS.has(token)) {
      if (last === 'small' || last === 'tens') flush()
      part = (part ?? 0) + TENS.get(token)
      last = 'tens'
    } else if (token === 'hundred' && (last === 'small' || last === 'tens')) { part *= 100; last = 'hundred' }
    else if (SCALES[token] && part) { total += part * SCALES[token]; part = 0; last = 'scale' }
    else return null
  }
  flush()
  return out || null
}

export const sha256 = value => `sha256:${createHash('sha256').update(value).digest('hex')}`

// Comparable words of a text; positions still address the given string.
function words(text) {
  // 7.40 is the time 7:40; as money it stays an amount.
  const list = units(text.replace(/(?<![\d.$£€])(\d{1,2})\.([0-5]\d)(?![\d%％]|\.\d)/gu, '$1:$2')).filter(word => !FILLERS.has(word.token)).flatMap(word => {
    const subject = IS.exec(word.token)?.[1]
    return subject ? [{ ...word, token: subject }, { ...word, token: 'is' }] : [{ ...word, token: canonical(word.token) }]
  })
  for (let i = list.length - 1; i > 0; i--) {
    if (!['cardinal', 'time'].includes(list[i - 1].expressionType)) continue
    if (/^o['’]?clock$/u.test(list[i].token)) list.splice(i, 1)
    else if (/^[ap]$/u.test(list[i].token) && list[i + 1]?.token === 'm') list.splice(i, 2, { ...list[i], token: `${list[i].token}m`, end: list[i + 1].end })
    else if (list[i].token === 'p') list[i].token = 'pence'
  }
  for (const match of text.matchAll(/[%％€&]/gu)) {
    let at = list.findIndex(word => word.start >= match.index)
    // € stands before the number and is read after it.
    if (match[0] === '€' && list[at]?.start === match.index + 1) at = list.findLastIndex(word => word.start === match.index + 1) + 1
    const token = SYMBOLS[match[0]]
    list.splice(at < 0 ? list.length : at, 0, { token, start: match.index, end: match.index + 1, expressionType: 'cardinal', expressionText: match[0] })
  }
  // $3.50, "three dollars and fifty cents" and "three dollars fifty" are one amount.
  for (let i = 0; i < list.length; i++) {
    if (!CURRENCY.test(list[i].token)) continue
    const from = i + 1 + Number(list[i + 1]?.token === 'and')
    let to = from
    while (list[to]?.expressionType === 'cardinal' && !/^(?:cents?|pence)$/u.test(list[to].token)) to++
    if (to === from || !/^(?:cents?|pence)$/u.test(list[to]?.token)) continue
    list.splice(to, 1)
    if (from > i + 1) list.splice(i + 1, 1)
  }
  // "50th" comes as fifty + th.
  for (let i = list.length - 1; i > 0; i--) {
    if (list[i].token === 'th' && list[i].expressionType === 'ordinal' && ORDINALS[list[i - 1].token]) list.splice(i - 1, 2, { ...list[i], token: ORDINALS[list[i - 1].token] })
  }
  // "July 2" is read "July second".
  for (let i = 1; i < list.length; i++) {
    if (!MONTH.test(list[i - 1].token) || list[i].expressionType !== 'cardinal') continue
    const day = ORDINALS[list[i + 1]?.token] && /^(?:twenty|thirty)$/u.test(list[i].token) ? i + 1 : i
    if (ORDINALS[list[day].token]) list[day] = { ...list[day], token: ORDINALS[list[day].token] }
  }
  return list
}

/** What the recording should say: printed notes and speaker labels are blanked, positions kept. */
export function spokenText(group) {
  let text
  try { text = projectListeningSpokenText(group).text } catch { text = String(group.text ?? '') }
  return text.replace(listeningEditSpeakerLabels, label => label.replace(/[^\n]/gu, ' '))
}

const startsSentence = (word, text) => /(?:^|(?<!\b(?:Mr|Mrs|Ms|Dr))[.?!:…\n]["'“”‘’)\s]*)$/u.test(text.slice(0, word.start).replace(/[ \t]+$/u, ''))
// A capital at the start of a sentence makes no name, unless the word has it elsewhere too.
function withNames(list, text) {
  const names = new Set(list.filter(word => word.name && !startsSentence(word, text)).map(({ token }) => token))
  return list.map(word => ({ ...word, name: word.name && names.has(word.token) }))
}

function heardWords(runs) {
  let text = ''
  const spans = runs.map(([word, start, end]) => {
    // Whisper cuts "7.40" and "30,000" in two.
    if (/^\s*[.,:]\d/u.test(word) && /\d $/u.test(text)) text = text.slice(0, -1)
    const first = text.length
    text += `${String(word).trim()} `
    return { first, last: text.length - 1, start, end }
  })
  let from = 0
  return { text, words: words(text).map(word => {
    while (from < spans.length && spans[from].last <= word.start) from++
    return { ...word, startSeconds: spans[from]?.start ?? null, endSeconds: spans[from]?.end ?? null }
  }) }
}

const joined = list => list.map(word => word.token).join('').replace(/['-]/gu, '')
const isCritical = (word, questionWords) => NEGATIONS.has(word.token) || AMOUNTS.test(word.token)
  || ['cardinal', 'ordinal', 'time', 'year'].includes(word.expressionType) || questionWords.has(word.token)

const VOCABULARY = path.join(import.meta.dirname, '../../data/vocabulary/official-2022-grade-three-vocabulary-oracle-v1.json')
let vocabulary
const inVocabulary = token => (vocabulary ??= new Set(JSON.parse(readFileSync(VOCABULARY, 'utf8')).entries.flatMap(({ matchKey }) => matchKey.split(' ')))).has(token)
// "Cooking", "Riding", "Running" and "Flowers" are forms of common words.
const commonWord = token => STOPWORDS.has(token) || inVocabulary(token)
  || [/ies$/u, /e?s$/u, /s$/u, /i?ed$/u, /ing$/u].some(ending => ending.test(token) && token.replace(ending, '').length > 1
    && ['', 'e', 'y'].some(last => inVocabulary(token.replace(ending, '') + last) || inVocabulary(token.replace(ending, '').replace(/([a-z])\1$/u, '$1') + last)))
const TITLES = new Set(['mister', 'missus', 'miss', 'ms', 'doctor', 'professor', 'prof'])
const bare = token => token.replace(/'s?$/u, '')
const capital = (word, text) => /^\p{Lu}(?:\p{Ll}|\p{Lu}{3})/u.test(text.slice(word.start, word.end)) && !TITLES.has(word.token)
  && (/^(?:april|may|june|august)$/u.test(word.token) || !AMOUNTS.test(word.token) && !MONTH.test(word.token))
/**
 * Whether a word of a text is a name: 'sure', 'maybe', 'start' or null. A common word that starts a sentence or an option
 * may be one when it looks like one ("Mark.", "Mark's book.", "Rose White.", "Mark and Bill."); 'start' ("Car cleaning.",
 * "Mark is a ____.") is not taken for a printed name, but a heard name with the same letters is shown next to it.
 */
function nameIn(word, text) {
  if (!capital(word, text)) return null
  if (!startsSentence(word, text) || !commonWord(bare(word.token))) return 'sure'
  return /'s?$/u.test(word.token) || /^(?:['’]s?)?(?:\P{L}*$|\s+(?:and\s+)?\p{Lu}\p{Ll})/u.test(text.slice(word.end)) ? 'maybe' : 'start'
}
const NAME_LEVELS = ['start', 'maybe', 'sure']

/** The content words of a material's stems and options, with `names`: how they print each name, by its token or tokens. */
export function questionWords(questions) {
  const texts = questions.flatMap(question => [question.stem ?? question.prompt ?? '', ...(question.options ?? []).map(option => typeof option === 'string' ? option : option.text ?? '')])
  const names = new Map()
  for (const text of texts) {
    const list = words(text).map(word => ({ ...word, printed: nameIn(word, text) }))
    // "Tsu Boi" is also one name.
    for (const [i, first] of list.entries()) for (let to = i; to < i + 3 && list[to]?.printed; to++) {
      const key = list.slice(i, to + 1).map(word => bare(word.token)).join('')
      const level = NAME_LEVELS.indexOf(list[to].printed)
      if (!names.has(key) || level > names.get(key).level) names.set(key, { text: text.slice(first.start, list[to].end).replace(/['’]s?$/u, ''), level })
    }
  }
  return Object.assign(new Set(words(texts.join(' ')).map(word => word.token).filter(token => /^\p{L}{3,}/u.test(token) && !STOPWORDS.has(token))), { names })
}

const soundsAlike = (a, b) => sound(a) === sound(b) || nearName(a, b)
/**
 * The names that differ at one place, each with what every reading has for it:
 * [{ token, text, name, heard: Map(heard token → { text, times, alike }) }]. `written` and `instead` hold only what differs.
 */
function namePairs(written, instead, text, heard) {
  const label = (list, inText) => inText.slice(list[0].start, list.at(-1).end).replace(/\s+/gu, ' ').replace(/['’]s?$/u, '')
  const key = list => list.map(({ token }) => bare(token)).join('')
  const pairs = new Map()
  const add = (own, said, inText, alike) => {
    const id = own.length ? own[0].start : 'none'
    if (!pairs.has(id)) pairs.set(id, { token: key(own), text: own.length ? label(own, text) : '', name: own.some(word => nameIn(word, text) === 'sure'), heard: new Map() })
    const pair = pairs.get(id)
    if (!said) return
    pair.name ||= said.some(word => nameIn(word, inText) === 'sure')
    const seen = pair.heard.get(key(said)) ?? { text: label(said, inText), times: 0, alike }
    pair.heard.set(key(said), { ...seen, times: seen.times + 1 })
  }
  for (const [i, all] of instead.entries()) {
    if (!all) continue
    const inText = heard[i].heard.text
    const own = written[i].filter(word => capital(word, text)), said = all.filter(word => !STOPWORDS.has(word.token) || capital(word, inText))
    // One name in two words, or two in one.
    if (own.length && said.length && own.length !== said.length && soundsAlike(key(own), key(said))) { add(own, said, inText, true); continue }
    const rest = [...said]
    const left = own.filter(word => {
      const at = rest.findIndex(({ token }) => soundsAlike(bare(word.token), bare(token)))
      if (at < 0) return true
      add([word], rest.splice(at, 1), inText, true)
      return false
    })
    // What sounds different is shown side by side only when it is clear which is which.
    const names = rest.filter(word => capital(word, inText))
    if (left.length) left.forEach((word, n) => add([word], left.length === names.length ? [names[n]] : null, inText, false))
    else if (names.length && !own.length) add(written[i].length === 1 ? written[i] : [], names, inText, false)
  }
  return [...pairs.values()]
}
/**
 * For whoever settles the place: `printed`, what the questions print of each name that differs, and `hold` when that is how a
 * name is spelled that sounds the same: 'name', 'maybe' (perhaps no name) or 'both' (both spellings printed). {} when no name differs.
 */
function printedNote(pairs, names, readings) {
  const holds = new Set()
  const notes = pairs.filter(({ name }) => name).map(({ token, text, heard }) => {
    const found = names?.get(token), own = found?.level ? found : null
    const said = [...heard].flatMap(([key, item]) => key !== token && names?.has(key) ? [{ ...item, key, printed: names.get(key) }] : [])
    const unsure = [own, ...said.map(({ printed }) => printed)].some(printed => printed && printed.level < 2)
    const doubt = unsure ? '（是不是人名请看题）' : ''
    // Salinger / Zollinger differ in the first letter only for the eye.
    if (said.some(({ key, alike }) => alike || soundsAlike(sound(token), sound(key)))) holds.add(unsure ? 'maybe' : own ? 'both' : 'name')
    const times = said.reduce((sum, item) => sum + item.times, 0)
    const shown = said.map(({ printed }) => printed.text).join('、')
    return [text, own && said.length ? `题目两种写法都印了：${own.text}、${shown}${doubt}` : own ? `题目印的是 ${own.text}，和原文一样${doubt}`
      : said.length ? `题目印的是 ${shown}，和${times >= readings ? '录音' : ` ${readings} 次识别里的 ${times} 次`}一样${doubt}` : found ? `题目没印（开头有 ${found.text}，是不是人名请看题）` : '题目没印']
  })
  if (!notes.length) return {}
  return { printed: notes.map(([text, note]) => notes.length > 1 && text ? `${text}：${note}` : note).join('；'), hold: ['maybe', 'both', 'name'].find(hold => holds.has(hold)) }
}

// The value of a number or an amount, with how it was written. $3.50 and $350 are different amounts.
function amountOf(list) {
  const at = list.findIndex(({ token }) => CURRENCY.test(token))
  const read = part => part.length ? digits(part.map(({ token }) => token)) : ''
  const types = { scaled: list.some(({ token }) => token === 'hundred' || SCALES[token]), clock: list.some(({ expressionType }) => expressionType === 'time') }
  if (at < 0) return { major: read(list), minor: '', currency: '', ...types }
  return { major: read(list.slice(0, at)), minor: read(list.slice(at + 1)), currency: list[at].token.replace(/s$/u, ''), sign: /[$£€]/u.test(list[at].expressionText), ...types }
}
// Engines write "$20" for a spoken "twenty" and "$3.50" for "three fifty", so a currency sign alone is no word heard.
function sameNumber(first, second) {
  const [a, b] = [amountOf(first), amountOf(second)]
  if (!a.major || !b.major || a.minor === null || b.minor === null) return false
  if ((a.clock && b.scaled) || (b.clock && a.scaled)) return false
  if (a.currency && b.currency) return a.currency === b.currency && a.major === b.major && Number(a.minor) === Number(b.minor)
  if (!a.currency && !b.currency) return a.major === b.major
  const [money, plain] = a.currency ? [a, b] : [b, a]
  return money.sign && !(money.minor && plain.scaled) && money.major + (money.minor && money.minor.padStart(2, '0')) === plain.major
}

// "AF 35" and "a f three five".
function sameCode(first, second) {
  const parts = list => {
    const at = list.findIndex(({ token }) => SMALL.has(token) || TENS.has(token))
    return at < 1 ? null : [joined(list.slice(0, at)), digits(list.slice(at).map(({ token }) => token))]
  }
  const [a, b] = [parts(first), parts(second)]
  return Boolean(a?.[1] && b) && a[0].length < 4 && a[0] === b[0] && a[1] === b[1]
}

// How a heard name is spelled is not the recording's to say: Sara / Sarah, Sadik / Sadiq sound the same.
const sound = name => name.replace(/'s$/u, '').replace(/ee|ea/gu, 'i').replace(/(?<=[aeou])[iy](?=.)/gu, '').replace(/ph/gu, 'f').replace(/[cq]/gu, 'k').replace(/z/gu, 's').replace(/ie?$|y$|ey$/u, 'i')
  .replace(/h/gu, '').replace(/([a-z])\1+/gu, '$1').replace(/(?<=.{2})e$/u, '')
const skeleton = name => sound(name).replace(/[aeiouyw]/gu, '').replace(/([a-z])\1+/gu, '$1')
// Louis / Lewis, Hodgkinson / Hokinson are near, and so are Jane and June.
function nearName(a, b) {
  return a[0] === b[0] && (skeleton(a) === skeleton(b) || distance(a, b) <= Math.floor(a.length / 3))
}
/**
 * Whether every reading has the same name to the ear in place of these words; then what each has beside the name,
 * which still has to be judged as any other words. `places`: the tokens each reading has beyond the transcript,
 * null for a reading that has the name as written.
 */
function besideName(written, places, questions) {
  if (!written.length || written.some(word => !word.name || AMOUNTS.test(word.token) || MONTH.test(word.token))) return null
  const names = written.map(word => word.token.replace(/'s$/u, ''))
  const said = places.map(list => list?.map(token => token.replace(/'s$/u, '')) ?? null)
  // A name a question asks about: when all hear another one (Tony, Toni), it may be another one.
  const nameIn = list => list.filter(token => names.some(name => sound(name) === sound(token) || nearName(name, token)))
  const unsure = new Set(said.filter(Boolean).map(list => sound((nameIn(list).length ? nameIn(list) : list).join('')))).size > 1
  const same = (a, b) => a !== b && (sound(a) === sound(b) || (unsure || !questions.has(a)) && nearName(a, b))
  // "Tsu Boi" is one name heard as two words, "Elisabeth no" is not.
  const oneName = list => !list.some(token => STOPWORDS.has(token) || NEGATIONS.has(token) || AMOUNTS.test(token) || SMALL.has(token) || TENS.has(token))
  const left = said.map(list => {
    if (!list) return []
    const rest = [...list]
    if (names.every(name => { const at = rest.findIndex(token => same(name, token)); if (at >= 0) rest.splice(at, 1); return at >= 0 })) return rest
    return names.length === 1 && oneName(list) && same(names[0], list.join('')) ? [] : null
  })
  return left.includes(null) ? null : left
}
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + Number(a[i - 1] !== b[j - 1]))
    row = next
  }
  return row[b.length]
}

const sameWord = (a, b) => a.token === b.token

const WEAK_WORDS = new Set(['a', 'an', 'the', 'their'])
const byEar = list => list.map(word => word.token).filter(token => !WEAK_WORDS.has(token)).map(token => token.replace(/'/gu, '').replace(/ies$/u, 'ys')).join(' ')

function readingAgainst(source, reading) {
  const heard = heardWords(reading.words)
  const aligned = align(source, heard.words, sameWord)
  // "cell phone" and "cellphone", "to night" and "tonight": the same letters are the same words, the same digits the same number.
  const changes = aligned.changes.filter(({ start, end, heardStart, heardEnd }) => {
    const written = source.slice(start, end), said = heard.words.slice(heardStart, heardEnd)
    return joined(written) !== joined(said) && !sameNumber(written, said) && !sameCode(written, said)
  })
  // Judged after what is only written differently is out, or a short "a quarter to six" / "5:45" looks like another recording.
  // $12.50 is one written word, whatever it is read as.
  const written = list => new Set(list.map(word => word.start)).size
  const wrong = changes.reduce((sum, { start, end, heardStart, heardEnd }) => sum + Math.max(written(source.slice(start, end)), written(heard.words.slice(heardStart, heardEnd))), 0)
  return { ...reading, heard, similarity: 1 - wrong / Math.max(written(source), written(heard.words), 1), changes }
}

const excerpt = (text, list, from, to) => from >= to ? '' : text.slice(list[from].start, list[to - 1].end).replace(/\s+/gu, ' ')

// Tokens at least `needed` readings share at this place, each as often as they share it.
function sharedTokens(lists, needed) {
  const shared = []
  for (const token of new Set(lists.flat())) {
    const counts = lists.map(list => list.filter(other => other === token).length).sort((a, b) => b - a)
    for (let i = 0; i < (counts[needed - 1] ?? 0); i++) shared.push(token)
  }
  return shared
}

/**
 * One material against its readings.
 * @param group { segmentId, text, … } from the effective transcript
 * @param readings [{ engine, pass, words: [[text, startSeconds, endSeconds], …] }]
 * @param questions Set from questionWords()
 */
export function compareWithRecording(group, readings, questions = new Set()) {
  const { segmentId } = group
  const text = spokenText(group)
  const source = withNames(words(text), text)
  // An engine sometimes returns nothing useful for one reading; it is no witness as long as it heard another.
  const compared = readings.map(reading => readingAgainst(source, reading))
  const heard = compared.filter(({ similarity }) => similarity >= MISMATCH_BELOW)
  const engines = [...new Set(readings.map(({ engine }) => engine))]
  if (!source.length || engines.length < 2 || engines.some(engine => !heard.some(reading => reading.engine === engine))
    // A whole reading no engine recognizes is not the engines' fault: something else is said there.
    || compared.some(({ pass }) => !heard.some(reading => reading.pass === pass))) {
    return [difference({ segmentId, kind: 'mismatch', written: text.trim().slice(0, 60), heard: {}, before: '', after: '' })]
  }
  const support = source.map((_, index) => heard.filter(({ changes }) => !changes.some(({ start, end }) => start <= index && index < end)).length)
  const majority = Math.floor(heard.length / 2) + 1
  const passes = [...new Set(heard.map(({ pass }) => pass))]
  const weak = source.map((word, index) => support[index] === 0 ? 'unheard'
    : support[index] < majority && isCritical(word, questions) ? 'disputed' : null)

  // Places where any reading departs from the transcript; touching ones are one place.
  const places = []
  for (const { start, end } of heard.flatMap(({ changes }) => changes).sort((a, b) => a.start - b.start || a.end - b.end)) {
    const last = places.at(-1)
    if (last && start <= last.end) last.end = Math.max(last.end, end)
    else places.push({ start, end })
  }
  const found = []
  for (const { start, end } of places) {
    const inside = heard.map(reading => reading.changes.filter(change => change.start >= start && change.end <= end))
    const heardLists = inside.map((changes, i) => changes.flatMap(({ heardStart, heardEnd }) => heard[i].heard.words.slice(heardStart, heardEnd)))
    const writtenLists = inside.map(changes => changes.flatMap(change => source.slice(change.start, change.end)))
    // What a reading has beyond the transcript here; a word it merely matched elsewhere in the place is not extra.
    const beyond = heardLists.map((list, i) => {
      const left = writtenLists[i].map(word => word.token)
      return list.map(word => word.token).filter(token => { const at = left.indexOf(token); if (at >= 0) left.splice(at, 1); return at < 0 })
    })
    // Speech before or after the text (between the two readings) is in one pass only, so one pass is enough:
    // both engines have the words there, and more of them than words of the text they would replace.
    const replaced = inside.map(changes => changes.reduce((sum, change) => sum + change.end - change.start, 0))
    const beyondEdge = (lists, names = 0) => start > 0 && end < source.length ? [] : passes.map(pass => heard.flatMap((reading, i) => reading.pass === pass ? [i] : []))
      .filter(at => at.length >= engines.length).map(at => ({ shared: sharedTokens(at.map(i => lists[i]), at.length), room: Math.min(...at.map(i => Math.max(0, replaced[i] - names))) }))
      .find(({ shared, room }) => shared.length > room)?.shared ?? []
    const edge = beyondEdge(beyond)
    const agreed = sharedTokens(beyond, majority).length > 0 || edge.length > 0
    // A negation or number the transcript leaves out counts from half of the readings on, as it does the other way round.
    const decisive = new Set(heardLists.flat().filter(word => isCritical(word, new Set())).map(({ token }) => token))
    const missing = lists => {
      const shared = sharedTokens(lists, majority)
      return [...shared, ...sharedTokens(lists.map(list => list.filter(token => decisive.has(token))), Math.ceil(heard.length / 2)).filter(token => !shared.includes(token))]
    }
    const common = missing(beyond)
    const extra = common.length ? common : edge
    const kinds = weak.slice(start, end)
    const kind = kinds.includes('unheard') ? 'unheard' : agreed ? 'extra' : kinds.includes('disputed') || extra.length ? 'disputed' : null
    // What each reading has instead of which written words.
    const without = (list, others) => { const left = others.map(({ token }) => token); return list.filter(({ token }) => { const at = left.indexOf(token); if (at >= 0) left.splice(at, 1); return at < 0 }) }
    const pairs = namePairs(writtenLists.map((list, i) => without(list, heardLists[i])), heardLists.map((list, i) => inside[i].length ? without(list, writtenLists[i]) : null), text, heard)
    // The questions print the name as it was heard: no matter of spelling any more, also when only half of the readings have it. Fewer are a reminder.
    const asPrinted = pairs.flatMap(({ token, name, heard: said }) => [...said].filter(([key, { alike }]) => alike && key !== token && questions.names?.has(key) && (name || questions.names.get(key).level === 2)).map(([, { times }]) => times))
    const misprinted = asPrinted.some(times => kind || times * 2 >= heard.length)
    if (!kind && !asPrinted.length) continue
    const bad = source.slice(start, end).filter((_, i) => kinds[i])
    // Nothing is weak when one engine spells the name as written.
    const names = bad.length ? bad : source.slice(start, end)
    const beside = besideName(names, beyond.map((list, i) => inside[i].length ? list : null), questions)
    const nameOnly = !misprinted && (!kind || beside !== null && !missing(beside).length && !beyondEdge(beside, names.length).length)
    // Also when one engine misheard the word beside it.
    const weakWords = common.length > 0 && !edge.length && [...common, ...bad.map(({ token }) => token)].every(token => WEAK_WORDS.has(token))
    const weakOnly = weakWords || inside.every((changes, i) => changes.every(change =>
      byEar(source.slice(change.start, change.end)) === byEar(heard[i].heard.words.slice(change.heardStart, change.heardEnd))))
    const alike = new Set(inside.map((changes, i) => JSON.stringify(weakWords ? beyond[i].filter(token => WEAK_WORDS.has(token)) : changes.map(change =>
      [change.start, change.end, heard[i].heard.words.slice(change.heardStart, change.heardEnd).map(word => word.token)])))).size === 1
    const doubtful = weakOnly && !(alike && passes.length > 1 && heard.length === passes.length * engines.length)
    const at = heardLists.flat().map(word => word.startSeconds).filter(Number.isFinite)
    const near = heard[0].heard.words[inside[0][0]?.heardStart]?.startSeconds
    found.push(difference({ segmentId, kind: nameOnly ? 'name' : doubtful && !misprinted ? 'weak' : kind ?? 'disputed', unproven: doubtful && !misprinted && alike && passes.length < 2,
      written: excerpt(text, source, start, end), extra, ...printedNote(pairs, questions.names, heard.length),
      heard: Object.fromEntries(heard.map((reading, i) => [`${reading.engine} 第${reading.pass}遍`,
        heardLists[i].length ? inside[i].map(({ heardStart, heardEnd }) => excerpt(reading.heard.text, reading.heard.words, heardStart, heardEnd)).join(' … ')
          : inside[i].length ? '（没听到）' : '（同原文）'])),
      before: excerpt(text, source, Math.max(0, start - 4), start), after: excerpt(text, source, end, Math.min(source.length, end + 4)),
      atSeconds: at.length ? Math.min(...at) : near ?? null }))
    // Shown only for its print: a key of its own, or it would take the one a reason for the same words elsewhere hangs on.
    if (!kind) found.at(-1).key += '-p'
  }
  return withRepeats(found)
}

// The spot, not what the engines made of it: hearing it again must not lose the reason.
function difference({ segmentId, kind, written, extra = [], heard, before, after, atSeconds = null, unproven = false, printed = null, hold = null }) {
  const plain = value => words(value).map(word => word.token).join(' ')
  const key = sha256([segmentId, kind === 'speaker' || kind === 'mismatch' ? kind : 'words', plain(before), plain(written), extra.join(' '), plain(after)].join('\n')).slice(7, 19)
  return { key, segmentId, kind, written, ...(extra.length ? { extra: extra.join(' ') } : {}), heard, before, after, ...(unproven ? { unproven } : {}), ...(printed ? { printed } : {}), ...(hold && needsReason({ kind }) ? { hold } : {}),
    ...(atSeconds === null ? {} : { atSeconds: Math.round(atSeconds * 100) / 100 }) }
}

function withRepeats(list) {
  const seen = new Map()
  return list.map(item => {
    const times = (seen.get(item.key) ?? 0) + 1
    seen.set(item.key, times)
    return times === 1 ? item : { ...item, key: `${item.key}-${times}` }
  })
}

const GAP_WORDS = 14
/**
 * What is said between two readings. Each clip holds the end of one reading and the start of the next
 * (`between`: 1 after the first); whatever stands between those is no part of the text.
 */
export function compareGaps(group, clips) {
  const text = spokenText(group)
  const all = words(text)
  // The next reading stands behind this one, or both would look like parts of one word.
  const next = all.slice(0, GAP_WORDS).map(word => ({ ...word, start: word.start + text.length + 1, end: word.end + text.length + 1 }))
  // A clip starts and ends somewhere in the text: only as much of it as makes the best fit, or the words
  // it does not reach would be paired with those in between.
  const fit = clip => {
    const heard = heardWords(clip.words).words
    const cost = (before, after) => align([...all.slice(-before), ...next.slice(0, after)], heard, sameWord).changes
      .reduce((sum, change) => sum + Math.max(change.end - change.start, change.heardEnd - change.heardStart), 0)
    const best = (size, costOf) => Array.from({ length: size }, (_, i) => size - i).map(length => [costOf(length), length]).reduce((a, b) => b[0] < a[0] ? b : a)[1]
    const before = best(Math.min(GAP_WORDS, all.length), length => cost(length, next.length))
    return { tail: all.slice(-before), head: next.slice(0, best(next.length, length => cost(before, length))) }
  }
  return withRepeats([...new Set(clips.map(({ between }) => between))].flatMap(between => {
    const said = clips.filter(clip => clip.between === between).map(clip => {
      const { tail, head } = fit(clip)
      const source = [...tail, ...head]
      const { heard, changes } = readingAgainst(source, clip)
      const found = (from, to) => source.slice(from, to).filter((_, i) => !changes.some(({ start, end }) => start <= from + i && from + i < end)).length
      if (Math.min(found(0, tail.length), found(tail.length, source.length)) < Math.min(3, all.length)) return { clip, heard, unclear: true, list: [], room: 0 }
      const said = (from, to, room, rest) => ({ clip, heard, from, to, room, list: rest ?? heard.words.slice(from, to).map(({ token }) => token) })
      const middle = changes.find(({ start, end }) => start <= tail.length && end >= tail.length)
      if (middle) {
        const { start, end, heardStart, heardEnd } = middle
        const beside = besideName(source.slice(start, end), [heard.words.slice(heardStart, heardEnd).map(({ token }) => token)], new Set())
        return said(heardStart, heardEnd, beside ? 0 : end - start, beside?.[0])
      }
      // "nine tonight. See you tonight.": the last words of the text were matched with their repeat.
      const repeat = changes.find(({ start, end, heardStart }) => start === end && start < tail.length
        && source.slice(start, tail.length).every((word, i) => word.token === heard.words[heardStart + i]?.token))
      return repeat ? said(repeat.heardStart + tail.length - repeat.start, repeat.heardEnd + tail.length - repeat.start, 0) : said(0, 0, 0)
    })
    const shared = sharedTokens(said.map(({ list }) => list), said.length)
    const stops = said.length > 1 && shared.length > Math.min(...said.map(({ room }) => room))
    if (!stops && !said.some(({ unclear, list, room }) => unclear || list.length > room)) return []
    const at = said.flatMap(({ heard, from, to }) => heard.words.slice(from ?? 0, to ?? 0)).map(word => word.startSeconds).filter(Number.isFinite)
    return [difference({ segmentId: group.segmentId, kind: stops ? 'gap' : 'gapUnclear', written: '', extra: stops ? shared : [],
      heard: Object.fromEntries(said.map(({ clip, heard, unclear, from, to }) => [clip.engine, unclear ? '（没核清）' : excerpt(heard.text, heard.words, from, to) || '（没有）'])),
      before: `第 ${between} 遍和第 ${between + 1} 遍之间`, after: '', atSeconds: at.length ? Math.min(...at) : clips.find(clip => clip.between === between).startSeconds })]
  }))
}

const LABEL = /^[ \t]*(M|W|Man|Woman)[ \t]*[:：]/iu
const median = values => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? sorted[sorted.length >> 1] : null }

/**
 * Speaker labels against pitch. `voices`: [[startSeconds, endSeconds, hz], …] of the sentences in the
 * first reading of `reading`. Only a material that is the other way round as a whole is a difference.
 */
export function compareSpeakers(group, reading, voices) {
  if (!voices?.length || !reading) return []
  const lines = String(group.text ?? '').split('\n')
  const text = spokenText(group)
  const source = words(text)
  const heard = heardWords(reading.words)
  const { matches } = align(source, heard.words, sameWord)
  let offset = 0
  const turns = lines.map(line => {
    const start = offset
    offset += line.length + 1
    const sex = LABEL.exec(line)?.[1]?.[0].toUpperCase()
    if (!sex) return null
    const times = matches.filter(match => source[match.start].start >= start && source[match.start].end <= start + line.length)
      .flatMap(match => heard.words.slice(match.heardStart, match.heardEnd)).filter(word => word.startSeconds !== null)
    if (!times.length) return null
    const from = Math.min(...times.map(word => word.startSeconds)), to = Math.max(...times.map(word => word.endSeconds))
    const within = voices.filter(([a, b, hz]) => hz && Math.min(b, to) - Math.max(a, from) > (b - a) / 2)
    return within.length ? { sex, line: line.trim(), from, hz: median(within.map(([, , hz]) => hz)) } : null
  }).filter(Boolean)
  const hzOf = sex => median(turns.filter(turn => turn.sex === sex).map(turn => turn.hz))
  const man = hzOf('M'), woman = hzOf('W')
  const { minGapHz, maleBelowHz, femaleAboveHz, splitHz } = SPEAKER_BACKFILL
  const reversed = man !== null && woman !== null ? man - woman >= minGapHz && man >= splitHz && woman < splitHz
    : man !== null ? man >= femaleAboveHz && turns.every(turn => turn.hz >= splitHz) : woman !== null && woman < maleBelowHz && turns.every(turn => turn.hz < splitHz)
  const shown = hz => hz === null ? '没有' : `${Math.round(hz)} Hz`
  const pitch = `标男的 ${shown(man)}，标女的 ${shown(woman)}`
  if (reversed) return [difference({ segmentId: group.segmentId, kind: 'speaker', written: '整段说话人标签', heard: { 音高: pitch }, before: '', after: turns[0].line.slice(0, 40), atSeconds: turns[0].from })]
  return withRepeats(turns.filter(turn => turn.sex === 'M' ? turn.hz >= femaleAboveHz : turn.hz < maleBelowHz)
    .map(turn => difference({ segmentId: group.segmentId, kind: 'turn', written: turn.line.slice(0, 60), heard: { 音高: shown(turn.hz) }, before: '', after: '', atSeconds: turn.from })))
}

export const REMINDERS = new Set(['name', 'turn', 'weak', 'gapUnclear'])
export const needsReason = ({ kind }) => !REMINDERS.has(kind)
export const isOpen = item => needsReason(item) && (item.kind === 'mismatch' || !item.reason?.trim())

/** Hearing the other reading can still change what this is. */
export const wantsOtherReading = item => isOpen(item) && item.kind !== 'gap' || Boolean(item.unproven)

/** Every difference of one recorded material against the given transcript, with the reasons already written. */
export function judgeSegment(group, { readings, voices }, questions, reasons = new Map()) {
  const first = readings.find(reading => reading.engine === 'parakeet-v2' && reading.pass === 1)
  return [...compareWithRecording(group, readings.filter(({ between }) => !between), questions), ...compareGaps(group, readings.filter(({ between }) => between)),
    ...compareSpeakers(group, first, voices)]
    .map(item => reasons.get(item.key) ? { ...item, reason: reasons.get(item.key) } : item)
}

/**
 * Sentences whose place in the recording nobody found: no engine matched them in either reading, so their
 * time is an even share of the silence and a tap plays nothing. A material without any times is one
 * difference, with the reasons, unless the sentences that caused it are known (BUB-700).
 * @param quiet ({ startSeconds, endSeconds }) => true where the recording is silent; only when it is at hand
 */
export function untimedSentences(paperDir, materialization, segmentIds, reasons = new Map(), quiet = () => false) {
  const review = readJson(path.join(paperDir, 'listening-review-v1.json'))
  const aligned = alignReviewedListeningSentences(materialization, review, file => readJson(path.join(paperDir, file)))
  return new Map(aligned.filter(({ segment }) => segmentIds.includes(segment)).map(({ segment, sentences, degraded, reasons: causes }) => [segment,
    withRepeats(degraded && (causes.includes('word-level ASR unavailable') || !sentences.some(({ passes }) => passes.some(({ lost }) => lost))) ? [difference({ segmentId: segment, kind: 'untimed',
      written: '整段', heard: { 整段: causes.join('；') }, before: '', after: '', extra: ['整段', ...causes] })] : sentences.flatMap(({ en, passes }, i) => passes.flatMap((time, n) => {
      const silent = time.from && quiet({ startSeconds: time.start, endSeconds: time.end })
      return time.interpolated || time.lost || silent ? [difference({ segmentId: segment, kind: 'untimed', written: en, heard: { [`第${n + 1}遍`]: silent ? '这里没有声音' : '对不上' },
        before: sentences[i - 1]?.en ?? '', after: sentences[i + 1]?.en ?? '', extra: [`第${n + 1}遍`], ...(time.start === null ? {} : { atSeconds: time.start }) })] : []
    }))).map(item => reasons.get(item.key) ? { ...item, reason: reasons.get(item.key) } : item)]))
}

// ---- The record and the gate -------------------------------------------------------------------

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const PLAYBACK = 'materialization/listening-audio/playback.mp3'
/** Written when a sealed revision is fetched: what its listening said before anyone edits it. */
export const LISTENING_BASE_FILE = 'signals/listening-base-v1.json'
export const transcriptSha256 = group => sha256(String(group.text ?? ''))

export function readRecordingCheck(paperDir) {
  const file = path.join(paperDir, LISTENING_RECORDING_CHECK_FILE)
  return existsSync(file) ? readJson(file) : null
}

/** segmentId → the cut students hear. Groups still waiting for the Owner have none. */
export function playbackCuts(review) {
  return new Map((review?.groups ?? []).filter(group => group.decision === 'usable' && group.playback)
    .map(({ segmentId, playback }) => [segmentId, { startSeconds: playback.startSeconds, endSeconds: playback.endSeconds }]))
}
const sameCut = (a, b) => Boolean(a && b) && a.startSeconds === b.startSeconds && a.endSeconds === b.endSeconds

export function materialQuestions(materialization, group) {
  return questionWords((materialization.listening?.questions ?? []).filter(question => group.questionNumbers?.includes(question.canonicalNumber)))
}

export function listeningBase(materialization, review, revisionId) {
  const cuts = playbackCuts(review)
  return { schemaVersion: 'listening-base-v1', revisionId, segments: Object.fromEntries((materialization.listening?.transcript ?? [])
    .map(group => [group.segmentId, { transcriptSha256: transcriptSha256(group), cut: cuts.get(group.segmentId) ?? null }])) }
}

// The Owner decides how a name is written (2026-12-24 7:14 AM PT); the check only stops.
const HOLD = { name: '先扣着，列给 Owner 定；他点过头的范围（真题和重庆 2026-01）照题目写', both: '先扣着，列给 Owner 定' }
HOLD.maybe = `先看是不是人名，不是就照录音改；是人名就${HOLD.both}`
export const describeDifference = item => {
  const heard = Object.entries(item.heard).map(([who, what]) => `${who}「${what}」`).join('，')
  const where = `${item.segmentId}${item.atSeconds === undefined ? '' : ` ${item.atSeconds} 秒`}`
  if (item.kind === 'untimed' && item.heard.整段) return `${where} [${item.key}] 整段没有逐句时间（${item.heard.整段}），点句子播放不了。先核对切点、遍数和原文；都对就写原因`
  if (item.kind === 'untimed') return `${where} [${item.key}] 逐句时间找不到：「${item.written}」${item.extra}${item.heard[item.extra]}。录音没念就改原文；断句断坏了就改原文的标点或空格；念了只是识别没听出来，写原因`
  if (item.kind === 'mismatch') return `${where} [${item.key}] 识别和原文大范围对不上，先核对切点和段号`
  const printed = item.printed ? `（${item.printed}${item.hold ? `：${HOLD[item.hold]}` : ''}）` : ''
  // The last words of a material that nobody hears are often cut off, not wrong (2023 新高考二 第 4 段).
  const cutOff = item.kind === 'unheard' && !item.after && Object.values(item.heard).every(what => what === '（没听到）')
  return `${where} [${item.key}] …${item.before} 【${item.written || '（原文没有）'}】 ${item.after}…　${heard}${cutOff ? '（在段尾：先查切点是不是把末尾切掉了，别直接删）' : ''}${printed}${item.kind === 'weak' ? '（只差弱读或同音，两遍没有都这样读，先不改）' : ''}`
}

/**
 * The materials this version has to have checked. A new paper: every one students can play. A repair
 * of a sealed version: the ones whose transcript or cut it changed, and all of a record it brings along;
 * 302 papers from before this rule have no record, and a repair elsewhere in them must still go out.
 */
export function requiredGroups(paperDir, materialization, base) {
  const reviewFile = path.join(paperDir, 'listening-review-v1.json')
  const cuts = playbackCuts(existsSync(reviewFile) ? readJson(reviewFile) : null)
  const playable = (materialization?.listening?.transcript ?? []).filter(({ segmentId }) => cuts.has(segmentId))
  const all = { required: playable, changed: new Set(playable.map(({ segmentId }) => segmentId)), cuts }
  if (!base) return all
  const files = base.revision.manifest?.files ?? []
  const digestOf = name => { const file = path.join(paperDir, name); return existsSync(file) ? sha256(readFileSync(file)) : null }
  const recordChanged = digestOf(LISTENING_RECORDING_CHECK_FILE) !== (files.find(file => file.path === LISTENING_RECORDING_CHECK_FILE)?.sha256 ?? null)
  const recorded = new Set(recordChanged ? readRecordingCheck(paperDir)?.segments.map(({ segmentId }) => segmentId) : [])
  const baseFile = path.join(paperDir, LISTENING_BASE_FILE)
  const before = existsSync(baseFile) ? readJson(baseFile) : null
  const sealedAudio = files.find(file => file.path === PLAYBACK)?.sha256
  if (sealedAudio && sealedAudio !== digestOf(PLAYBACK)) return all
  const sources = files.filter(({ path: name }) => /^(?:materialization\/[^/]+\.json|spelling-review-v1\.json|listening-review-v1\.json)$/u.test(name))
  // Without the note of what was sealed, only untouched source files prove that nothing changed.
  const untouched = before?.revisionId === base.revision.id
    ? ({ segmentId, ...group }) => before.segments[segmentId]?.transcriptSha256 === transcriptSha256(group) && sameCut(before.segments[segmentId].cut, cuts.get(segmentId))
    : sources.length && sources.every(file => digestOf(file.path) === file.sha256) ? () => true : () => false
  const changed = new Set(playable.filter(group => !untouched(group)).map(({ segmentId }) => segmentId))
  return { withoutNote: before?.revisionId !== base.revision.id, required: playable.filter(({ segmentId }) => recorded.has(segmentId) || changed.has(segmentId)), changed, cuts }
}

/**
 * The materials whose sentence times this version answers for: what it changed, and what already carries a verdict
 * on them. A record from before BUB-700 says nothing about them elsewhere.
 */
export const timedSegments = ({ required, changed }, record) => required.map(({ segmentId }) => segmentId)
  .filter(id => changed.has(id) || record?.segments.find(({ segmentId }) => segmentId === id)?.differences.some(({ kind }) => kind === 'untimed'))

/**
 * What stands between this paper and "checked against the recording". Read-only and quick: the
 * stored readings are compared with the current transcript again, so an edited record or transcript
 * cannot pass on its old verdict.
 * @param base { revision } of the sealed version being repaired, or null for a new paper
 * @returns [{ segmentId, code, message }]
 */
export function recordingCheckIssues(paperDir, materialization, { base = null } = {}) {
  const transcript = materialization?.listening?.transcript ?? []
  if (!transcript.length) return []
  const scope = requiredGroups(paperDir, materialization, base)
  const { required, cuts, withoutNote } = scope
  const issues = []
  const whole = (code, message) => [...issues, { segmentId: null, code, message }]
  if (!base) {
    const printed = transcript.filter(group => group.source?.documentId !== RECORDING_TRANSCRIPT_ID).map(({ segmentId }) => segmentId)
    if (printed.length) issues.push({ segmentId: null, code: 'NOT_FROM_RECORDING', message: `新卷的听力原文必须由录音定稿，这几段不是：${printed.join('、')}。重跑 after-proofread --redo-from materialize` })
  }
  if (!required.length) return issues
  const record = readRecordingCheck(paperDir)
  if (!record) return whole('MISSING', `听力原文没有对过录音：${required.map(({ segmentId }) => segmentId).join('、')}${withoutNote ? '。这份目录取回时没记下封存的原文，分不出哪段改过；重新取回这一版，就只查改过的段' : ''}`)
  if (record.schemaVersion !== RECORDING_CHECK_SCHEMA || record.paperId !== materialization.paperId) return whole('INVALID', '「对过录音」的记录不是这份卷的')
  const audio = path.join(paperDir, PLAYBACK)
  if (!existsSync(audio) || record.audioSha256 !== sha256(readFileSync(audio))) return whole('AUDIO_CHANGED', '录音在核对以后换过')
  const checked = new Map(record.segments.map(segment => [segment.segmentId, segment]))
  const reasonsOf = segment => new Map((segment?.differences ?? []).map(item => [item.key, item.reason]))
  const untimed = untimedSentences(paperDir, materialization, timedSegments(scope, record), new Map(record.segments.flatMap(segment => [...reasonsOf(segment)])))
  for (const group of required) {
    const { segmentId } = group
    const segment = checked.get(segmentId)
    const add = (code, message) => issues.push({ segmentId, code, message: `${segmentId}：${message}` })
    if (!segment) add('MISSING', '没有对过录音')
    else if (segment.transcriptSha256 !== transcriptSha256(group)) add('TEXT_CHANGED', '原文在核对以后改过')
    else if (!sameCut(segment.cut, cuts.get(segmentId))) add('CUT_CHANGED', '切点在核对以后动过')
    else {
      const lost = untimed.get(segmentId) ?? []
      // Silence was measured when the record was made; it is not measured again here.
      const silent = segment.differences.filter(item => item.kind === 'untimed' && !lost.some(({ key }) => key === item.key))
      const open = [...judgeSegment(group, segment, materialQuestions(materialization, group), reasonsOf(segment)), ...lost, ...silent].filter(isOpen)
      for (const item of open) issues.push({ segmentId, code: 'NO_REASON', message: describeDifference(item) })
    }
  }
  return issues
}
