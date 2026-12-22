// 动词短语中间夹宾语（wake {sb} up、put {sth} on）的护栏（BUB-509，2026-12-21）。匹配器在两处用它：首词变形展开出来的
// pattern（woke their mother up），和「动词开头、小品词结尾」的原形 pattern（key {sth} in 不吃 a key role in）。
// 改这里的行为要升 OTTER_MATCHER_VERSION。
const words = text => new Set(text.split(' '))
// 空位是一个宾语名词短语，里面不会有这些词：介词和小品词、连词、主格代词、助动词、not。
const NOT_IN_OBJECT = words('and or but if when while as because so than who which what where how why to of in on at by for with from '
  + 'into onto about over up down off out away back through after before until since is are was were be been am do does did have has '
  + 'had will would can could may might must should shall not then just only still even i he she we they there here')
const DETERMINERS = words("the a an this that these those my your his her its our their one's some any no every each another")
// her、one 等单独也能作宾语，所以只有这些收尾时说明名词还没出现（take a | back seat、getting the | wrong messages）。
const UNFINISHED = words('the a an my your its our their every')
const BACK_BEFORE = words('together up down in on')
const DEFINITE = words('the this that these those my your his her its our their')
const SUBJECT_PRONOUN = words('i you he she it we they')
const PRONOUNS = words('it him them me us you himself herself itself themselves myself yourself ourselves everyone everybody everything '
  + 'someone somebody something anyone anybody anything nothing people things')
// 前面是这些词，首词就是名词（a key role in、her hand was in）。that、this、her 后面也常接动词，不算。
const BEFORE_NOUN = words('the a an my your its our their every each')
const ARTICLE_OR_OWNER = words('a an the my your his her its our their')
const SUBJECT = words('what that which who it he she this')
// in、on 结尾、后面又接一个名词短语：in、on 是介词，不是小品词（put stress on their bones）。后面是时间、方式副词的不算。
const PREPOSITION_TOO = words('in on')
const AFTER_PARTICLE = words('again now then yesterday today tonight tomorrow right immediately first instead too later soon quickly '
  + 'carefully properly correctly early late already himself herself themselves myself yourself together every last')
const TIME_WORD = words('morning afternoon evening night week weekend month year time')
const WHEN = words('day moment minute second next last first way monday tuesday wednesday thursday friday saturday sunday')
// some of that、any of them、one of these：of 前面是量词时，还是一个宾语。
const QUANTIFIER = words('some any all none one both half each most much many few several two three')
export const PARTICLES = words('in on up down out off away back over around round apart together aside through along by forward about')

export const isObjectSlot = token => /^(?:sth|sb|sb\/sth|sth\/sb)$/u.test(token?.slot ?? '')
// keep {…} in check、think of {…} as：省略号在中间时也是宾语。只有首词是动词的才会被展开，so {…} as to 这类不受影响。
export const hasMiddleSlot = pattern => pattern.slice(1, -1).some(token => isObjectSlot(token) || token?.slot === '…')
export const hasMiddleObject = pattern => pattern.slice(1, -1).some(isObjectSlot)
export const endsInParticle = pattern => typeof pattern.at(-1) === 'string' && PARTICLES.has(pattern.at(-1))

// items：这一句的词（fold 过）；fixed：固定词的下标。首词不是动词、或中间那段不像宾语时返回 false。
// forms：{ plurals 首词能当名词复数的, sForms 以 s 结尾的词形, participles 动词 -ing }，由 phraseSlotForms 从词条表取。
// 没有空位的动词短语，变形展开出来的：前面是冠词、物主代词时首词是名词。首词也是名词复数、后面全是介词小品词时
// （just steps away from our house、with smiles on），前面要有 it、who 这类主语才算；falls in love with 有实词，不受限。
// go on to do：以动词空位结尾的，后面是限定词时 to 是介词（going on to the next book）。
export function verbFits(items, fixed, forms, pattern) {
  if (pattern.at(-1)?.slot === 'do' && DETERMINERS.has(items[fixed.at(-1) + 1]?.word)) return false
  const before = items[fixed[0] - 1]?.word
  if (BEFORE_NOUN.has(before)) return false
  return !forms.plurals.has(items[fixed[0]].word) || SUBJECT.has(before) || !fixed.slice(1).every(index => NOT_IN_OBJECT.has(items[index].word))
}

