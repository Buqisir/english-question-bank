// 不在任何獭獭词条里的词（stray）归类：是课标词的缩写/所有格、屈折、派生、合成，还是真超纲。
// 课标附录 2 词汇表（3100 词，獭獭词条的 lists 3000/3100 标记就是它）说明第 6 条：不列可根据构词法推导出的名词、形容词、副词。所以 physical、amazed、
// wildlife 不在表里也不算超纲；只有 offList 才是本卷「超纲词」。超纲词条的 entryId 是 'x:<lemma>'。
// 2026-12-10 线程「提速判义并收录超纲词」。词形表来自 ECDICT（MIT），见 data/ecdict-lemmas.json。
//
// createStrayClassifier({ known, lemmas }) → classify(fold) → { kind, lemma, base, entryId, coverage, coverageBase }
//   known: Map<小写词形, entryId>，课标单词词条（3000/3100）的词头、变体和标准词形
//   lemmas: { 屈折形: 原形 }（ecdict-lemmas.json 的 lemmas）
//   kind: 'contraction' 缩写或所有格 | 'inflection' 课标词的屈折形 |
//         'derivation' 派生 | 'rootOfListed' 课标只列了派生词的词根（arrange ← arrangement）|
//         'compound' 合成 | 'phraseForm' 短语词条的单词写法（laughingstock、cutting-edge、back-and-forth）| 'offList' 超纲
//   phraseForm 只表示「这个写法有短语词条，可以指过去，不出 x: 词条」（base/entryId 是那条短语），不管算不算超纲。
//   coverage / coverageBase：覆盖归类，去掉短语这层后分类器原来的 kind / base（warm-up 是 compound，laughingstock 是 offList）。
//   算覆盖率、超纲、原形都只看这两个字段；不是 phraseForm 时它们就等于 kind / base。（2026-12-11 规划线程定）
//   base: 能挂到的课标词条 entryId；offList 时为 null。
//   entryId: offList 时为 'x:<lemma>'，否则同 base。专名（人名、地名）这里分不出来，由调用方按大写比例另判。

import { spelledForms } from './spelledForms.mjs'

