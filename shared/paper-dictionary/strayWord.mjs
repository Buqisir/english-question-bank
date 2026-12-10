// 不在任何獭獭词条里的词（stray）归类：是课标词的缩写/所有格、屈折、派生、合成，还是真超纲。
// 课标附录 2 词汇表（3100 词）说明第 6 条：不列可根据构词法推导出的名词、形容词、副词。所以 physical、amazed、
// wildlife 不在表里也不算超纲；只有 offList 才是本卷「超纲词」。超纲词条的 entryId 是 'x:<lemma>'。
// 2026-12-10 线程「提速判义并收录超纲词」。词形表来自 ECDICT（MIT），见 data/ecdict-lemmas.json。
//
// createStrayClassifier({ known, lemmas }) → classify(fold) → { kind, lemma, base, entryId }
//   known: Map<小写词形, entryId>，课标单词词条（3000/3100）的词头、变体和标准词形
//   lemmas: { 屈折形: 原形 }（ecdict-lemmas.json 的 lemmas）
//   curriculum: Set<小写词>，课标附录 2 全表（data/curriculum-3100.json，含没有獭獭词条的课标词，如 according）
//   kind: 'contraction' 缩写或所有格 | 'listed' 课标表里有、獭獭还没收 | 'inflection' 课标词的屈折形 |
//         'derivation' 派生 | 'compound' 合成 | 'offList' 超纲
//   base: 能挂到的课标词条 entryId；课标词没有獭獭词条时是 'c:<词>'；offList 时为 null。
//   entryId: offList 时为 'x:<lemma>'，否则同 base。专名（人名、地名）这里分不出来，由调用方按大写比例另判。