export function objectFits(items, fixed, forms) {
  const at = fixed.findIndex((index, i) => i > 0 && index > fixed[i - 1] + 1)
  if (at < 0) return true // 宾语不在中间
  const first = items[fixed[0]].word
  const object = items.slice(fixed[at - 1] + 1, fixed[at]).map(item => item.word)
  const last = items[fixed.at(-1)].word
  const next = items[fixed.at(-1) + 1]?.word
  // put them back together、set the tent back up 去掉 back；turned his back on 的 back 是名词。her 也能单独作宾语（wake her back up）。
  const beforeBack = object.at(-2)
  if (BACK_BEFORE.has(last) && object.at(-1) === 'back' && beforeBack
    && !(ARTICLE_OR_OWNER.has(beforeBack) && (beforeBack !== 'her' || PREPOSITION_TOO.has(last)))) object.pop()
  if (object[1] === 'of' && object.length > 2 && QUANTIFIER.has(object[0])) object.splice(0, 2)
  // words and pictures、myself and Nick：并列的宾语只认复数名词和反身代词开头的，saw him and rushed off 不算。
  if (object.length === 3 && object[1] === 'and' && !PREPOSITION_TOO.has(last)
    && (/sel(?:f|ves)$/u.test(object[0]) || (forms.sForms.has(object[0]) && forms.sForms.has(object[2])))) object.splice(1, 1)
  if (object.at(-1) === 'way') return false // found a way | out：way out 是名词
  if (object.some(word => NOT_IN_OBJECT.has(word)) || UNFINISHED.has(object.at(-1))) return false
  if (object.length > 0 && forms.participles.has(object[0])) return false // started | taking the wheel | off
  if (BEFORE_NOUN.has(items[fixed[0] - 1]?.word)) return false
  // tears、hands、works 也是名词复数：后面要有限定词、代词，或者又是一个复数名词（takes days off），才当动词。
  // 前面是 what、it 这类主语时（what sets humans apart）也是动词。
  if (forms.plurals.has(first) && !SUBJECT.has(items[fixed[0] - 1]?.word) && !DETERMINERS.has(object[0]) && !PRONOUNS.has(object[0])
    && !/['’]s$/u.test(object[0]) && !forms.sForms.has(object.at(-1))) return false
  const timeNext = DETERMINERS.has(next) && TIME_WORD.has(items[fixed.at(-1) + 2]?.word) // put it on this morning
  if (PREPOSITION_TOO.has(last) && next && !timeNext && /^[\p{L}\p{N}_]/u.test(next) && !NOT_IN_OBJECT.has(next) && !AFTER_PARTICLE.has(next)) return false
  // take a boat trip down the river、take cable cars up the mountain：up、down 后面接 the、my 这类，是介词。
  // 宾语是代词（wake me up this Friday）、the 后面是时间或 way（the next morning、the way you heard it）的不算。
  // that 后面是主格代词的是定语从句（write the number down that he gave you）。
  const [, second, third] = items.slice(fixed.at(-1) + 1, fixed.at(-1) + 4).map(item => item.word)
  const notPlace = WHEN.has(second) || TIME_WORD.has(second) || TIME_WORD.has(third) || third === 'day' || (next === 'that' && SUBJECT_PRONOUN.has(second))
  if ((last === 'up' || last === 'down') && !PRONOUNS.has(object[0]) && !['her', 'this', 'that'].includes(object.join(' ')) && DEFINITE.has(next) && !notPlace) return false
  return true
}

// ——动词和固定名词之间夹修饰词（play an increasingly important role、made a lot of sense）——
// 词条标 pattern.modifiers = 那个固定名词（或副词，fall far short）。空位 { slot: 'modifiers', article }：article 是词条里名词前的
// 冠词，没有就是 null（pay attention）；plural 表示这个 pattern 用的是名词复数（made better decisions）。
const REFLEXIVES = words('myself yourself himself herself itself ourselves yourselves themselves')
const QUANTITY_OF = [['a', 'lot', 'of'], ['lots', 'of'], ['plenty', 'of'], ['a', 'bit', 'of'], ['a', 'little', 'bit', 'of'], ['a', 'great', 'deal', 'of'],
  ['kind', 'of'], ['sort', 'of']]
const OBJECT_PRONOUN = words('me him it them us you people')
const MORE_DETERMINERS = words('one all more less much enough another further what such')
export const MAX_MODIFIERS = 5
export const isModifierSlot = token => token?.slot === 'modifiers'

// words：中间夹的词（fold 过）；verb：首词原形；before、after：短语前后各一个词；verbForms：全部动词变形（不含原形）。
export function modifiersFit({ words: between, before, after, verb, slot, verbForms }) {
  // after：took my breath away、draw students' attention away from 是另外的短语。took the picture off / down 同理，只看限定的
  // （the、this、her）：took a walk down the street 的 down 是介词。复数时名词可能是动词（Taking responsibility breaks down …）。
  if (BEFORE_NOUN.has(before) || after === 'away' || after === 'off') return false
  if (after === 'down' && (slot.plural || DEFINITE.has(between[0]))) return false
  const prefix = QUANTITY_OF.find(words => words.every((word, i) => between[i] === word))
  const middle = prefix ? between.slice(prefix.length) : between
  if (middle.length > 4 || middle.some(word => NOT_IN_OBJECT.has(word) || OBJECT_PRONOUN.has(word) || REFLEXIVES.has(word))) return false
  if (prefix) return slot.article === null
  // had taken a good look：是完成时的 take，不是 have a look。
  if (verb === 'have' && middle.some(word => verbForms.has(word))) return false
  // carry the weight、taking the part：本来没有冠词的，只多一个限定词是另一个意思。
  const ownerOrArticle = word => ARTICLE_OR_OWNER.has(word) || /['’]s$/u.test(word)
  if (slot.article === null) return !(middle.length === 1 && ARTICLE_OR_OWNER.has(middle[0]))
  // 单数可数名词前总有限定词：had taken | a good look 的 taken、go | terribly wrong 这类开头不是限定词的不算。
  return Boolean(slot.plural) || DETERMINERS.has(middle[0]) || MORE_DETERMINERS.has(middle[0]) || ownerOrArticle(middle[0])
    || (middle.length > 1 && ownerOrArticle(middle[1]))
}

// 只看进索引的单词词条：它们的词形一改，指纹就变，含这个词形的卷会重配，所以 sForms、participles 不用另进指纹。
// plurals 取决于标签，标签不进单词的指纹，由 matchKeysSteps 记到用得着它的短语上。
export function phraseSlotForms(entries, fold, indexed) {
  const plurals = new Set()
  const sForms = new Set()
  const participles = new Set()
  for (const entry of entries.values()) {
    if (entry.kind === 'phrase' || entry.redirectTo || !indexed(entry)) continue
    for (const { form, tags = [] } of entry.forms ?? []) {
      // 动词的过去式也带 plural 标签（took、picked），所以还要以 s 结尾。
      if (tags.includes('plural') && /s$/iu.test(form)) plurals.add(fold(form))
      if (/[^s'’]s$/iu.test(form)) sForms.add(fold(form))
      if (/[a-z]ing$/iu.test(form)) participles.add(fold(form))
    }
  }
  return { plurals, sForms, participles }
}
