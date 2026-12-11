// 听写证据句（Spec v2 第三刀）：逐词比对和错因诊断的共用规则，页面和服务器都用这一份，不调 AI。
//
// 比对前先规范化：大小写、标点、弯引号不算；I'm 和 I am、can't 和 can not、15 和 fifteen 算同一个。
// 拼错一两个字母算「拼写小错」，不算没听出来（参考 H5P Dictation 的做法）。
// 漏掉或写错的词分四类：弱读功能词、数字、专名、实词。
// 错因（学生侧）：听写全对还答错 → 同义替换没对上；漏的有超纲词或学生自己点了「不认识」→ 不认识词；
// 其余 → 没听清连读弱读。

export const DICTATION_CAUSES = Object.freeze({
  sound: '没听清连读弱读',
  vocabulary: '不认识词',
  synonym: '没对上同义替换',
})

// 错因说明和设问类型、陷阱说明放在同一张表里（taxonomy.mjs），这里原样转出。
export { DICTATION_CAUSE_HINTS, DICTATION_MODE_HINTS, DICTATION_WORD_KIND_HINTS } from './taxonomy.mjs'

export const DICTATION_WORD_KINDS = Object.freeze({
  function: '弱读功能词',
  number: '数字',
  proper: '专名',
  content: '实词',
})

const FUNCTION_WORDS = new Set(`a an the and or but so nor if as than that because while when then
of to in on at by for from with about into onto over under up down out off through
i me my mine you your yours he him his she her hers it its we us our ours they them their theirs
this these those there here what which who whom whose where how why
am is are was were be been being do does did have has had will would shall should can could may might must
not no yes just also too very some any all each both such own
let`.split(/\s+/))

const NUMBER_WORDS = Object.freeze({
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  hundred: 100, thousand: 1000,
  first: '1st', second: '2nd', third: '3rd', fourth: '4th', fifth: '5th',
})

const CONTRACTIONS = Object.freeze({
  "won't": ['will', 'not'], "can't": ['can', 'not'], cannot: ['can', 'not'], "shan't": ['shall', 'not'],
  "let's": ['let', 'us'], "i'm": ['i', 'am'],
})

// 's 只在这些词后面当 is / has；John's 之类按所有格留在词里。
const S_IS = new Set(['it', 'that', 'what', 'there', 'he', 'she', 'who', 'where', 'here', 'how', 'when', 'why'])