const CLITIC = /^(.+?)(?:['’](?:s|re|ve|ll|d|m)|n['’]t|s['’])$/u
// 后缀 → 去掉后缀后要试的补尾（'' 表示直接用词干）。按长度从长到短试。
const SUFFIXES = [
  ['ically', ['ic', 'ical']], ['ations', ['', 'e', 'ate']], ['ation', ['', 'e', 'ate']], ['ition', ['', 'e']],
  ['ness', ['']], ['iness', ['y']], ['ment', ['', 'e']], ['ful', ['']], ['iful', ['y']], ['less', ['']],
  ['ship', ['']], ['hood', ['']], ['dom', ['']], ['able', ['', 'e']], ['ible', ['', 'e']], ['ably', ['able', '', 'e']],
  ['ily', ['y']], ['ly', ['', 'le', 'e']], ['ical', ['ics', 'ic', 'y']], ['al', ['', 'e']], ['ity', ['', 'e', 'ious']],
  ['ive', ['', 'e']], ['ous', ['', 'e', 'y']], ['er', ['', 'e']], ['or', ['', 'e']], ['ist', ['', 'y', 'ism']],
  ['ism', ['', 'ist']], ['tion', ['te', 't']], ['sion', ['de', 'd', 'se', 't']], ['ion', ['', 'e']],
  ['ance', ['ant', '', 'e']], ['ence', ['ent', '', 'e']], ['ant', ['', 'e', 'ance', 'ate']], ['ent', ['', 'e', 'ence']],
  ['ize', ['', 'e']], ['ise', ['', 'e']], ['ic', ['', 'y', 'ics']], ['ish', ['']], ['en', ['', 'e']],
  ['ery', ['']], ['ry', ['']], ['ee', ['', 'e']], ['y', ['', 'e']], ['ed', ['', 'e', 'ing']],
  ['ing', ['', 'e']], ['ward', ['']], ['wards', ['']], ['wise', ['']], ['some', ['']],
].sort((a, b) => b[0].length - a[0].length)
// 两步派生只走这些常见的后缀，免得 restorations → restor → rest 这种连错。
const SECOND_STEP = new Set(['ly', 'ness', 'ful', 'less', 'ment', 'ation', 'ion', 'ity', 'al', 'ive', 'ous', 'able', 'ible', 'ize', 'ise', 'ic', 'ical'])
// 不带连字符的合成词只认这些常见的词尾（wildlife、smartphone、textbook），免得 moderate 被拆成 mode + rate。
const COMPOUND_TAILS = new Set(['life', 'phone', 'book', 'light', 'line', 'work', 'side', 'ball', 'room', 'house', 'man', 'men',
  'woman', 'women', 'person', 'people', 'stage', 'proof', 'land', 'way', 'time', 'day', 'place', 'ground', 'water', 'board',
  'shop', 'port', 'yard', 'field', 'boat', 'ship', 'fish', 'bird', 'tree', 'wood', 'fall', 'storm', 'fire', 'star', 'sport',
  'friend', 'mate', 'card', 'bag', 'case', 'store', 'craft', 'paper', 'mark', 'weight', 'self', 'selves', 'thing', 'where',
  'body', 'one', 'school', 'class', 'home', 'town', 'city', 'car', 'bus', 'road', 'walk', 'top', 'cake', 'food', 'web', 'site'])
const PREFIXES = ['un', 'dis', 'in', 'im', 'il', 'ir', 're', 'non', 'over', 'under', 'mis', 'pre', 'post', 'inter',
  'multi', 'self', 'co', 'anti', 'sub', 'super', 'out', 'up', 'down', 'ex', 'semi', 'mid', 'tele', 'micro', 'bio']

export function createStrayClassifier({ known, lemmas = {}, curriculum = new Set() }) {
  const lemmaOf = word => Object.hasOwn(lemmas, word) ? lemmas[word] : word
  const listedBase = word => known.get(word) ?? (curriculum.has(word) ? `c:${word}` : null)
  const knownBase = word => listedBase(word) ?? listedBase(lemmaOf(word)) ?? null

  const Y_SUFFIXES = new Set(['ly', 'ness', 'ful', 'less', 'ment', 'er', 'est', 'ed', 'es', 'ty', 'hood'])

  function stems(word, suffix, tails) {
    const stem = word.slice(0, -suffix.length)
    if (stem.length < 3) return []
    const out = tails.map(tail => stem + tail)
    // running → run, controlled → control
    if (/([b-df-hj-np-tv-z])\1$/u.test(stem)) out.push(...tails.map(tail => stem.slice(0, -1) + tail))
    // happily → happy, business → busy；只在这几个后缀前把 i 还原成 y（envision 不能变成 envy）
    if (stem.endsWith('i') && Y_SUFFIXES.has(suffix)) out.push(stem.slice(0, -1) + 'y')
    return out
  }

  // One derivation step: suffix (with spelling fixes) or prefix, onto a listed word.
  function derive(word, depth = 0) {
    for (const [suffix, tails] of SUFFIXES) {
      if (!word.endsWith(suffix) || word.length - suffix.length < 2) continue
      for (const stem of stems(word, suffix, tails)) {
        const hit = knownBase(stem)
        if (hit) return hit
        if (depth === 0 && SECOND_STEP.has(suffix)) {
          const deeper = derive(stem, 1)
          if (deeper) return deeper
        }
      }
    }
    for (const prefix of PREFIXES) {
      const rest = word.startsWith(prefix + '-') ? word.slice(prefix.length + 1) : word.startsWith(prefix) ? word.slice(prefix.length) : null
      // 短前缀（ex、up、co、in…）只在剩下的部分够长时才拆，免得 exact → act、upgrade → grade。
      if (!rest || rest.length < (prefix.length <= 2 ? 6 : 4)) continue
      const hit = knownBase(rest) ?? (depth === 0 ? derive(rest, 1) : null)
      if (hit) return hit
    }
    return null
  }

  function compound(word) {
    const parts = word.split('-').filter(Boolean)
    if (parts.length > 1) {
      const bases = parts.map(part => knownBase(part) ?? derive(part) ?? (/^\d+$/u.test(part) ? 'number' : null))
      // 英语合成词的中心词在最后：counter-reaction 归 reaction，不归 count。
      return bases.every(Boolean) ? bases.findLast(base => base !== 'number') ?? null : null
    }
    for (let at = 3; at <= word.length - 3; at++) {
      const tailWord = lemmaOf(word.slice(at))
      if (!COMPOUND_TAILS.has(tailWord)) continue
      const head = knownBase(word.slice(0, at))
      const tail = knownBase(tailWord)
      if (head && tail) return tail
    }
    return null
  }

  return function classify(fold) {
    const word = String(fold ?? '').toLowerCase().replace(/’/gu, "'")
    const clitic = CLITIC.exec(word)
    if (clitic) {
      const base = knownBase(clitic[1]) ?? derive(clitic[1])
      if (base) return { kind: 'contraction', lemma: clitic[1], base, entryId: base }
    }
    const lemma = lemmaOf(word)
    if (!known.has(word) && curriculum.has(word)) return { kind: 'listed', lemma: word, base: `c:${word}`, entryId: `c:${word}` }
    const listed = listedBase(lemma)
    if (listed) return { kind: 'inflection', lemma, base: listed, entryId: listed }
    // probable ↔ probably：形容词的副词在表里也算派生
    const sibling = word.length < 5 ? null : knownBase(word + 'ly') ?? (word.endsWith('le') ? knownBase(word.slice(0, -1) + 'y') : null)
    const found = derive(word) ?? (lemma !== word ? derive(lemma) : null) ?? sibling
    // 词根太短就不认（commissioned → come、misleadingly → lead），宁可当超纲词收。
    const derived = found && found.replace(/^[a-z]:/u, '').length * 2 >= word.length ? found : null
    if (derived) return { kind: 'derivation', lemma, base: derived, entryId: derived }
    const joined = compound(lemma)
    if (joined) return { kind: 'compound', lemma, base: joined, entryId: joined }
    const plain = clitic ? lemmaOf(clitic[1]) : lemma
    return { kind: 'offList', lemma: plain, base: null, entryId: `x:${plain}` }
  }
}

// 课标全表的小写词集合（含括号里的美式拼写和「mum, mom」这类并列词）。
export function curriculumWords(doc) {
  const words = new Set()
  for (const item of doc.items ?? []) {
    for (const word of [...item.words, ...(item.variants ?? [])]) words.add(word.toLowerCase())
    if (item.note && !item.note.startsWith('=') && /^[a-z, ]+$/u.test(item.note)) {
      for (const word of item.note.split(',')) if (word.trim().length > 2) words.add(word.trim())
    }
  }
  return words
}

// known 表：课标单词词条的词头、变体和标准词形 → entryId（同一词形多个词条时取词头相同的那个）。
export function knownWordForms(entries, isStandardForm = () => true) {
  const known = new Map()
  const listed = [...entries.values()].filter(entry => entry.kind !== 'phrase'
    && (entry.lists ?? []).some(list => list === '3000' || list === '3100'))
  for (const entry of listed) known.set(entry.headword.toLowerCase(), entry.entryId)
  for (const entry of listed) {
    for (const form of [...(entry.variants ?? []), ...(entry.forms ?? []).filter(({ tags }) => isStandardForm(tags)).map(({ form }) => form)]) {
      if (!known.has(form.toLowerCase())) known.set(form.toLowerCase(), entry.entryId)
    }
  }
  return known
}
