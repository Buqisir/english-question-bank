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
const PREPOSITIONS = words('at to for with into onto from of as through across over')
export const endsInParticle = (pattern, orPreposition = false) => typeof pattern.at(-1) === 'string' && (PARTICLES.has(pattern.at(-1)) || (orPreposition && PREPOSITIONS.has(pattern.at(-1))))

// items：这一句的词（fold 过）；fixed：固定词的下标。首词不是动词、或中间那段不像宾语时返回 false。
// forms：{ plurals 首词能当名词复数的, sForms 以 s 结尾的词形, participles 动词 -ing }，由 phraseSlotForms 从词条表取。
// 没有空位的动词短语，变形展开出来的：前面是冠词、物主代词时首词是名词。首词也是名词复数、后面全是介词小品词时
// （just steps away from our house、with smiles on），前面要有 it、who 这类主语才算；falls in love with 有实词，不受限。
// go on to do：以动词空位结尾的，后面是限定词时 to 是介词（going on to the next book）。
const standsAlone = (items, fixed) => fixed.length === items.length && items.length > 1
export function verbFits(items, fixed, forms, pattern) {
  if (pattern.at(-1)?.slot === 'do' && DETERMINERS.has(items[fixed.at(-1) + 1]?.word)) return false
  const before = items[fixed[0] - 1]?.word
  if (BEFORE_NOUN.has(before)) return false
  if (standsAlone(items, fixed)) return true // 完形选项里的 locks onto
  // That pretty well sums up my view：主语和动词之间隔着副词。
  let at = fixed[0] - 1
  while (at > 0 && (isAdverb(items[at].word) || items[at].word === 'well' || items[at].word === 'pretty')) at--
  return !forms.plurals.has(items[fixed[0]].word) || SUBJECT.has(before) || (at < fixed[0] - 1 && SUBJECT.has(items[at]?.word)) || !fixed.slice(1).every(index => NOT_IN_OBJECT.has(items[index].word))
}

// 只写在 pattern.alternatives、词条没登记成 form 的动词短语（BUB-600）：首词的原形或 s 形也是名词时（book in、colors in、a big smile on、
// draw branches out），前面要有像主语、情态动词、to 这样的词才算动词。过去式和 -ing 不受限；through 结尾的（the paddle cuts through）
// 名词用法极少，也不受限。
const VERB_AFTER = words("was were been being i you he she it we they who which that what to and or but then not will would can could should must may might shall do does did "
  + "don't doesn't didn't won't can't couldn't wouldn't shouldn't i'll you'll he'll she'll it'll we'll they'll i'd you'd he'd she'd we'd they'd "
  + "let's please people children everyone someone nobody me him us them help helps helped helping let everything nothing something")
