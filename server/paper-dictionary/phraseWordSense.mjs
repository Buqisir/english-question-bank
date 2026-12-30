// 短语领头时，第二行列单词自己的哪个义（BUB-765）。这一处的单词判过本文义的不走这里。
// 先看别处：同一条短语里的同一个词在别的卷上判过的（otter-data/phrase-word-senses.json，表怎么来的写在文件里）。
// 没有的，常见小词（of、to、in、take 这些）按它在短语里起什么作用挑（otter-data/phrase-word-roles.json），其余按词性挑：bear fruit 的 bear 是动词，不给「熊」。词性拿不准时宁可给动词义。
import { isVerbSense, verbFormOnly } from '../../shared/paper-dictionary/formSense.mjs'

const words = text => String(text ?? '').toLowerCase().replaceAll('’', '\'').split(/[\s-]+/u).map(item => item.replace(/^[^\p{L}]+|[^\p{L}']+$/gu, '')).filter(Boolean)
// 短语里跟在动词后面的副词、介词：go back、take off、come home。
const PARTICLES = new Set('up down out off away over on in into to with for at from through upon around about along forward ahead together apart aside back home against after across around by behind'.split(' '))
// 只有动词后面才接这些词，后面是它们的头一个词按动词算（find oneself、give it a try、bridge the gap）。
const OBJECTS = new Set('sb sth sb/sth oneself one\'s it the a an your my his her their our yourself myself himself herself themselves'.split(' '))
// 前面是这些词的按动词算：would like、used to do、let go、thank you 不在内。
const VERB_AFTER = new Set('to would will can could can\'t don\'t let i you'.split(' '))
// 既是副词又常当名词的，要跟在动词后面才按副词算（come home，不是 nursing home）。
const NOUN_TOO = new Set(['back', 'home'])

// 查小词的作用用的写法：小写、去括号，「…」留着：take (sth) off → take sth off。
const plain = text => String(text ?? '').toLowerCase().replaceAll('’', '\'').split(/[\s-]+/u).map(item => item.replace(/^[^\p{L}\d…]+|[^\p{L}\d'…]+$/gu, '')).filter(Boolean).join(' ')

const BEFORE_NOUN = new Set('a an the one\'s my your his her their our this that no in on at by of for with without from under out off into within some any every'.split(' '))

const typesOf = ({ pos }) => new Set(String(pos ?? '').split(/[/,、\s]+/u).map(item => /^(?:v|modal|aux|助动词|情态动词)/u.test(item) ? 'v'
  : /^adv/u.test(item) ? 'adv' : /^adj/u.test(item) ? 'adj' : /^n(?:\.|$)/u.test(item) ? 'n' : /^prep/u.test(item) ? 'prep' : item ? 'other' : null).filter(Boolean))

/** 短语的头一个词在这条短语里变过形（bore fruit、listened to），就是动词短语。 */
function startsWithVerb(phrase, first, entry) {
  const forms = new Set((entry.forms ?? []).filter(item => verbFormOnly(entry, item.form)).map(item => item.form.toLowerCase()))
  return [...(phrase.forms ?? []).map(item => item.form), ...phrase.variants ?? []].some(text => { const [head] = words(text); return head !== first && forms.has(head) })
}

/** 短语词条 phrase 里的词 entry 列哪个义：按它在短语里的词性，原来排第一的先给。headEntry 是短语头一个词的词条（判断是不是动词短语）。 */
export function senseByPosition(phrase, entry, headEntry = null) {
  const shown = entry.senses.filter(sense => !sense.folded && sense.origin !== 'dictionary')
  const senses = shown.length ? shown : entry.senses
  const list = words(phrase.headword)
  const own = new Set([entry.headword, ...(entry.forms ?? []).map(item => item.form)].map(item => String(item).toLowerCase()))
  const at = list.findIndex(item => own.has(item))
  const verbs = entry.senses.filter(isVerbSense)
  const verbPhrase = Boolean(headEntry && startsWithVerb(phrase, list[0], headEntry))
  const pick = (...types) => senses.find(sense => types.some(type => typesOf(sense).has(type)))
  const first = senses.find(sense => !/^(?:感叹词|int|短语)/u.test(sense.pos ?? '')) ?? senses[0]
  const verb = () => senses.find(isVerbSense) ?? verbs[0]
  if (at < 0) return first
  if (verbs.length) {
    const next = list[at + 1]
    if (at === 0 && list.length > 1 && !PARTICLES.has(list[0])
      && (verbPhrase || OBJECTS.has(next) || (PARTICLES.has(next) && !(pick('n') === first || next === 'by')))) return verb()
    if (at > 0 && (VERB_AFTER.has(list[at - 1]) || (verbFormOnly(entry, list[at]) && !/ing$/u.test(list[at]) && !senses.some(sense => sense.form?.toLowerCase() === list[at])))) return verb()
  }
  if (at > 0 && PARTICLES.has(list[at]) && (verbPhrase || !NOUN_TOO.has(list[at]))) return pick('adv', 'prep') ?? first
  const notVerb = () => pick('n') ?? pick('adj')
  // 前面是冠词、介词、所有格，或紧跟在动词短语的动词后面（take turns、give rise to），不是动词。
  if (isVerbSense(first) && at > 0 && (BEFORE_NOUN.has(list[at - 1]) || (verbPhrase && at === 1))) return notVerb() ?? first
  // 两个词的名词短语：后一个是名词，前一个是形容词或名词（fast food、still life、case study）。
  if (list.length === 2 && !verbPhrase) {
    if (at) return pick('n') ?? first
    return typesOf(first).has('n') ? first : isVerbSense(first) && !/ing$/u.test(list[0]) ? pick('n') ?? pick('adj') ?? first : pick('adj') ?? first
  }
  return first
}

/** 常见小词在短语里的作用对应哪个义：roles 是 { 词条: [[写法, 义项], …] }，从上往下第一条对上的。 */
export function senseByRole(phrase, entry, roles) {
  const rules = roles?.[entry.entryId]
  if (!rules) return null
  const text = plain(phrase.headword)
  const senseId = rules.find(([pattern]) => new RegExp(pattern, 'u').test(text))?.[1]
  return entry.senses.find(sense => sense.senseId === senseId) ?? null
}

/**
 * 第二行的单词义：{ entry, senseId, known }。known 是同一条短语里这个词判过、人工定过，或小词按作用定的，前端直接用；
 * 不是的只给词性对得上的那个，前端先看词形（found、experienced）再用它。短语、词条缺了返回 null。
 * 表里可以指到别的词条的义（be left behind 的 left 是 leave），那时 entry 换成那个词，由 entryOf 取。
 */
export function wordSenseInPhrase({ phrase, phraseSenseId, entry, headEntry, table, roles, entryOf }) {
  if (!phrase || !entry?.senses?.length) return null
  const known = table?.[phraseSenseId]?.[entry.entryId]
  if (known) {
    const own = known.startsWith(`${entry.entryId}#`) ? entry : entryOf?.(known.split('#')[0])
    if (own?.senses.some(sense => sense.senseId === known)) return { entry: own, senseId: known, known: true }
  }
  const role = senseByRole(phrase, entry, roles)
  if (role) return { entry, senseId: role.senseId, known: true }
  const sense = senseByPosition(phrase, entry, headEntry)
  return sense ? { entry, senseId: sense.senseId, known: false } : null
}

/**
 * 点到的写法是短语里的哪个词：短语写着 leave behind，点到的 left 按词形查是「左边的」，其实是 leave；a bit 的 bit 不是 bite。
 * 短语里有 entry 自己的词头就是它；没有就找词头写在短语里、又有这个词形的词条；都没有（one's 这类）照旧用 entry。
 */
export function ownWordOf(phrase, entry, surface, find) {
  const list = words(phrase.headword)
  if (list.includes(entry.headword.toLowerCase())) return entry
  const form = String(surface).toLowerCase()
  // 词头里没有的再看变体：be used to 的 grow used to，点 grown 是 grow，不是「成年的」（BUB-789）。
  const variants = (phrase.variants ?? []).flatMap(words)
  for (const item of variants.includes(form) ? list : [...list, ...variants]) {
    const found = find(item)
    if (found?.kind === 'word' && found.headword.toLowerCase() === item && (item === form || (found.forms ?? []).some(one => one.form.toLowerCase() === form))) return found
  }
  return entry
}

/** 短语的头一个词。 */
export const firstWordOf = headword => words(headword)[0] ?? ''