function fold(text) {
  return text.normalize('NFKC').toLowerCase().replace(/[’‘ʼ`]/g, "'")
}

/** 一个词规范化成一到几个比较单位，每个单位可以有几种等价写法。 */
function units(raw) {
  const word = fold(raw).replace(/^'+|'+$/g, '')
  if (!word) return []
  if (CONTRACTIONS[word]) return CONTRACTIONS[word].map(item => [item])
  let match = word.match(/^(\w+)n't$/)
  if (match) return [[match[1]], ['not']]
  match = word.match(/^(\w+)'(re|ve|ll|d|m)$/)
  if (match) {
    const tail = { re: ['are'], ve: ['have'], ll: ['will'], d: ['would', 'had'], m: ['am'] }[match[2]]
    return [[match[1]], tail]
  }
  match = word.match(/^(\w+)'s$/)
  if (match && S_IS.has(match[1])) return [[match[1]], ['is', 'has']]
  const plain = word.replace(/'/g, '')
  // 学生常不打撇号：cant、dont、im、youre 也认。
  if (plain !== word || !word.includes("'")) {
    if (plain === 'im') return [['i'], ['am']]
    if (plain === 'cant') return [['can'], ['not']]
    if (plain === 'wont') return [['will'], ['not']]
    match = plain.match(/^(\w+)s$/)
    if (match && S_IS.has(match[1])) return [[match[1]], ['is', 'has']]
    match = plain.match(/^(do|does|did|is|are|was|were|have|has|had|could|would|should|must|need|might)nt$/)
    if (match) return [[match[1]], ['not']]
    match = plain.match(/^(you|we|they)re$/)
    if (match) return [[match[1]], ['are']]
  }
  // 21–99 的非整十数拆成「几十 + 几」，和 twenty-five 这种拆开的写法一一对上。
  if (/^[2-9][1-9]$/.test(plain)) return [[`${plain[0]}0`], [plain[1]]]
  if (/^\d+(st|nd|rd|th)?$/.test(plain)) return [[plain]]
  if (Object.hasOwn(NUMBER_WORDS, plain)) return [[String(NUMBER_WORDS[plain]), plain]]
  return [[plain]]
}

/** 原句拆成显示用的词（保留原样）和比较单位。连字符、斜杠两边算两个词。 */
export function dictationWords(sentence) {
  const text = String(sentence).normalize('NFKC')
  const pattern = /[\p{L}\p{N}][\p{L}\p{N}'’‘ʼ.]*[\p{L}\p{N}]|[\p{L}\p{N}]/gu
  const matches = [...text.matchAll(pattern)]
  return matches.map((match, index) => {
    const clean = match[0].replace(/\.(?=\D|$)/g, '')
    // 词后面紧跟的标点（逗号、句号、问号）对照时照原样显示，不参与比较。
    const end = match.index + match[0].length
    const next = matches[index + 1]?.index ?? text.length
    const trail = (match[0].slice(clean.length) + text.slice(end, next)).replace(/\s+/g, '')
    // start/end：词在原句里的 UTF-16 下标（听句填词听写单按它对齐连读标注）。
    return { display: clean, trail, index, start: match.index, end: match.index + clean.length, units: units(clean), kind: wordKind(clean, index) }
  })
}

export function wordKind(display, index = 1) {
  const folded = fold(display)
  if (/\d/.test(folded) || Object.hasOwn(NUMBER_WORDS, folded)) return 'number'
  const head = folded.replace(/'.*$/, '')
  if (FUNCTION_WORDS.has(head) || /n't$/.test(folded)) return 'function'
  // 句首大写分不出是不是专名，按实词算；句中大写的才算专名。I 已在功能词里。
  if (index > 0 && /^\p{Lu}/u.test(display)) return 'proper'
  return 'content'
}

function typedUnits(text) {
  const words = String(text).normalize('NFKC').match(/[\p{L}\p{N}][\p{L}\p{N}'’‘ʼ]*/gu) ?? []
  return words.flatMap(word => units(word))
}

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index)
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1))
      previous = current
    }
  }
  return row[b.length]
}

/** 0 = 一样，1 = 拼写小错（短词错 1 个字母，长词错 2 个以内），2 = 不同。 */
function closeness(expected, typed) {
  if (expected.includes(typed)) return 0
  // 数字词按拼写比（fiften 算拼写小错），写成阿拉伯数字的必须一模一样。
  const word = expected.find(item => !/\d/.test(item))
  if (!word || /\d/.test(typed) || word.length < 4) return 2
  return editDistance(word, typed) <= (word.length >= 8 ? 2 : 1) ? 1 : 2
}

/**
 * 整句模式：原句的比较单位和输入逐个对齐（编辑距离，替换、漏写、多写各算 1），
 * 每个原词的结果取它所有单位里最差的那个。
 */
function alignSentence(words, typed) {
  const flat = words.flatMap(word => word.units.map(alternatives => ({ word: word.index, alternatives })))
  const n = flat.length
  const m = typed.length
  const cost = (i, j) => [0, 0.4, 1][closeness(flat[i].alternatives, typed[j][0])]
  const table = Array.from({ length: n + 1 }, () => new Float64Array(m + 1))
  for (let i = 0; i <= n; i += 1) table[i][0] = i
  for (let j = 0; j <= m; j += 1) table[0][j] = j
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      table[i][j] = Math.min(table[i - 1][j] + 1, table[i][j - 1] + 1, table[i - 1][j - 1] + cost(i - 1, j - 1))
    }
  }
  const results = flat.map(() => ({ status: 'missed', typed: null }))
  let extra = 0
  let i = n
  let j = m
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && table[i][j] === table[i - 1][j - 1] + cost(i - 1, j - 1)) {
      const level = closeness(flat[i - 1].alternatives, typed[j - 1][0])
      results[i - 1] = { status: ['ok', 'spelling', 'wrong'][level], typed: typed[j - 1][0] }
      i -= 1
      j -= 1
    } else if (i > 0 && table[i][j] === table[i - 1][j] + 1) {
      i -= 1
    } else {
      extra += 1
      j -= 1
    }
  }
  const rank = { ok: 0, spelling: 1, wrong: 2, missed: 3 }
  const byWord = new Map()
  flat.forEach((unit, index) => {
    const result = results[index]
    const previous = byWord.get(unit.word)
    if (!previous) byWord.set(unit.word, { ...result, typed: result.typed })
    else {
      if (rank[result.status] > rank[previous.status]) previous.status = result.status
      if (result.typed) previous.typed = previous.typed ? `${previous.typed} ${result.typed}` : result.typed
    }
  })
  return { byWord, extra }
}

/** 挖空模式挖哪几个词：数字、专名、长实词优先，按句长挖 2–4 个；功能词不挖。 */
export function dictationBlanks(sentence) {
  const words = dictationWords(sentence)
  const score = word => ({ number: 4, proper: 3, content: word.display.length >= 5 ? 2 : 1, function: 0 })[word.kind]
  // 整句都是功能词（Yes. / Not at all.）时，就挖功能词。
  const candidates = words.some(word => score(word) > 0) ? words.filter(word => score(word) > 0) : words
  const count = Math.min(candidates.length, Math.max(2, Math.min(4, Math.round(words.length / 5))))
  return candidates
    .map(word => ({ word, score: score(word) + word.display.length / 100 }))
    .sort((a, b) => b.score - a.score || a.word.index - b.word.index)
    .slice(0, count)
    .map(item => item.word.index)
    .sort((a, b) => a - b)
}

/**
 * 比对一次听写。mode = 'sentence' 时 input 是整句字符串；mode = 'blanks' 时 input 是 { 词序号: 填的词 }。
 * 返回每个原词的结果（ok / spelling / wrong / missed / given）和没听出来的词。
 */
export function compareDictation(sentence, mode, input) {
  const words = dictationWords(sentence)
  let byWord
  let extra = 0
  if (mode === 'blanks') {
    const blanks = new Set(dictationBlanks(sentence))
    byWord = new Map(words.map(word => {
      if (!blanks.has(word.index)) return [word.index, { status: 'given', typed: null }]
      const typed = typedUnits(input?.[word.index] ?? '')
      if (!typed.length) return [word.index, { status: 'missed', typed: null }]
      const aligned = alignSentence([{ ...word, index: 0 }], typed)
      return [word.index, aligned.byWord.get(0)]
    }))
  } else {
    ({ byWord, extra } = alignSentence(words, typedUnits(input)))
  }
  const results = words.map(word => ({ display: word.display, trail: word.trail, kind: word.kind, ...byWord.get(word.index) }))
  const asked = results.filter(word => word.status !== 'given')
  const missed = asked.filter(word => word.status === 'missed' || word.status === 'wrong')
    .map(word => ({ word: word.display, kind: word.kind }))
  return {
    words: results,
    missed,
    asked: asked.length,
    correct: asked.filter(word => word.status === 'ok' || word.status === 'spelling').length,
    extra,
  }
}

/** 常见词形还原成词表里的词头（只做规则：-s/-es/-ies、-ed/-ied、-ing、-er/-est）。 */
export function lemmaCandidates(word) {
  const w = fold(word).replace(/'s$/, '').replace(/'/g, '')
  const out = new Set([w])
  const add = value => { if (value.length >= 2) out.add(value) }
  if (w.endsWith('ies')) add(`${w.slice(0, -3)}y`)
  if (w.endsWith('es')) add(w.slice(0, -2))
  if (w.endsWith('s')) add(w.slice(0, -1))
  if (w.endsWith('ied')) add(`${w.slice(0, -3)}y`)
  if (w.endsWith('ed')) { add(w.slice(0, -2)); add(w.slice(0, -1)) }
  if (/(\w)\1ed$/.test(w)) add(w.slice(0, -3))
  if (w.endsWith('ing')) { add(w.slice(0, -3)); add(`${w.slice(0, -3)}e`) }
  if (/(\w)\1ing$/.test(w)) add(w.slice(0, -4))
  for (const suffix of ['er', 'est']) {
    if (w.endsWith(suffix)) { add(w.slice(0, -suffix.length)); add(`${w.slice(0, -suffix.length)}e`) }
  }
  if (w.endsWith('ier')) add(`${w.slice(0, -3)}y`)
  if (w.endsWith('iest')) add(`${w.slice(0, -4)}y`)
  if (w.endsWith('ly')) add(w.slice(0, -2))
  return [...out]
}

/**
 * 错因：missed 是没听出来的词（compareDictation 的结果），unknown 是学生点了「不认识」的词，
 * isKnown(word) 判断一个实词在不在高考词表里（服务器传入）。
 */
export function dictationCause({ missed, unknown = [], isKnown = () => true }) {
  if (!missed.length) return 'synonym'
  if (unknown.length) return 'vocabulary'
  if (missed.some(item => item.kind === 'content' && !lemmaCandidates(item.word).some(isKnown))) return 'vocabulary'
  return 'sound'
}