export function verbHere(items, fixed, forms, base) {
  const { word } = items[fixed[0]]
  const plain = word === base
  if (!plain && !forms.plurals.has(word)) return true
  if (items[fixed.at(-1)].word === 'through') return true
  const before = items[fixed[0] - 1]
  const near = isAdverb(before?.word) ? items[fixed[0] - 2] : before
  // The report cast light on、The company cut back on：过去式和原形一样，单数名词后面也是动词（BUB-760）。
  if (plain && SAME_PAST.has(word) && near && isSingular(near.word, forms.plurals) && !ADJECTIVE_TOO.has(near.word)) return true
  return [before, near].some(item => CONTEXT_CLASSES[':edge'](item?.word) || VERB_AFTER.has(item?.word))
    || (plain ? forms.sForms.has(before.word) && !NOT_PLURAL.has(before.word) && !/['’]s$/u.test(before.word) : Boolean(before.capital) && fixed[0] > 1)
}

// ——连着写的「动词＋小品词 / 介词」，只是碰巧挨着的（BUB-611）——
// 首词其实是名词：the first step in、a tiny spot on、a major step forward。只看原形：单数名词短语后面不会直接跟原形动词，除非前面有
// 助动词、使役动词（did the man step in、make the kid sit up）。过去式和原形同形的（cut、set、burst、read）分不出来，不管。
// -ing 只认最高级、序数词后面的（the greenest building in town）；their living with humans 是动名词，还是短语。
// 名词用法也算这个短语的（a focus on、the call for）标 pattern.plain: ["noun"]。
const RAISES_BARE = words('do does did will would can could shall should may might must let lets letting make makes made making help helps helped helping '
  + 'notice noticed see sees saw seen seeing hear hears heard hearing watch watches watched watching have had having feel felt if than')
const RANKS = words('first second third last next only best worst biggest greatest')
// 过去式、过去分词和原形一样的：a small company run by、a sharp wind cut through。
const SAME_PAST = words('beat bet bid broadcast burst cast come cost cut hit hurt let overcome put quit read rid run set shut split spread')
const NEGATION = /n['’]t$|['’](?:ll|re|ve|d|m)$|^(?:longer|never|not|cannot|each|every|all|both|one|two|three|four|five|six|seven|eight|nine|ten|people)$/u
// 单数形式却带复数谓语的主语（the police look for、the young look for、the couple work out），后面的原形是动词。
const PLURAL_SENSE = words('police couple family team crew staff company government committee young old rich poor elderly blind deaf disabled sick homeless unemployed hungry injured wounded dutch irish welsh swiss chinese japanese british french english public crowd group audience press majority minority sheep fish deer')
// 限定词前面还有 and 或「复数名词＋介词」时，动词前面那个名词不是单独的主语（Tom and his wife look for、teachers in the city look for），
// 整个主语是复数，后面的原形是动词。and a major step in、in a key role in 不算：动词前面那个词是形容词。
const ADJECTIVE_TOO = words('major minor key short good big high low long light cold first second final special general human chief quick fresh close deep hard sharp warm clean brief firm new real great large small strong better giant huge')
const LINKS_NOUN = words('in at on of to from with during aboard like near around for by across inside outside under over behind beside against without within throughout')
const PLURAL_HEAD = words('people those men women children many some few most several others both all')
const pluralSubject = (items, verb, at, forms) => {
  // which parts of the AI's network light up：限定词后面还有所有格，从限定词算起。
  if (/['’]s$/u.test(items[at].word) && DETERMINERS.has(items[at - 1]?.word)) at--
  const [noun, outer] = [items[verb - 1].word, items[at - 1]?.word]
  const single = isSingular(noun, forms.plurals) || forms.plurals.has(noun)
  if (!outer || ADJECTIVE_TOO.has(noun) || !single) return false
  if (outer === 'and') return at > 1 && !COORDINATOR.has(items[at - 2].word)
  // those who live in a big city deal with、teenagers who own a phone look for：主语是 who 前面的复数，定语从句里的动词不看。
  if (items.slice(0, at).some(({ word }, i) => word === 'who' && (PLURAL_HEAD.has(items[i - 1]?.word) || forms.plurals.has(items[i - 1]?.word)))) return true
  const head = LINKS_NOUN.has(outer) ? items[at - 2]?.word : null
  return Boolean(head) && (PLURAL_HEAD.has(head) || IRREGULAR_PLURALS.has(head) || (forms.plurals.has(head) && !NOT_PLURAL.has(head)))
}
// that 从句里用原形的（demanded that her brother step in）。
const MANDATIVE = /^(?:demand|suggest|recommend|insist|request|require|propose|order|ask|urge|advise|command|desire|prefer)(?:s|ed|ing|d|red)?$|^(?:suggestion|recommendation|proposal|requirement|essential|important|necessary|vital|crucial)s?$/u
export const hasPlural = (word, plurals) => plurals.has(`${word}s`) || plurals.has(`${word}es`)
const isSingular = (noun, plurals) => noun === 'child' || hasPlural(noun, plurals) || (/y$/u.test(noun) && plurals.has(noun.replace(/y$/u, 'ies'))) || (/fe?$/u.test(noun) && plurals.has(noun.replace(/fe?$/u, 'ves')))
export function nounHere(items, fixed, forms) {
  const { word } = items[fixed[0]]
  if (!hasPlural(word, forms.plurals)) return false
  const ing = forms.participles.has(word)
  if (SAME_PAST.has(word) || (!ing && forms.inflected.has(word))) return false
  const previous = items[fixed[0] - 1]?.word ?? ''
  if (previous === 'the' || previous === 'a' || previous === 'an') return true // let you know the result in three days
  if (!ing && previous === 'of') return true // a lower rate of pay for a piece：of 后面不跟原形动词
  if (!ing && PLURAL_SENSE.has(previous)) return false
  if (ing && !RANKS.has(previous) && !/[a-z]{2}est$/u.test(previous) && items[fixed[0] - 2]?.word !== 'most') return false
  for (let at = fixed[0] - 1, gone = 0; at >= 0 && gone <= 2; at--, gone++) {
    const before = items[at].word
    if (ARTICLE_OR_OWNER.has(before) || (/['’]s$/u.test(before) && !CONTRACTED_BE.has(before)) || (gone === 0 && (before === 'each' || before === 'every' || before === 'last')) || (gone > 0 && (before === 'this' || before === 'another'))) {
      if (!ing && gone > 0 && pluralSubject(items, fixed[0], at, forms)) return false
      // How much will a family … on a budget pay for the tickets：疑问句里助动词可以离得远。
      const asked = /^(?:how|what|when|where|why|who|which|do|does|did|will|would|can|could|should)$/u.test(items[0].word)
      // The problem our team deal with：限定词前面紧挨着一个不兼动词的名词，是省了 that 的定语从句。
      const outer = items[at - 1]?.word
      if (!ing && gone > 0 && outer && hasPlural(outer, forms.plurals) && !forms.verbs.has(outer) && !NOT_IN_OBJECT.has(outer)) return false
      if (!ing && outer === 'rather' && before !== 'a' && before !== 'an') return false // I'd rather my son step in
      if (!ing && outer === 'that' && items.slice(0, at - 1).some(item => MANDATIVE.test(item.word))) return false
      return !(asked && items.slice(0, at).some(item => RAISES_BARE.has(item.word))) && items[at - 1]?.word !== 'of' && !items.slice(Math.max(0, at - 3), at).some(item => RAISES_BARE.has(item.word) || /n['’]t$/u.test(item.word))
    }
    if (!/^\p{L}/u.test(before) || before === 'that' || isAdverb(before) || NEGATION.test(before) || NOT_IN_OBJECT.has(before) || PRONOUNS.has(before) || forms.sForms.has(before) || IRREGULAR_PLURALS.has(before)) return false
  }
  return false
}
// 介词归后面的时间：came in 2021、start on Tuesday、the result in three days。只认年份、星期、月份、钟点、「in 几天」这些不会当宾语的；
// go on that day、moved in two months ago 的小品词还是动词的。日期本来就是宾语的（falls on Sunday、set in 1944）标 pattern.plain: ["time"]。
const DATE_WORD = words('monday tuesday wednesday thursday friday saturday sunday mondays tuesdays wednesdays thursdays fridays saturdays sundays weekends weekdays '
  + 'january february april june july august september october november december')
const SPAN_WORD = words('minutes hours days weeks months years minute hour day week month year')
const COUNT = /^(?:\d+|a|an|one|two|three|four|five|six|seven|eight|nine|ten|just|about|only)$/u
// 「跑、走、掉、躺」这类动词后面的介词带着一个具体地点，是字面意思：ran down the hallway、fell in the water、lying in bed（BUB-611）。
// 库里判过的行里，别的动词（go through、move into、get in）后面跟地点时多半还是这个短语，所以只管这几个动词。
// 释义本来就是字面意思的（fall into「掉进」）标 pattern.plain: ["place"]。
const MOVES = words('run walk ride fly rest sleep lie jump fall drop swim climb')
const PLACE_PREPOSITIONS = words('in on at into to through down up over across')
export const isMoveVerb = word => MOVES.has(word)
export const placeOnly = (verb, items, fixed, forms) => MOVES.has(verb) && PLACE_PREPOSITIONS.has(items[fixed.at(-1)].word) && placeAfter(items, fixed.at(-1) + 1, forms)
export function timeAfter(items, fixed) {
  const particle = items[fixed.at(-1)].word
  const [one, two, three] = items.slice(fixed.at(-1) + 1, fixed.at(-1) + 4).map(item => item.word)
  if (particle === 'in') return /^(?:1[5-9]|20)\d\d$/u.test(one ?? '') || (one !== 'may' && DATE_WORD.has(one) && !/day/u.test(one))
    || (COUNT.test(one ?? '') && SPAN_WORD.has(two) && !(one === 'one' && two === 'day') && !/^(?:ago|earlier|later|before|after|early|late|apart)$/u.test(three ?? ''))
  if (particle === 'on') return DATE_WORD.has(one)
  return particle === 'at' && /^\d{1,2}$/u.test(one ?? '') && (two === ':' || two === 'a.m.' || two === 'p.m.')
}

// 「A and B」「A, B and C」整个是一个宾语（taking Saturday and Sunday off，BUB-568）。每一项都要像名词短语；and 后面接动词的
// （saw him and rushed off、a light or switch on）不是。动词按词形认，不看标签：过去式、分词、-ing 是「不以 s 结尾的变形」，
// 原形是「有 -ing 变形的词头」，只看项首（wisdom and strength 的两项都不是；water 这类兼动词的放弃）。
const COORDINATOR = words('and or')
const ALSO_ADJECTIVE = words('past') // the child's perspective and past history：不是 pass 的变形
export const MAX_COORDINATED = 10
export function coordinatedObject(object, forms) {
  const last = object.findLastIndex(word => COORDINATOR.has(word))
  if (last <= 0 || last === object.length - 1 || object.lastIndexOf(',') > last) return false
  const items = [[]]
  for (const word of object) {
    if (word === ',' || COORDINATOR.has(word)) items.push([])
    else items.at(-1).push(word)
  }
  const parts = items.filter((item, i) => item.length > 0 || i === 0) // 「B, and C」：逗号和 and 之间是空的
  return parts.every((item, i) => item.length > 0 && item.length <= 5 && !UNFINISHED.has(item.at(-1)) && item.at(-1) !== 'of'
    // my team, coach and fans：夹在中间、只有一个词的（coach）不按动词算。
    && !(i > 0 && !(item.length === 1 && i < parts.length - 1) && !forms.sForms.has(item[0]) && forms.verbs.has(item[0]))
    // takes the correct turn and continues on、ethics makes the book stand out：s 形不是名词复数的是动词；makes 两可，按动词算。
    && !(i > 0 && forms.sForms.has(item[0]) && !forms.plurals.has(item[0]) && item.length === 1) && !item.includes('makes')
    // moves us、stitched her：代词只能自己成一项；a skirt that drifted：that 只能在项首。
    && !(item.length > 1 && (item.some(word => PRONOUNS.has(word)) || item.at(-1) === 'her' || item.lastIndexOf('that') > 0))
    && item.every((word, j) => (word === 'of' ? j > 0 : !NOT_IN_OBJECT.has(word))
      && !(((forms.inflected.has(word) && !ALSO_ADJECTIVE.has(word)) || /[a-z]{3}ed$/u.test(word)) && !DETERMINERS.has(item[j - 1]))))
}

// ——超过三个词的宾语（BUB-715）——
// get a couple of chapters in：前面是「一些」这类量词的，去掉量词再数词数。返回量词占几个词。
export const quantityOf = object => {
  const prefix = [['a', 'couple', 'of'], ['the', 'rest', 'of'], ['a', 'number', 'of'], ['a', 'pair', 'of'], ['a', 'piece', 'of'], ...QUANTITY_OF].find(words => words.every((word, i) => object[i] === word))
  return prefix && object.length > prefix.length ? prefix.length : 0
}
// take the size of the room into account、keep the three most common pests in check：后面还有两个以上固定词的短语，碰巧凑成的可能很小，
// 宾语放到 MAX_LONG_OBJECT 个词。要以限定词开头，里面只许有 of 一种介词，不许有代词、助动词，也不许有明显的谓语。
export const MAX_LONG_OBJECT = 8
export const longObject = (object, forms) => (DETERMINERS.has(object[0]) || /['’]s$/u.test(object[0])) && !UNFINISHED.has(object.at(-1)) && object.at(-1) !== 'of'
  && object.every((word, i) => word === 'of' ? i > 1 : !NOT_IN_OBJECT.has(word) && !(PRONOUNS.has(word) && !(word === 'people' || word === 'things'))
    && !(i > 0 && forms.sForms.has(word) && !forms.plurals.has(word)))
// ——动词和小品词之间夹一个宾格代词（check you in、hurry her up、pack it all in，BUB-715）——
// 只管词条没登记宾语空位的「动词＋小品词」。名词作宾语分不开（the sign up、keep the kids up），代词分得开。
// in、on、over 这些后面又接名词短语的是普通介词（put it in a drawer、carry me on her back）；out of、away from 是字面的「弄出去」。
// 及物以后意思不同的（keep up 跟上 / keep me up 让我睡不着）标 pattern.noObject 并写明原因。
const OBJECT_FORMS = words('me you him her it us them')
const FLOATING = words('all both')
const FREE_PARTICLES = words('up out away back together apart around')
const TAKES_OBJECT_PARTICLES = words('up out away back together apart around in on off over down through by along aside forward')
export const takesPronoun = pattern => pattern.length === 2 && pattern.every(token => typeof token === 'string') && TAKES_OBJECT_PARTICLES.has(pattern[1])
export const pronounLength = (items, at) => OBJECT_FORMS.has(items[at]?.word) ? (FLOATING.has(items[at + 1]?.word) ? 2 : 1) : 0
export function pronounFits(items, fixed) {
  const particle = items[fixed.at(-1)].word
  const next = items[fixed.at(-1) + 1]?.word
  if ((particle === 'out' && next === 'of') || (particle === 'away' && next === 'from')) return false
  if (next === 'what' || next === 'which' || next === 'whatever') return false // join you in what you're doing
  // push it up the hill：后面是「限定词＋地点」的是普通介词；wake me up the next morning 不是。
  const amount = (next === 'a' || next === 'an') && ['bit', 'little', 'while', 'lot'].includes(items[fixed.at(-1) + 2]?.word) // hurry him up a bit
  if (!amount && (particle === 'up' || particle === 'around') && (DEFINITE.has(next) || next === 'a' || next === 'an') && ![items[fixed.at(-1) + 2], items[fixed.at(-1) + 3]].some(item => WHEN.has(item?.word) || TIME_WORD.has(item?.word))) return false
  if (FREE_PARTICLES.has(particle)) return true
  // break it in two、put it in three boxes：数词也算接了宾语。
  return !CONTEXT_CLASSES[':object'](next) && !DETERMINERS.has(next) && !COUNT_WORD.has(next) && !CONTEXT_CLASSES[':num'](next)
}
// ——表示差多少的说法（running five minutes late、fall 2,000 steps short、a little late，BUB-715）。返回占几个词——
export function measureLengths(items, at) {
  const word = i => items[at + i]?.word
  if (word(0) === 'a' && (word(1) === 'little' || word(1) === 'bit')) return word(1) === 'little' && word(2) === 'bit' ? [3] : [2]
  let length = 0
  if (word(0) === 'half' && (word(1) === 'an' || word(1) === 'a')) length = 2
  else if (/^\p{N}/u.test(word(0) ?? '')) { length = 1; while (word(length) === ',' && /^\p{N}{3}$/u.test(word(length + 1) ?? '')) length += 2 }
  else if (/^(?:a|an|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty|fifty|several|few)$/u.test(word(0) ?? '')) length = 1
  return length && /^[a-z]+$/u.test(word(length) ?? '') ? [length + 1] : []
}

const TAKES_BARE_VERB = words('do does did let lets letting make makes made making help helps helped helping see sees saw seen seeing hear hears heard hearing watch watches watched watching')
const BARE_OWNER = words('my your his our their its')
const WHOLE_OBJECT = words('me him it them us')
const PERIOD = words('time years year months month weeks week days day decades decade centuries century summer winter weekend holidays course past last next')
const ALONG_PLACE = words('up down over along across through around round')
const NOT_VERB_LAST = words('close closer back together right straight all both')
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
  const quantity = quantityOf(object)
  if (quantity) object.splice(0, quantity)
  // take the strength of the wind into account：longObject 已经看过，of 前后各是一个名词短语，后面只看最后一段。
  if (fixed.length - at > 1 && object.length > 3 && object.includes('of') && longObject(object, forms)) object.splice(0, object.lastIndexOf('of') + 1)
  // Saturday and Sunday、my team, coach and fans：并列的宾语过了 coordinatedObject，后面只看最后一项（开头的词 start 还是整个宾语的）。
  const [start] = object
  if (object.some(word => COORDINATOR.has(word))) {
    if (!coordinatedObject(object, forms)) return false
    object.splice(0, object.findLastIndex(word => COORDINATOR.has(word)) + 1)
  }
  // let me check you in、give it 3 stars out、opening windows opened me up：宾格代词自己就是整个宾语，前后还有实词就不是夹着的宾语（BUB-600）；brings it rushing back 算。
  if (object.length > 1 && object.some(word => WHOLE_OBJECT.has(word)) && !object.every((word, i) => WHOLE_OBJECT.has(word) || (i > 0 && (NOT_VERB_LAST.has(word) || isAdverb(word) || word === 'each' || (last === 'back' && forms.participles.has(word)))))) return false
  // improvements over time、change over the years、looking all over：over 是「在……期间」「到处」；3 stars out of four 是比例。
  const [then, later] = items.slice(fixed.at(-1) + 2, fixed.at(-1) + 4).map(item => item.word)
  if (last === 'over' && (object.at(-1) === 'all' || next === 'time' || (DETERMINERS.has(next) && [then, later].some(word => PERIOD.has(word))))) return false
  if (last === 'out' && next === 'of' && (CONTEXT_CLASSES[':num'](then) || COUNT_WORD.has(then))) return false
  if (object.at(-1) === 'way') return false // found a way | out：way out 是名词
  // even | opt | out：夹着的只有一个不兼名词的动词原形；be stored | flows | away：被动后面又来一个谓语；turned | his | back：back 是名词（BUB-600）。
  const nounToo = word => [`${word}s`, `${word}es`, `${word?.slice(0, -1)}ies`].some(form => forms.plurals.has(form))
  if (object.length === 1 && forms.verbs.has(object[0]) && !IRREGULAR_PLURALS.has(object[0]) && !nounToo(object[0]) && !NOT_VERB_LAST.has(object[0]) && !isAdverb(object[0])) return false
  if (object.length === 1 && forms.sForms.has(object[0]) && !forms.participles.has(first) && /^(?:be|been|being|is|are|was|were)$/u.test(items[fixed[0] - 1]?.word)) return false
  if (last === 'back' && object.length === 1 && (BARE_OWNER.has(object[0]) || (object[0] === 'her' && next === 'on' && first.startsWith('turn')))) return false
  if (object.some(word => NOT_IN_OBJECT.has(word)) || UNFINISHED.has(object.at(-1))) return false
  // let it dig in、serving me looked up、think you're cut out、let the notes settle in：宾语后面还有一个动词，小品词归它（BUB-600）。
  if (object.some(word => /['’](?:re|m|ll|ve|d)$/u.test(word))) return false
  const verbAfter = word => forms.verbs.has(word) || (forms.inflected.has(word) && !ALSO_ADJECTIVE.has(word))
  if (object.length > 1 && !NOT_VERB_LAST.has(object.at(-1)) && !forms.participles.has(object.at(-1)) && verbAfter(object.at(-1)) && (OBJECT_PRONOUN.has(object.at(-2)) || (forms.sForms.has(object.at(-2)) && !NOT_PLURAL.has(object.at(-2))))) return false
  // does the woman get up、When did Tom end up、made the team stand out：前面是单数名词或人名也一样。首词是助动词、使役动词的，后面那个词
  // 兼名词（end、stand）也算；别的首词只认不兼名词的（turn the water supply off 的 supply 是名词）。
  const noun = word => [`${word}s`, `${word}es`, `${word?.slice(0, -1)}ies`].some(form => forms.plurals.has(form))
  if (PARTICLES.has(last) && object.length > 1 && verbAfter(object.at(-1)) && !NOT_VERB_LAST.has(object.at(-1)) && !forms.participles.has(object.at(-1))
    && (noun(object.at(-2)) || items[fixed[at] - 2].capital) && !DETERMINERS.has(object.at(-2))
    && (TAKES_BARE_VERB.has(first) || !noun(object.at(-1)))) return false
  if (/^help/u.test(first) && forms.verbs.has(object.at(-1)) && !DETERMINERS.has(object.at(-2))) return false // helped sort out
  if (object.length > 0 && forms.participles.has(object[0])) return false // started | taking the wheel | off
  if (BEFORE_NOUN.has(items[fixed[0] - 1]?.word)) return false
  // tears、hands、works 也是名词复数：后面要有限定词、代词，或者又是一个复数名词（takes days off），才当动词。
  // 前面是 what、it 这类主语时（what sets humans apart）也是动词。
  if (forms.plurals.has(first) && !SUBJECT.has(items[fixed[0] - 1]?.word) && !DETERMINERS.has(start) && !PRONOUNS.has(start)
    && !/['’]s$/u.test(start) && !forms.sForms.has(object.at(-1))) return false
  // call you in the afternoon、in a week 的 in 是介词；put it on this morning 不是。
  const timeNext = DETERMINERS.has(next) && !ARTICLE_OR_OWNER.has(next) && TIME_WORD.has(items[fixed.at(-1) + 2]?.word) // put it on this morning
  // let me in on the secret：小品词后面还跟着介词的，介词本来就归这个短语。
  if (fixed[at] === fixed.at(-1) && PREPOSITION_TOO.has(last) && next && !timeNext && /^[\p{L}\p{N}_]/u.test(next) && !NOT_IN_OBJECT.has(next) && !AFTER_PARTICLE.has(next)) return false
  // take a boat trip down the river、take cable cars up the mountain：up、down 后面接 the、my 这类，是介词。
  // 宾语是代词（wake me up this Friday）、the 后面是时间或 way（the next morning、the way you heard it）的不算。
  // that 后面是主格代词的是定语从句（write the number down that he gave you）。
  const [, second, third] = items.slice(fixed.at(-1) + 1, fixed.at(-1) + 4).map(item => item.word)
  const notPlace = WHEN.has(second) || TIME_WORD.has(second) || TIME_WORD.has(third) || third === 'day' || (next === 'that' && SUBJECT_PRONOUN.has(second))
  // take it up the river、bring it down the stairs：后面是「限定词＋地点」，不管宾语是什么，都是普通介词。
  if (ALONG_PLACE.has(last) && placeAfter(items, fixed.at(-1) + 1, forms)) return false
  if ((last === 'up' || last === 'down') && !PRONOUNS.has(object[0]) && !['her', 'this', 'that'].includes(object.join(' ')) && DEFINITE.has(next) && !notPlace) return false
  return true
}

// ——动词和固定名词之间夹修饰词（play an increasingly important role、made a lot of sense）——
// 词条标 pattern.modifiers = 那个固定名词（或副词，fall far short）。空位 { slot: 'modifiers', article }：article 是词条里名词前的
// 冠词，没有就是 null（pay attention），有 pattern.swaps 的是 'any'（put pressure on、put a burden on：可换的名词有的带冠词、有的不带）；plural 表示这个 pattern 用的是名词复数（made better decisions）。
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
  if (prefix) return slot.article === null || slot.article === 'any'
  // had taken a good look：是完成时的 take，不是 have a look。
  if (verb === 'have' && middle.some(word => verbForms.has(word))) return false
  if (slot.article === 'any') return true
  // carry the weight、taking the part：本来没有冠词的，只多一个限定词是另一个意思。
  const ownerOrArticle = word => ARTICLE_OR_OWNER.has(word) || /['’]s$/u.test(word)
  if (slot.article === null) return !(middle.length === 1 && ARTICLE_OR_OWNER.has(middle[0]))
  // 单数可数名词前总有限定词：had taken | a good look 的 taken、go | terribly wrong 这类开头不是限定词的不算。
  return Boolean(slot.plural) || DETERMINERS.has(middle[0]) || MORE_DETERMINERS.has(middle[0]) || ownerOrArticle(middle[0])
    || (middle.length > 1 && ownerOrArticle(middle[1]))
}

// 单词自己的名词复数形态（tears、abandons）；动词的过去式也带 plural 标签（took、picked），所以还要以 s 结尾。宾语里、首词上都要看，进单词的匹配键（matchKeysSteps 的 plural）。
// gerund：从动词分出来的 -ing 名词的复数（clearings、openings，BUB-789）不算：the opening up of 里的 opening 还是动词。
export const pluralFormsOf = entry => [...new Set((entry.forms ?? []).filter(({ form, tags = [] }) => tags.includes('plural') && !tags.includes('gerund') && /s$/iu.test(form)).map(({ form }) => form))].sort()
// 有 -ing 变形的词头当动词看。它进单词自己的匹配键（matchKeysSteps 的 verb），变了，含这个词头的卷重配。
export const isVerbEntry = entry => (entry.forms ?? []).some(({ form }) => /[a-z]ing$/iu.test(form))
const IRREGULAR_PLURALS = words('men women children people feet teeth mice geese lives wives media data criteria phenomena')

// 句首或疑问词后面的倒装：主语可以是不带 the 的名词短语（Aren't goals supposed to、Where are first aid workers supposed to，BUB-715）。
// at 是 be 后面那个词的下标，返回主语可能的结尾。
export function clauseSubject(items, at) {
  const be = items[at - 1]
  if (!(BE.has(be.word) || /^(?:is|are|was|were)n['’]t$/u.test(be.word))) return []
  const asked = QUESTION_WORD.has(items[at - 2]?.word) && CONTEXT_CLASSES[':edge'](items[at - 3]?.word)
  if (at > 1 && !be.capital && !asked) return []
  // 主格代词自己就是整个主语，后面至多一个副词（Are you almost done with；Are you going out for 不算）。
  if (SUBJECT_PRONOUN.has(items[at]?.word)) return isAdverb(items[at + 1]?.word) || items[at + 1]?.word === 'almost' ? [at + 1, at + 2] : [at + 1]
  const ends = []
  for (let i = at; i < at + 5 && /^\p{L}/u.test(items[i]?.word ?? '') && !NOT_IN_OBJECT.has(items[i].word) && !/[a-z]ing$/u.test(items[i].word); i++) ends.push(i + 1)
  return ends
}

// ——前后文条件（BUB-568）——
// 有些短语只看这几个词分不出来：kind of（有点）和 what kind of、for all（尽管）和 for all ages、I see（明白了）和 I see plastic。
// 词条写 pattern.contexts = [条件, …]，满足其中一条才算。一条里写了的都要满足：
//   is / notIs 首词是（不是）其中之一；before / after 前、后一个词是其中之一，notBefore / notAfter 不是其中任何一个；
//   inside / notInside 首尾两词之间有（没有）其中之一（inside 连固定词也看：narrow the gap 的 the；notInside 只看空位里的词，one's 填进去的 his、own 也算）；sentence 这一句里有其中之一，notSentence 没有；near / notNear 后面四个词里有（没有）；
//   earlier 前一个词再往前四个词里有其中之一，碰到标点就停（In life there are 的 in）；notLast 紧挨着末词的不是其中之一（so much of that 的 of）；
//   subject 前面当主语的那个词是其中之一（跳过副词、助动词；in the country 这种介词短语也跳过，接着往前找）；
//   next 紧跟着的几个词是其中一串（'the next day'、'more than'，逐词对），notNext 不是其中任何一串。
// 词表里除了照写的词，还可以写这些类：
const CONTEXT_CLASSES = {
  ':edge': word => word === undefined || (/^[^\p{L}\p{N}\0$£€-]/u.test(word)), // 句首句尾、标点（完形的 __37__ 也按标点算，语法填空的空不算）
  ':det': word => DETERMINERS.has(word) || /['’]s$/u.test(word ?? '') && !CONTRACTED_BE.has(word),
  ':be': word => BE.has(word) || CONTRACTED_BE.has(word) || /['’](?:re|m)$/u.test(word ?? ''),
  ':ly': word => /[a-z]{2}ly$/u.test(word ?? ''),
  ':num': word => /^[\p{N}$£€]/u.test(word ?? '') || HYPHEN_NUMBER.test(word ?? ''), // 也认 three-quarters、twenty-five
  // 后面又起一个名词短语：这个短语的最后一个词其实是介词或形容词（walk in the woods、in public places）。
  // 数词、this、makes 这类动词（speaking in public makes me nervous）不算。
  ':object': word => /^[\p{L}\p{N}_]/u.test(word ?? '') && !NOT_A_NOUN_AFTER.has(word) && !NOT_IN_OBJECT.has(word) && !AFTER_PARTICLE.has(word),
}
const COUNT_WORD = words('one two three four five six seven eight nine ten twenty hundred')
const HYPHEN_NUMBER = /^(?:one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)-(?:one|two|three|four|five|six|seven|eight|nine|half|halves|thirds?|quarters?|fifths?|sixths?|tenths?)$/u
const NOT_PLURAL = words('his its is was has does this us always as less yes perhaps sometimes gives makes takes needs gets means')
const DEMONSTRATIVE_AFTER = words('of in on at to for with by from about after')
const NOT_A_NOUN_AFTER = words('that this two three four five six seven eight nine ten once twice makes helps gives means takes')
export const CONTEXT_CLASS_NAMES = [...Object.keys(CONTEXT_CLASSES), ':verb', ':ing', ':name', ':plural', ':place', ':thing']
// :place（只用在 after / notAfter）：后面是「限定词 ＋ 最多两个词 ＋ 地点名词」，on、in、by、at 是普通介词（feeding on the ground、
// played at the park）；地点词只是修饰后面名词的（take on a building project）不算。要有限定词：feed on trees、work on campus life 不算；land、grass 不在里面（live on the land、feed on the grass 是真短语）。
const PLACE_NOUN = words('ground floor beach sand street streets road river lake sea ocean mountain mountains hill hills forest woods park garden yard field fields '
  + 'farm house room kitchen bathroom bed sofa couch chair table desk bench window door wall walls roof stage island islands city town village countryside '
  + 'track pipe campus classroom school library museum hospital hotel restaurant shop store office building train bus plane car boat ship station airport platform '
  + 'hallway corridor lobby shelter studio pool cage wheel water basket stairs steps corner sidewalk pavement path trail tree branch branches ice snow face head shoulder shoulders knees surface')
const placeAfter = (items, at, forms) => {
  if (!DETERMINERS.has(items[at]?.word)) return false
  const noun = word => !NOT_IN_OBJECT.has(word) && (forms.plurals.has(word) || forms.plurals.has(`${word}s`))
  for (let i = at + 1; i <= at + 3; i++) {
    const word = items[i]?.word
    // a building project、the school bully：地点词后面还有名词，它只是修饰语，接着往后看。
    if (PLACE_NOUN.has(word) && !noun(items[i + 1]?.word)) return true
    if (!/^[\p{L}]/u.test(word ?? '') || NOT_IN_OBJECT.has(word)) return false
  }
  return false
}
// :thing（只用在 notAfter）：后面最多三个词里收尾的是可数名词单数，中间可以夹形容词、名词（a little robot、a little red book、
// a little local café 是「小小的」）。不可数的（a little extra time、a little background music）和形容词（a little dark）不算。
const MASS_NOUN = words('bit time help patience practice effort water work rest sleep exercise research energy pressure support care thought confidence faith '
  + 'creativity curiosity imagination humor humour magic peace harmony silence quiet noise rain sun sunshine light air wind snow ice heat warmth shade dust dirt sand soil '
  + 'milk tea coffee juice wine beer soup sauce sugar salt pepper oil butter cheese cream bread rice flour corn honey fruit meat garlic ginger vinegar yogurt chocolate food melon watermelon cabbage lettuce onion lemon '
  + 'money cash luck love joy hope fun comfort courage kindness respect trust pride fear anger stress pain sadness doubt danger risk trouble interest attention sympathy empathy '
  + 'knowledge information advice guidance evidence experience education training homework housework progress history science art math music culture language english chinese french '
  + 'space room freedom independence privacy discipline control power strength speed balance flexibility variety variation movement activity planning traffic competition cooperation communication '
  + 'conversation encouragement inspiration motivation determination persistence preparation explanation background context sense mystery adventure excitement tension resistance influence '
  + 'chaos embarrassment intention regret relief satisfaction gratitude honesty wisdom hesitation disappointment confusion frustration understanding reflection repetition recognition '
  + 'paint ink glue paper cloth hair makeup blood sweat medicine business shopping reading writing cooking gardening walking running '
  + 'sunlight daylight moonlight starlight color colour success distance detail change wealth thinking life development growth depth weight beauty talent '
  + 'potential anxiety pollution security analysis concentration literature literacy poetry fiction drama technology equipment electricity steam smoke fog '
  + 'mist moisture shelter protection treatment therapy medication maintenance repair improvement innovation reality truth identity emotion passion '
  + 'enthusiasm laughter friendship leadership responsibility commitment collaboration teamwork involvement participation interaction integration '
  + 'assistance aid charity funding income profit credit debt currency convenience pleasure amusement entertainment happiness loneliness boredom fatigue '
  + 'discomfort suffering grief sorrow shame guilt jealousy envy rage panic awe disbelief despair suspicion resentment nostalgia friction force volume '
  + 'height width length pace rhythm melody speech vocabulary grammar pronunciation fluency spelling handwriting drawing painting planting cleaning baking '
  + 'dancing singing swimming driving teaching feedback praise criticism approval permission insight logic reason instinct vision judgment judgement '
  + 'discretion caution mercy grace charm style taste flavour flavor spice scent perfume texture contrast privilege authority liberty justice equality '
  + 'diversity complexity uncertainty ambiguity mastery competence expertise frost rainfall snowfall seawater rainwater mud clay gravel rubber plastic wood '
  + 'bamboo leather wool cotton silk fabric steel iron copper metal glass wax powder soap shampoo sunscreen fuel petrol gas oxygen carbon mineral protein '
  + 'fiber fibre fat starch calcium vitamin seafood beef pork ham pasta porridge popcorn jam jelly syrup lemonade alcohol tomato coriander celery spinach '
  + 'pumpkin seaweed greenery grass moss hay fertilizer fertiliser leisure relaxation recreation meditation yoga coaching tutoring mentoring talking luxury '
  + 'mess clutter waste trash rubbish garbage stuff furniture luggage baggage clothing jewelry jewellery overlap disagreement misunderstanding opposition '
  + 'violence cruelty damage harm loss publicity fame dignity honor honour loyalty integrity virtue courtesy politeness sincerity generosity bravery '
  + 'resilience self-control self-confidence self-discipline self-care common-sense nutrition hygiene healing recovery stimulation')
const NOT_THING = words('more less better worse later earlier further farther like over under past above below out off too so as way back down up ahead behind outside inside around '
  + 'right wrong left high low deep close near far fast slow early late dark light cold hot warm cool wet dry damp hard soft loose tight tense flat sharp dull blind mad sad silly stupid crazy '
  + 'short long tall small big large thin thick fat sweet sour bitter salty sticky crisp quiet calm lazy tired sick sore hurt upset lost odd strange weird funny shy nervous anxious afraid '
  + 'red blue green yellow orange pink purple brown black white grey gray silver gold blonde pale faint dim bright clean dirty messy rough smooth plain empty hollow shallow swift '
  + 'romantic emotional personal formal technical conservative passive defensive offensive creative positive negative sentimental sceptical skeptical critical sensitive familiar particular special unique '
  + 'slight weak strong firm stable alert absent absurd ambitious optimistic pessimistic daily extra free local individual fancy sound brief mean kind fine ill well good bad old young new modern '
  + 'annoyed content dependent independent antique bilingual exotic vocal overweight overhead overtime')
const CONTENT_STOP = words('each next another other both all half two three four five six seven eight nine ten every last more')
function thingAfter(items, at, forms) {
  let thing = false
  for (let i = at; i < at + 4; i++) {
    const word = items[i]?.word
    if (!/^\p{L}/u.test(word ?? '') || NOT_IN_OBJECT.has(word) || AFTER_PARTICLE.has(word) || DETERMINERS.has(word) || (CONTENT_STOP.has(word) && i > at)) break
    if (NOT_THING.has(word)) continue
    // help matters、effort yields：已经有名词了，后面带 s、ed、ing 的是动词。
    if (forms.sForms.has(word) || forms.inflected.has(word) || forms.participles.has(word)) { if (thing || MASS_NOUN.has(items[i - 1]?.word)) break; continue }
    if (MASS_NOUN.has(word)) thing = false
    else if (hasPlural(word, forms.plurals) || forms.plurals.has(`${word.slice(0, -1)}ies`)) thing = true
  }
  return thing
}
const BE = words('be is are was were been being am')
const CONTRACTED_BE = words("it's that's he's she's there's what's who's here's everything's everyone's something's one's let's")
const ADVERBS = words('also now still not always already often just only even quite very so really never once all both too more right much long then '
  + 'today currently perhaps later')
export const isAdverb = word => ADVERBS.has(word) || CONTEXT_CLASSES[':ly'](word)
const QUESTION_WORD = words('what which how why when where who') // 句首大写，不是人名
const listed = (list, item, forms) => list.some(name => name === ':place' || name === ':thing' ? false : name === ':verb' ? forms.verbs.has(item?.word) : name === ':ing' ? forms.participles.has(item?.word)
  : name === ':plural' ? forms.sForms.has(item?.word) && !NOT_PLURAL.has(item.word) : name === ':det' && item?.relative ? false : name === ':name' ? Boolean(item?.capital) && !QUESTION_WORD.has(item.word) : name.startsWith(':') ? CONTEXT_CLASSES[name](item?.word) : name === item?.word)

// at 前面最多四个词，从近到远，到标点为止。完形的空（_ _ 45 _ _）算一个词，跨过去接着看（done __45__ work on eye care）。
function earlierWords(items, at) {
  const found = []
  const blank = i => { let start = i; while (items[start]?.word === '_' || (/^\d+$/u.test(items[start]?.word ?? '') && items[start - 1]?.word === '_')) start--; return start }
  if (items[at] && blank(at) === at && !/^[\p{L}\p{N}]/u.test(items[at].word)) return found // When that's done, work on the next step
  let i = blank(at) < at ? blank(at) : at - 1
  for (let gone = 0; gone < 4 && i >= 0; gone++) {
    const start = blank(i)
    if (start < i) { i = start; continue }
    if (!/^[\p{L}\p{N}]/u.test(items[i].word)) break
    found.push(items[i--])
  }
  return found
}

// 短语前面当主语的那个词：The country has finally turned a corner → country；A truck in the country turned → truck；the team bus → bus。
const AUXILIARY = words('has have had is are was were be been will would can could may might must should to seems seem seemed appears appeared just')
const SUBJECT_ASIDE = words('in from across near at on through around for with inside outside behind')
function subjectBefore(items, at) {
  let i = at - 1
  while (i >= 0 && (AUXILIARY.has(items[i].word) || isAdverb(items[i].word))) i--
  for (let hop = 0; hop < 3 && i >= 0; hop++) {
    let j = i - 1
    while (j >= i - 4 && j >= 0 && /^\p{L}/u.test(items[j].word) && !SUBJECT_ASIDE.has(items[j].word) && items[j].word !== 'of') j--
    if (!(j >= i - 4 && SUBJECT_ASIDE.has(items[j]?.word))) break
    i = j - 1
  }
  return items[i]?.word
}

const OWNER = words('my your his her its our their own')
export function contextFits(contexts, items, fixed, forms) {
  // 完形选项整个就是这个短语（grew on、took after）：没有前后文可看，要求后面有词的条件不算它不满足。
  // to 结尾的除外（come to 是「到」还是「逐渐」，正看后面）。
  if (standsAlone(items, fixed) && items.at(-1).word !== 'to') contexts = contexts.map(({ after, next, near, ...rule }) => rule)
  // a place that calls to you：前面的 that 是关系代词，不是限定词。句首和介词后面的（of that work on）才是指示词。
  const lead = index => items[index]?.word === 'that' && !DEMONSTRATIVE_AFTER.has(items[index - 1]?.word) && !/^$|^[.!?“"]/u.test(items[index - 1]?.word ?? '')
    ? { ...items[index], relative: true } : items[index]
  const before = lead(fixed[0] - 1)
  const at = fixed.at(-1) + 1
  // 中间隔一个副词时（came to fully understand、are now used to），隔着看的那个词也算。
  const beforeToo = isAdverb(before?.word) ? lead(fixed[0] - 2) : undefined
  const afterToo = isAdverb(items[at]?.word) ? items[at + 1] : undefined
  const near = (list, item, far) => listed(list, item, forms) || (far !== undefined && listed(list, far, forms))
  const inside = items.slice(fixed[0], fixed.at(-1)).filter((_, i) => !fixed.includes(fixed[0] + i))
  // one's 这个空位填的词记成固定词，不补进来的话 notInside 写了 own 也不生效。
  const filled = items.slice(fixed[0] + 1, fixed.at(-1)).filter((item, i) => !fixed.includes(fixed[0] + 1 + i) || OWNER.has(item.word) || /['’]s$/u.test(item.word))
  return contexts.some(rule => (!rule.is || rule.is.includes(items[fixed[0]].word)) && !rule.notIs?.includes(items[fixed[0]].word)
    && (!rule.before || near(rule.before, before, beforeToo)) && !(rule.notBefore && near(rule.notBefore, before, beforeToo))
    && (!rule.after || near(rule.after, items[at], afterToo) || (rule.after.includes(':place') && placeAfter(items, at, forms)))
    && !(rule.notAfter && (near(rule.notAfter, items[at], afterToo) || (rule.notAfter.includes(':place') && placeAfter(items, at, forms)) || (rule.notAfter.includes(':thing') && thingAfter(items, at, forms))))
    && (!rule.inside || items.slice(fixed[0] + 1, fixed.at(-1)).some(item => listed(rule.inside, item, forms)))
    && !(rule.notInside && filled.some(item => listed(rule.notInside, item, forms)))
    && (!rule.next || rule.next.some(run => run.split(' ').every((word, i) => listed([word], items[at + i], forms))))
    && !rule.notNext?.some(run => run.split(' ').every((word, i) => listed([word], items[at + i], forms)))
    && (!rule.subject || rule.subject.includes(subjectBefore(items, fixed[0])))
    && (!rule.sentence || items.some(item => rule.sentence.includes(item.word)))
    && !(rule.notSentence && items.some(item => rule.notSentence.includes(item.word)))
    && (!rule.near || items.slice(at, at + 4).some(item => listed(rule.near, item, forms)))
    && !(rule.notNear && items.slice(at, at + 4).some(item => listed(rule.notNear, item, forms)))
    && (!rule.earlier || earlierWords(items, fixed[0] - 1).some(item => listed(rule.earlier, item, forms)))
    && !(rule.notEarlier && earlierWords(items, fixed[0] - 1).some(item => listed(rule.notEarlier, item, forms)))
    && !(rule.notLast && inside.length && listed(rule.notLast, inside.at(-1), forms)))
}

// 只看进索引的单词词条：它们的词形一改，指纹就变，含这个词形的卷会重配，所以 sForms、participles 不用另进指纹。
// plurals 取决于标签，标签不进单词的指纹，由 matchKeysSteps 记到用得着它的短语上。
export function phraseSlotForms(entries, fold, indexed) {
  const plurals = new Set()
  const sForms = new Set()
  const participles = new Set()
  const inflected = new Set()
  const verbs = new Set()
  for (const entry of entries.values()) {
    if (entry.kind === 'phrase' || entry.redirectTo || !indexed(entry)) continue
    for (const { form } of entry.forms ?? []) {
      if (/[^s'’]s$/iu.test(form)) sForms.add(fold(form))
      if (/[a-z]ing$/iu.test(form)) participles.add(fold(form))
      if (!/s$/iu.test(form) && fold(form) !== fold(entry.headword) && !IRREGULAR_PLURALS.has(fold(form))) inflected.add(fold(form))
    }
    for (const form of pluralFormsOf(entry)) plurals.add(fold(form))
    if (isVerbEntry(entry)) for (const form of [entry.headword, ...entry.variants ?? []]) verbs.add(fold(form))
  }
  return { plurals, sForms, participles, inflected, verbs }
}
