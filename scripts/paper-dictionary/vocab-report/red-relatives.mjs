// 红词固定检查（BUB-634）：红词去掉词缀、拆开合成部分，查 3000、义教课标、3100 三张表。
// 查到的每一个都要改判（派生，或基础词只在 3100 的标黄），或在 red-reasons.json 里写明为什么不算，这一批才算判完。
// 拆法故意放宽：多查出来的写一句理由就行，漏掉的没人会看到。
const SUFFIXES = ['s', 'es', 'ed', 'd', 'ing', 'ly', 'er', 'r', 'ers', 'or', 'ors', 'ness', 'ment', 'ments', 'ful', 'less', 'able', 'ible', 'y', 'al', 'ial', 'ical', 'ically', 'ity',
  'ibility', 'ability', 'ion', 'ions', 'ation', 'ations', 'ition', 'sion', 'ive', 'ative', 'ous', 'ious', 'ist', 'ists', 'ism', 'ish', 'ship', 'manship', 'hood', 'th', 'en', 'ery', 'ary', 'ory',
  'ance', 'ence', 'ancy', 'ency', 'ant', 'ent', 'ize', 'ise', 'izing', 'ized', 'ify', 'ifies', 'ic', 'ics', 'omic', 'omics', 'age', 'dom', 'ward', 'wards', 'ian', 'cy', 'ty', 'e', 'man', 'men', 'like', 'some']
const PREFIXES = ['un', 're', 'in', 'im', 'il', 'ir', 'dis', 'non', 'over', 'under', 'out', 'mis', 'pre', 'co', 'self', 'inter', 'anti', 'sub', 'micro', 'multi', 'de', 'en', 'em', 'super', 'trans',
  'bio', 'geo', 'mega', 'ultra', 'semi', 'fore', 'up', 'down', 'tele', 'auto', 'socio', 'neuro', 'hyper', 'para', 'eco', 'counter', 'mid', 'post', 'extra',
  'com', 'con', 'be', 'ex', 'pro', 'sur', 'with', 'tri', 'bi', 'photo', 'kilo', 'milli', 'centi']
// 去掉词尾以后补回的字母，和从课标词倒推一步时课标词可能多出的词尾。
const RESTORED = ['', 'e', 'y', 't', 'te', 'ate', 'd', 'de', 'er', 'le', 'ous', 'ic', 'al', 'ent', 'ant', 'ion', 'ation', 'ly', 'ment', 'ity']
const REVERSED = ['ly', 'ment', 'ion', 'ation', 'ness', 'ity', 'al', 'ous', 'ive', 'er', 'or', 'ic', 'ful', 'ed', 'en', 'y', 'ing', 'able', 'ence', 'ance', 'ent', 'ant', 'ery', 'th', 'ist', 'ical', 'ally']

export function stems(word) {
  const found = new Set()
  const add = stem => { if (stem.length > 2 && stem !== word) found.add(stem) }
  for (const suffix of SUFFIXES) {
    if (!word.endsWith(suffix) || word.length - suffix.length < 3) continue
    const rest = word.slice(0, -suffix.length)
    const single = rest.replace(/(.)\1$/u, '$1')
    for (const tail of RESTORED) add(rest + tail)
    for (const stem of [rest.replace(/i$/u, 'y'), single, `${single}e`]) add(stem)
  }
  for (const tail of REVERSED) for (const rest of [word, word.replace(/e$/u, ''), word.replace(/y$/u, 'i'), word.replace(/t$/u, '')]) add(rest + tail)
  return found
}

/** headOf(form) → 三张表里的词头或 null。返回这个红词拆得到的课标词头。 */
export function curriculumRelatives(word, headOf) {
  const heads = new Set()
  const see = form => { const head = headOf(form); if (head && form !== word) heads.add(head) }
  const single = part => {
    const near = stems(part)
    for (const stem of near) {
      see(stem)
      for (const deeper of stems(stem)) see(deeper)
    }
    for (const prefix of PREFIXES) {
      const rest = part.slice(prefix.length)
      if (part.startsWith(prefix) && rest.length > 2) for (const stem of [rest, ...stems(rest)]) see(stem)
    }
    for (let cut = 3; cut <= part.length - 3; cut += 1) {
      const [left, right] = [part.slice(0, cut), part.slice(cut)]
      if (headOf(left) && [right, ...stems(right)].some(headOf)) see(left)
    }
  }
  const parts = word.split('-').filter(Boolean)
  if (parts.length === 1) single(word)
  // 连字符词：有一部分怎么拆都不在三张表里，就不可能是派生或标黄。
  else if (parts.every(part => headOf(part) || [...stems(part)].some(headOf))) for (const part of parts) headOf(part) ? see(part) : single(part)
  return [...heads].sort()
}

// 只差屈折词尾或 -er、-or、-ly 的词形，去掉词尾后会碰到一起：一个标红一个派生，多半是分批判时各判各的。
const NEAR_SUFFIXES = ['s', 'es', 'd', 'ed', 'ing', 'r', 'er', 'rs', 'ers', 'or', 'ors', 'ly']
export function nearStems(word) {
  const found = new Set([word])
  for (const suffix of NEAR_SUFFIXES) {
    if (!word.endsWith(suffix) || word.length - suffix.length < 3) continue
    const rest = word.slice(0, -suffix.length)
    for (const stem of [rest, `${rest}e`, rest.replace(/i$/u, 'y'), ...(rest.length > 3 ? [rest.replace(/(.)\1$/u, '$1')] : [])]) if (stem.length > 3) found.add(stem)
  }
  return found
}

/** 只差词尾、一个标红一个派生的词对：['红词/派生词', ...]。words 是 words.json 的表。 */
export function mixedPairs(words) {
  const derived = new Map()
  for (const [form, [kind]] of Object.entries(words)) if (kind === 'derived') for (const stem of nearStems(form)) derived.set(stem, [...derived.get(stem) ?? [], form])
  return [...new Set(Object.entries(words).filter(([, [kind]]) => kind === 'off').flatMap(([form]) => [...nearStems(form)].flatMap(stem => (derived.get(stem) ?? []).map(other => `${form}/${other}`))))].sort()
}

// 连字符前头的这些是词缀，本身不标色。
const HYPHEN_PREFIXES = new Set(['pre', 're', 'un', 'non', 'self', 'ultra', 'super', 'mid', 'multi', 'anti', 'co', 'post', 'over', 'semi', 'mini', 'micro', 'sub', 'inter', 'bio', 'eco'])
/** 各部分都不标色、整体却标红的连字符词。isPlain(part) → 这一部分自己不标色。 */
export const redOfPlainParts = (words, isPlain) => Object.entries(words).filter(([form, [kind]]) => kind === 'off' && form.includes('-'))
  .filter(([form]) => form.split('-').filter(Boolean).every((part, at) => (at === 0 && HYPHEN_PREFIXES.has(part)) || isPlain(part))).map(([form]) => form).sort()