const CLITIC = /^(.+?)(?:['’](?:s|re|ve|ll|d|m)|n['’]t|s['’])$/u
// 后缀 → 去掉后缀后要试的补尾（'' 表示直接用词干）。按长度从长到短试。
const SUFFIXES = [
  ['ically', ['ic', 'ical']], ['ations', ['', 'e', 'ate']], ['ation', ['', 'e', 'ate']], ['ition', ['', 'e']],
  ['ness', ['']], ['iness', ['y']], ['ment', ['', 'e']], ['ful', ['']], ['iful', ['y']], ['less', ['']],
  ['ship', ['']], ['hood', ['']], ['dom', ['']], ['able', ['', 'e']], ['ible', ['', 'e']], ['ably', ['able', '', 'e']],
  ['ily', ['y']], ['ly', ['', 'le', 'e']], ['ical', ['ics', 'ic', 'y']], ['al', ['', 'e']], ['ity', ['', 'e', 'ious']], ['ility', ['le']], ['th', ['']],
  ['ive', ['', 'e']], ['ous', ['', 'e', 'y']], ['er', ['', 'e', 'y']], ['or', ['', 'e']], ['ist', ['', 'y', 'ism', 'e']],
  ['ism', ['', 'ist', 'ise', 'ize']], ['tion', ['te', 't']], ['sion', ['de', 'd', 'se', 't']], ['ion', ['', 'e']],
  ['ance', ['ant', '', 'e']], ['ence', ['ent', '', 'e']], ['ant', ['', 'e', 'ance', 'ate']], ['ent', ['', 'e', 'ence']],
  ['ize', ['', 'e', 'y']], ['ise', ['', 'e', 'y']], ['ress', ['er', '']], ['ian', ['', 'y', 'e']], ['ative', ['', 'e']], ['ification', ['ify']], ['ication', ['icate', 'y']], ['ency', ['ent']], ['ancy', ['ant']], ['iate', ['']], ['ty', ['']], ['ary', ['', 'e']], ['ify', ['', 'e']], ['age', ['']], ['ic', ['', 'y', 'ics']], ['ish', ['']], ['en', ['', 'e']],
  ['ery', ['']], ['ry', ['']], ['ee', ['', 'e']], ['y', ['', 'e']], ['ed', ['', 'e', 'ing']],
  ['ing', ['', 'e']], ['ward', ['']], ['wards', ['']], ['wise', ['']], ['some', ['']],
].sort((a, b) => b[0].length - a[0].length)
// 两步派生只走这些常见的后缀，免得 restorations → restor → rest 这种连错。
const SECOND_STEP = new Set(['ility', 'ically', 'ification', 'ist', 'ly', 'ness', 'ful', 'less', 'ment', 'ation', 'ion', 'ity', 'al', 'ive', 'ous', 'able', 'ible', 'ize', 'ise', 'ic', 'ical'])
// 不带连字符的合成词只认这些常见的词尾（wildlife、smartphone、textbook），免得 moderate 被拆成 mode + rate。
const COMPOUND_TAILS = new Set(['life', 'phone', 'book', 'light', 'line', 'work', 'side', 'ball', 'room', 'house', 'man', 'men',
  'woman', 'women', 'person', 'people', 'stage', 'proof', 'land', 'way', 'time', 'day', 'place', 'ground', 'water', 'board',
  'shop', 'port', 'yard', 'field', 'boat', 'ship', 'fish', 'bird', 'tree', 'wood', 'fall', 'storm', 'fire', 'star', 'sport',
  'friend', 'mate', 'card', 'bag', 'case', 'store', 'craft', 'paper', 'mark', 'weight', 'self', 'selves', 'thing', 'where',
  'body', 'one', 'ever', 'more', 'out', 'off', 'box', 'chair', 'name', 'set', 'back', 'rise', 'bed', 'born', 'away',
  'point', 'fold', 'cup', 'sick', 'shine', 'flower', 'dream', 'wall', 'school', 'class', 'home', 'town', 'city', 'car', 'bus', 'road', 'walk', 'top', 'cake', 'food', 'web', 'site'])
// 看着像课标词加前后缀或两个课标词拼起来、其实不是的词（按原形写）。抽样发现一个加一个。
const FALSE_SPLITS = new Set(['moderate', 'restrain', 'restraint', 'revenue', 'retreat', 'deprivation', 'transparent',
  'transparency', 'transmission', 'transformative', 'derision', 'deliberation', 'retail', 'resort', 'reside', 'bargain',
  'carpet', 'season', 'install', 'persevere', 'permission', 'portray', 'zoological', 'passionate', 'agent', 'reliance',
  'reliant', 'frantic', 'imperial', 'cohesion', 'microbial', 'biometric', 'invasive', 'insidious', 'irrational', 'nonrational', 'chant', 'ingenious', 'rebellious', 'saltpeter', 'herring', 'penny', 'outlet', 'siren',
  'outage', 'heredity', 'tonic', 'tonal', 'barren', 'earring', 'notion', 'notation', 'kitten', 'winery', 'coherent', 'manic',
  'explanation', 'wed', 'pottery', 'lottery', 'funeral', 'subside', 'tentative', 'excitable', 'excitability', 'predator', 'disposable', 'holistic', 'tyrant'])
// 这些后缀词干太短时多半是巧合（pottery → pot、lottery → lot、forage → for）。
const MIN_STEM = { age: 5, ary: 5, ty: 5, ify: 4, iate: 6, th: 7, ian: 4 }
// 词根加这些后缀正好是课标词，词根就算已知（课标说明第 6 条的反向：表里列了 arrangement，没列 arrange）。
// 只收派生名词、形容词的常见后缀；每条是 [后缀, 词根的变形]：keep 原样，dropE 去尾 e，yToI y 变 i，double 双写尾辅音。
const ROOT_SUFFIXES = ['ment', 'ion', 'ation', 'ition', 'al', 'ance', 'ence', 'ant', 'ent', 'er', 'or', 'ive', 'ee', 'able', 'ible']
// 词根至少 5 个字母，且是 ECDICT 里的动词（词形表里有它的 -ed / -ing 形）：课标不列的多是动词，派生词是名词、形容词。
// 拼得上但意思不相干的（suite → suitable、verse → version、depart → department）列在这里。抽样发现一个加一个。
const FALSE_ROOTS = new Set(['champ', 'quest', 'posit', 'suite', 'literate', 'verse', 'intern', 'forge', 'depart', 'destine',
  'expanse', 'negate', 'sever', 'equipe', 'educe', 'environ', 'vacate', 'equate', 'butch'])
// 词条没有动词词形（只有名词、形容词义）时，-ing/-ed 去掉后缀拼出它的可能是别的词（incoming 不是 income 的屈折，
// clothing 不归 cloth）。这类先看能不能拆成前缀 + 课标词形（incoming → in + coming → come），不能才按屈折挂上；
// 意思明显不同的直接不挂（按原形写，抽样发现一个加一个）。
const FALSE_INFLECTIONS = new Set(['clothing', 'concerted', 'teething', 'idealing'])
const TIGHT_PREFIXES = new Set(['ex', 'in', 'im', 'il', 'ir', 'co', 'de', 'en', 'by'])
const PREFIXES = ['un', 'dis', 'in', 'im', 'il', 'ir', 're', 'non', 'over', 'under', 'mis', 'pre', 'post', 'inter',
  'multi', 'self', 'co', 'anti', 'sub', 'super', 'out', 'up', 'down', 'ex', 'semi', 'mid', 'tele', 'micro', 'bio', 'en', 'eco', 'de', 'trans', 'e-', 'by', 'auto']

// 要拿去拆的原形：ECDICT 有原形就只用原形（revenues 不能按 re + venues 拆）；没有就试去掉 s / es / ies / ed / ing
// （influencers、pedestrianised 这类派生词的屈折形词形表没收），最后才用原词。
// 查词退到超纲词条（server/paper-dictionary/extraEntryCards.mjs）也用这一份还原。
export function plainFormsOf(word, lemmas) {
  if (Object.hasOwn(lemmas, word)) return [lemmas[word]]
  const out = []
  const tries = [[/ies$/u, 'y'], [/ied$/u, 'y'], [/([^s])s$/u, '$1'], [/(?:ss|sh|ch|x)es$/u, m => m.slice(0, -2)],
    [/ed$/u, 'e'], [/ed$/u, ''], [/ing$/u, 'e'], [/ing$/u, '']]
  for (const [pattern, replacement] of tries) {
    if (!pattern.test(word)) continue
    const stem = word.replace(pattern, replacement)
    if (stem.length >= 4 && !out.includes(stem)) out.push(stem)
  }
  return [...out, word]
}

export function createStrayClassifier({ known, lemmas = {} }) {
  // knownWordForms 附带的 entryId → 有没有动词词形（过去式、分词、三单）；没带就不查（老调用方）。
  // 只看「有复数或比较级、却没有动词词形」的词条（income 有 incomes），一个词形都没有的（entitle）不算数据缺。
  const nounOnly = id => Boolean(known.nounOnlyEntries?.has(id))
  // 有 -ed / -ing 形的原形（ECDICT 里的动词）：词根只认这些，butte、orang、forme 这类 ECDICT 生僻词头不认。
  const verbRoots = new Set(Object.entries(lemmas).filter(([form]) => /(?:ed|ing)$/u.test(form)).map(([, lemma]) => lemma))
  const lemmaOf = word => Object.hasOwn(lemmas, word) ? lemmas[word] : word
  const listedBase = word => known.get(word) ?? null
  // 升了词条的派生/合成词（indexTier，BUB-518 12-17）不当「课标只列了派生词」的那个派生词：conception 升了词条，
  // conceive 不因此变成课标词根。
  const curriculumListed = word => { const id = listedBase(word); return id && !known.promotedEntries?.has(id) ? id : null }
  const knownBase = word => listedBase(word) ?? listedBase(lemmaOf(word)) ?? null
  // knownWordForms 附带的短语写法：words 是写成一个词的词形，spaced 是带空格的词头/变体（给连字符写法对照）。
  const phraseWords = known.phraseForms?.words ?? new Map()
  const phraseSpaced = known.phraseForms?.spaced ?? new Map()
  const phraseOf = word => {
    if (listedBase(word)) return null
    if (phraseWords.has(word)) return phraseWords.get(word)
    if (!word.includes('-')) return null
    return phraseSpaced.get(word.replace(/-+/gu, ' ')) ?? phraseWords.get(word.replace(/-+/gu, '')) ?? null
  }

  const Y_SUFFIXES = new Set(['ly', 'ness', 'ful', 'less', 'ment', 'er', 'est', 'ed', 'es', 'ty', 'hood', 'al', 'able', 'ous'])

  function stems(word, suffix, tails) {
    const stem = word.slice(0, -suffix.length)
    if (stem.length < (MIN_STEM[suffix] ?? (suffix === 'able' || suffix === 'y' ? 2 : 3))) return []
    // apology → apologize；短词干不补 y（envise 不能变成 envy）。词干加补尾至少 3 个字母（usable → use）。
    const out = tails.filter(tail => tail !== 'y' || stem.length >= 5 || !/^(?:i[sz]e|er)$/u.test(suffix)).map(tail => stem + tail)
      .filter(candidate => candidate.length >= 3)
    // running → run, controlled → control
    // 双写辅音后面不会是不发音的 e（hopper → hop，不是 hope）。
    if (/([b-df-hj-np-tv-z])\1$/u.test(stem)) out.push(...tails.filter(tail => tail !== 'e' && tail !== 'y').map(tail => stem.slice(0, -1) + tail))
    // happily → happy, business → busy；只在这几个后缀前把 i 还原成 y（envision 不能变成 envy）
    if (stem.endsWith('i') && Y_SUFFIXES.has(suffix)) out.push(stem.slice(0, -1) + 'y')
    return out
  }

  // One derivation step: suffix (with spelling fixes) or prefix, onto a listed word. accept(base) 不同意的
  // 词根接着往下找（interactive 不停在 act，要找到 active）。
  function derive(word, depth = 0, accept = () => true) {
    const take = stem => {
      const hit = knownBase(stem)
      return hit && accept(hit.replace(/^[a-z]:/u, '')) ? hit : null
    }
    for (const [suffix, tails] of SUFFIXES) {
      if (!word.endsWith(suffix) || word.length - suffix.length < 2) continue
      // 先试完所有补尾，再走第二步（restoration → restore，不能 restor → rest）。
      const candidates = stems(word, suffix, tails)
      for (const stem of candidates) {
        const hit = take(stem)
        if (hit) return hit
      }
      if (depth === 0 && SECOND_STEP.has(suffix)) {
        for (const stem of candidates) {
          const deeper = derive(stem, 1, accept)
          if (deeper) return deeper
        }
      }
    }
    for (const prefix of PREFIXES) {
      const rest = word.startsWith(prefix + '-') ? word.slice(prefix.length + 1) : word.startsWith(prefix) ? word.slice(prefix.length) : null
      // 短前缀（ex、in、co…）要剩 6 个字母才拆（exact → act 不算）；三个字母以上的前缀剩 3 个就拆（preset、misuse）；
      // 其余剩 4 个（rewrite、unwise、uphold）。
      // 带连字符的前缀（co-owner、re-admission）总是拆。
      // re + 三个字母的课标词本身（reuse、reset）也拆。
      const need = word[prefix.length] === '-' || (prefix === 're' && rest && knownBase(rest)) ? 3 : prefix === 'en' ? 5
        : TIGHT_PREFIXES.has(prefix) ? 6 : prefix.length >= 3 ? 3 : 4
      if (!rest || rest.length < need || FALSE_SPLITS.has(rest)) continue
      // 去前缀不占步数：unintentionally → intentionally → intentional → intention。
      const hit = take(rest) ?? derive(rest, depth, accept)
      if (hit) return hit
    }
    return null
  }

  const plainForms = word => plainFormsOf(word, lemmas)

  // 连字符合成词的每一段也按 classify 的规矩拆（computer-assisted 不能拆出 as）。
  function partBase(part) {
    for (const form of plainForms(part)) {
      if (listedBase(form)) return listedBase(form)
      if (FALSE_SPLITS.has(form)) return null
      const hit = derive(form, 0, root => rootFits(part, part, root))
      if (hit) return hit
    }
    return null
  }

  function compound(word) {
    const parts = word.split('-').filter(Boolean)
    if (parts.length > 1) {
      const bases = parts.map(part => knownBase(part) ?? partBase(part) ?? compound(part) ?? (/^\d+$/u.test(part) ? 'number' : null))
      // 英语合成词的中心词在最后：counter-reaction 归 reaction，不归 count。
      return bases.every(Boolean) ? bases.findLast(base => base !== 'number') ?? null : null
    }
    for (let at = 3; at <= word.length - 3; at++) {
      // 三个字母的词尾不做词形还原（passionate 不能拆出 ate → eat）。
      const tailWord = word.length - at <= 3 ? word.slice(at) : lemmaOf(word.slice(at))
      // 词尾在常见表里就直接认；否则两半都要 4 个字母以上（timetable、password）。
      if (!COMPOUND_TAILS.has(tailWord) && (tailWord.length < 4 || at < 4)) continue
      const head = knownBase(word.slice(0, at))
      // 词尾可以是 -er 名词（pacemaker → maker → make，zookeeper → keeper）。
      const tail = knownBase(tailWord) ?? (tailWord.length >= 5 && tailWord.endsWith('er') ? derive(tailWord, 1) : null)
      if (head && tail) return tail
    }
    return null
  }

  // 词根和原词长度要相称：四个字母以上的词根要占去掉前缀后的 40%；三个字母的词根只认最规整的拼法
  // （sadness、runners、jobless、icy、midday），pottery → pot、kittens → kit、funeral → fun 不算。
  function rootFits(word, core, root) {
    if (root.length >= 4) return root.length * 5 >= core.length * 2
    const stem = `(?:${root}|${root.replace(/e$/u, '')}|${root}${root.at(-1)})`
    const regular = new RegExp(`^(?:${PREFIXES.join('|')})?-?${stem}(?:ness|ly|ful|fully|less|lessly|lessness|er|ers|est|iest|y|ish|hood|ship|ment|ments|able|ably|ily|iness|ed|en|ing|ings|s|es|ies|ied|ity|ous|dom)?$`, 'u')
    return regular.test(word)
  }

  // 词根 + 后缀 → 课标词（arrange + ment、propose + al、locate → location、decide → decision、rely → reliance）。
  function rootOfListed(root) {
    if (root.length < 5 || FALSE_ROOTS.has(root) || !verbRoots.has(root) || listedBase(root)) return null
    const bodies = new Set([root])
    if (root.endsWith('e')) bodies.add(root.slice(0, -1))
    if (root.endsWith('y')) bodies.add(root.slice(0, -1) + 'i')
    if (/[aeiou][b-df-hj-np-tv-z]$/u.test(root) && !/[wxy]$/u.test(root)) bodies.add(root + root.at(-1))
    for (const body of bodies) {
      for (const suffix of ROOT_SUFFIXES) {
        const hit = curriculumListed(body + suffix)
        if (hit) return hit
      }
    }
    // 变尾的：decide → decision、extend → extension、permit → permission、describe → description、receive → reception。
    for (const [tail, swap] of [[/de$/u, 'sion'], [/d$/u, 'sion'], [/t$/u, 'ssion'], [/be$/u, 'ption'], [/ceive$/u, 'ception']]) {
      if (tail.test(root)) {
        const hit = curriculumListed(root.replace(tail, swap))
        if (hit) return hit
      }
    }
    return null
  }

  return function classify(fold) {
    const word = String(fold ?? '').toLowerCase().replace(/’/gu, "'")
    const core = classifyCore(word)
    const covered = { ...core, coverage: core.kind, coverageBase: core.base }
    const phrase = phraseOf(word)
    return phrase ? { ...covered, kind: 'phraseForm', base: phrase, entryId: phrase } : covered
  }

  function classifyCore(word) {
    const clitic = CLITIC.exec(word)
    if (clitic) {
      const base = knownBase(clitic[1]) ?? derive(clitic[1])
      if (base) return { kind: 'contraction', lemma: clitic[1], base, entryId: base }
    }
    const forms = plainForms(word)
    const lemma = lemmaOf(word)
    // 没有动词词形的词条，-ing/-ed 只作候补：先找别的拆法，都没有再用它。
    let weak = null
    for (const form of forms) {
      const listed = listedBase(form)
      if (!listed) continue
      if (FALSE_INFLECTIONS.has(word)) return { kind: 'offList', lemma: word, base: null, entryId: `x:${word}` }
      if (/(?:ing|ed)$/u.test(word) && nounOnly(listed) && form !== word) {
        weak ??= { kind: 'inflection', lemma: form, base: listed, entryId: listed }
        continue
      }
      return { kind: 'inflection', lemma: form, base: listed, entryId: listed }
    }
    if (weak) {
      // 只认「小品词前缀 + 课标词形」（in + coming、out + going）：放宽就会拆出 evened → evening、imaging → im + aging。
      for (const prefix of ['in', 'out', 'up', 'down', 'on', 'by']) {
        const rest = word.startsWith(prefix) ? word.slice(prefix.length) : ''
        const other = rest.length >= 5 ? knownBase(rest) : null
        if (other && other !== weak.base) return { kind: 'derivation', lemma: word, base: other, entryId: other }
      }
      return weak
    }
    if (forms.some(form => FALSE_SPLITS.has(form))) return { kind: 'offList', lemma, base: null, entryId: `x:${lemma}` }
    // 词根和原词长度要相称（commissioned → come、pottery → pot 不算）；先去掉一个前缀再比，unhappiness → happy 仍算。
    const prefix = PREFIXES.find(head => word.startsWith(head) && word.length - head.length >= 4)
    const core = prefix ? word.slice(prefix.length).replace(/^-/u, '') : word
    const accept = root => rootFits(word, core, root)
    for (const form of forms) {
      const derived = derive(form, 0, accept)
      if (derived) return { kind: 'derivation', lemma: form, base: derived, entryId: derived }
    }
    // probable ↔ probably：形容词的副词在表里也算派生
    const sibling = word.length < 5 ? null : knownBase(word + 'ly') ?? (word.endsWith('le') ? knownBase(word.slice(0, -1) + 'y') : null)
    if (sibling) return { kind: 'derivation', lemma, base: sibling, entryId: sibling }
    for (const form of forms) {
      const listed = rootOfListed(form)
      if (listed) return { kind: 'rootOfListed', lemma: form, base: listed, entryId: listed }
    }
    for (const form of forms) {
      const joined = compound(form)
      if (joined) return { kind: 'compound', lemma: form, base: joined, entryId: joined }
    }
    const plain = clitic ? lemmaOf(clitic[1]) : lemma
    return { kind: 'offList', lemma: plain, base: null, entryId: `x:${plain}` }
  }
}

// known 表：课标单词词条的词头、变体和标准词形 → entryId（同一词形多个词条时取词头相同的那个）。
// 已知词：高中课标 3000/3100（entry.lists）和义务教育词表（entry.yiwuLists，yw2022-3 含二级）。初中词不算超纲。
// 只有教材词表标记（textbookLists）的词条不算已知：beg、due 仍是超纲词，只是有了 w: 词条。
// 课标只收了派生词的词根（curriculumRoot：contribute ← contribution）升了词条后仍算已知（stray-6，规划线程 12-16 定，
// 和升词条前按 rootOfListed 算认识同一口径）。
// 由课标词派生、合成的常用词升的词条（indexTier：derived/compound/opaque，carefully、wildlife、participant）也算已知
// （stray-7，BUB-518，规划线程 12-17 定：分类器原本就判它们派生或合成，不是 offList）。
// 超纲词升的词条（indexTier: offSyllabus，glow、liver）不算已知（stray-8，BUB-596，12-22 定：升了词条仍标超纲）。
export const KNOWN_LISTS = ['3000', '3100', 'yw2022-3', 'yw2022-2']
// indexTier 有值的词条都进出现索引；算不算已知看这里：前三档已知，offSyllabus（超纲词升的词条，glow、liver，BUB-596）
// 有了词条也仍是超纲，分类器照旧给 offList。看板、本卷词汇、难度、单元包都用这个判断。
export const KNOWN_TIERS = ['derived', 'compound', 'opaque']
export const knownTier = entry => KNOWN_TIERS.includes(entry?.indexTier)
export const offSyllabusTier = entry => entry?.indexTier === 'offSyllabus'
// 分类规则或已知词集合一变就升版本，下游（词表、难度分档）据此重算。
export const STRAY_CLASSIFIER_VERSION = 'stray-8'

// 短语词条里写成一个词的形式（laughing stock 的 laughingstock、cutting edge 的 cutting-edge）：有自己的词条，
// 不再算游离词，也不出 x: 词条（2026-12-11 规划线程定）。省略号词头（… speaking）和缩写（there's）不算。
// 这些词形不并进 known（不算课标内），由分类器单列成 phraseForm（2026-12-11 规划线程定）。
export function phraseWordForms(entries, isStandardForm = () => true) {
  const forms = new Map()
  for (const entry of entries.values()) {
    if (entry.kind !== 'phrase' || !/\s/u.test(entry.headword) || entry.headword.includes('…')) continue
    for (const form of [...(entry.variants ?? []), ...(entry.forms ?? []).filter(({ tags }) => isStandardForm(tags ?? [])).map(({ form }) => form)]) {
      const word = form.toLowerCase()
      if (/^[a-z][a-z-]*[a-z]$/u.test(word) && !forms.has(word)) forms.set(word, entry.entryId)
    }
  }
  return forms
}

export function knownWordForms(entries, isStandardForm = () => true, lists = KNOWN_LISTS) {
  const known = new Map()
  const listed = [...entries.values()].filter(entry => entry.kind !== 'phrase'
    && ([...(entry.lists ?? []), ...(entry.yiwuLists ?? [])].some(list => lists.includes(list)) || entry.curriculumRoot === true
      || knownTier(entry)))
  for (const entry of listed) known.set(entry.headword.toLowerCase(), entry.entryId)
  const tagged = (entry, tags) => (entry.forms ?? []).some(form => (form.tags ?? []).some(tag => tags.includes(tag)))
  known.promotedEntries = new Set(listed.filter(knownTier).map(entry => entry.entryId))
  known.nounOnlyEntries = new Set(listed.filter(entry => tagged(entry, ['plural', 'comparative', 'superlative'])
    && !tagged(entry, ['participle', 'past', 'third-person'])).map(entry => entry.entryId))
  for (const entry of listed) {
    for (const form of [...(entry.variants ?? []), ...(entry.forms ?? []).filter(({ tags }) => isStandardForm(tags)).map(({ form }) => form)]) {
      if (!known.has(form.toLowerCase())) known.set(form.toLowerCase(), entry.entryId)
    }
  }
  for (const entry of listed) for (const form of spelledForms(entry)) {
    if (!known.has(form.toLowerCase())) known.set(form.toLowerCase(), entry.entryId)
  }
  // 短语写法另放，分类器归 phraseForm；连字符写法（laughing-stock、warm-up）只对照短语词头和变体的原形，
  // 去掉占位（warm (sb/sth) up → warm up），不对照屈折词形（免得 grown-up 挂 grow up、made-up 挂 make up）。
  // 几条短语去掉占位后撞同一个 key（beat (sb) up、beat oneself up → beat up）时，按优先级取：原文本来没有占位的 >
  // entryId 就是这个 key（w:beat-up）的 > 先到的。
  const spaced = new Map()
  const PLACEHOLDER = /\([^)]*\)|\b(?:somebody's|something's|somebody|something|sb's|sth's|one's|oneself|sb|sth)(?![a-z])|\//gu
  const rankOf = new Map()
  for (const entry of entries.values()) {
    if (entry.kind !== 'phrase' || entry.headword.includes('…')) continue
    for (const form of [entry.headword, ...(entry.variants ?? [])]) {
      const lower = form.toLowerCase().replace(/’/gu, "'")
      const key = lower.replace(PLACEHOLDER, ' ').replace(/\s+/gu, ' ').trim()
      if (!/\s/u.test(key)) continue
      const rank = key === lower.trim() ? 2 : entry.entryId === `w:${key.replace(/ /gu, '-')}` ? 1 : 0
      if (!spaced.has(key) || rank > rankOf.get(key)) {
        spaced.set(key, entry.entryId)
        rankOf.set(key, rank)
      }
    }
  }
  known.phraseForms = { words: phraseWordForms(entries, isStandardForm), spaced }
  return known
}
