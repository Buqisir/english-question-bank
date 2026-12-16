// 派生词按「前缀 + 课标词 + 后缀」拆开（BUB-518 拆词卡，只在预制拆词表时用）。
// 词根由 strayWord 分类器给（它判定 unhappiness 归 happy）；这里只负责从词根正着拼回原词，拼得回来的拆法才算数：
// 前缀最多两个、后缀最多三个，后缀按英语拼写规则接（去尾 e、y 变 i、双写尾辅音、-le → -ly、-ic → -ically、
// -ble → -bility）。几种拆法都拼得回来时取部件最少的。拼不回来就返回 null，卡片只出释义不出拆解。

export const PREFIXES = ['un', 'dis', 'in', 'im', 'il', 'ir', 're', 'non', 'over', 'under', 'mis', 'pre', 'post', 'inter',
  'multi', 'self', 'co', 'anti', 'sub', 'super', 'out', 'up', 'down', 'ex', 'semi', 'mid', 'tele', 'micro', 'bio', 'en', 'eco',
  'de', 'trans', 'e', 'by', 'auto']
const SUFFIXES = ['ness', 'ly', 'ful', 'less', 'ment', 'er', 'or', 'ist', 'ism', 'ian', 'ee', 'ess', 'able', 'ible', 'al',
  'ial', 'ic', 'ical', 'ive', 'ous', 'y', 'ish', 'ity', 'ty', 'th', 'ion', 'ation', 'ance', 'ence', 'ancy', 'ency', 'ant',
  'ent', 'ize', 'ise', 'ify', 'en', 'hood', 'ship', 'dom', 'age', 'ery', 'ry', 'ary', 'ory', 'ure', 'ing', 'ed', 'ward',
  'wards', 'wise', 'some']
const VOWEL = /^[aeiouy]/u

/** stem 接上后缀 suffix 的几种写法。 */
export function attach(stem, suffix) {
  const out = new Set([stem + suffix])
  const vowelSuffix = VOWEL.test(suffix)
  if (stem.endsWith('e') && !stem.endsWith('ee') && vowelSuffix) out.add(stem.slice(0, -1) + suffix)
  // true → truly、argue → argument
  if (/[uw]e$/u.test(stem) && /^(?:ly|ment)$/u.test(suffix)) out.add(stem.slice(0, -1) + suffix)
  if (/[^aeiou]y$/u.test(stem) && !suffix.startsWith('i')) out.add(`${stem.slice(0, -1)}i${suffix}`)
  // 双写尾辅音：run → runner、begin → beginning（单元音 + 辅音，w x y 不双写）
  if (vowelSuffix && /(?:^|[^aeiou])[aeiou][b-df-hj-np-tv-z]$/u.test(stem) && !/[wxy]$/u.test(stem)) {
    out.add(stem + stem.at(-1) + suffix)
  }
  if (suffix === 'ly' && /[^aeiou]le$/u.test(stem)) out.add(`${stem.slice(0, -1)}y`)
  if (suffix === 'ly' && stem.endsWith('ic')) out.add(`${stem}ally`)
  if (suffix === 'ly' && stem.endsWith('ll')) out.add(`${stem}y`)
  if (suffix === 'ity' && stem.endsWith('ble')) out.add(`${stem.slice(0, -3)}bility`)
  if (/^(?:ion|ation)$/u.test(suffix) && stem.endsWith('ify')) out.add(`${stem.slice(0, -1)}ication`)
  if (suffix === 'ion' && /de$/u.test(stem)) out.add(`${stem.slice(0, -2)}sion`)
  if (suffix === 'ion' && /[^s]t$/u.test(stem)) out.add(`${stem}ion`)
  if (suffix === 'ion' && /mit$/u.test(stem)) out.add(`${stem.slice(0, -1)}ssion`)
  // produce → production、receive → reception、describe → description、consume → consumption。
  if (suffix === 'ion' && /uce$/u.test(stem)) out.add(`${stem.slice(0, -1)}tion`.replace(/cetion$/u, 'ction'))
  if (suffix === 'ion' && /ceive$/u.test(stem)) out.add(`${stem.slice(0, -4)}eption`)
  if (suffix === 'ion' && /scribe$/u.test(stem)) out.add(`${stem.slice(0, -2)}ption`)
  if (suffix === 'ion' && /sume$/u.test(stem)) out.add(`${stem.slice(0, -1)}ption`)
  if (suffix === 'ance' && stem.endsWith('y')) out.add(`${stem.slice(0, -1)}iance`)
  // quantity → quantitative、quality → qualitative
  if (suffix === 'ive' && /ity$/u.test(stem)) out.add(`${stem.slice(0, -1)}ative`)
  return [...out]
}

function suffixChains(base, core, depth = 0) {
  if (base === core) return [[]]
  if (depth >= 3) return []
  const chains = []
  for (const suffix of SUFFIXES) {
    for (const spelled of attach(base, suffix)) {
      // 拼写变化只动词干最后四个字母（receive → reception），前面对不上就不用往下拼。
      const keep = Math.max(0, spelled.length - suffix.length - 4)
      if (!core.startsWith(spelled.slice(0, keep)) || spelled.length > core.length) continue
      for (const rest of suffixChains(spelled, core, depth + 1)) chains.push([suffix, ...rest])
    }
  }
  return chains
}

function prefixSplits(word, depth = 0) {
  const splits = [{ prefixes: [], core: word }]
  if (depth >= 2) return splits
  for (const prefix of PREFIXES) {
    for (const head of [`${prefix}-`, prefix]) {
      if (!word.startsWith(head) || word.length - head.length < 3) continue
      for (const next of prefixSplits(word.slice(head.length), depth + 1)) {
        splits.push({ prefixes: [prefix, ...next.prefixes], core: next.core })
      }
    }
  }
  return splits
}

/**
 * word = 前缀 + base + 后缀 的拆法，或 null。
 * 返回 { prefixes: ['un'], base: 'happy', suffixes: ['ness'] }；部件最少的那种。
 */
export function segmentDerivation(word, base, prefer = () => 0) {
  let best = null
  for (const { prefixes, core } of prefixSplits(word)) {
    if (!core.startsWith(base.slice(0, Math.max(1, base.length - 4)))) continue
    for (const suffixes of suffixChains(base, core)) {
      if (!prefixes.length && !suffixes.length) continue
      // -y 后面只接 -ly、-ness（healthily、messiness）；different + y + ation 是错拆（应为 -iate + -ion）。
      if (suffixes.some((suffix, at) => suffix === 'y' && at < suffixes.length - 1 && !/^(?:ly|ness)$/u.test(suffixes[at + 1]))) continue
      const size = prefixes.length + suffixes.length
      const candidate = { prefixes, base, suffixes }
      const bestSize = best ? best.prefixes.length + best.suffixes.length : Infinity
      // 一样少时听 prefer 的（MorphoLex 记的后缀）：hilly 是 hill + -y，不是 hill + -ly；fully 是 full + -ly。
      if (size < bestSize || (size === bestSize && prefer(candidate) > prefer(best))) best = candidate
    }
  }
  return best
}

/**
 * 词根换成离原词最近的课标词：reorganized 拆成 re + organize + ed，不拆成 re + organ + ize + ed；
 * uncertainty 拆成 un + certainty。isKnown(word) → 课标词头（大小写同 word）或 null。
 */
export function nearestBase(word, segmented, isKnown, prefer = () => 0) {
  let best = segmented
  const { prefixes, base, suffixes } = segmented
  let spellings = [base]
  for (let used = 1; used < suffixes.length; used++) {
    spellings = spellings.flatMap(stem => attach(stem, suffixes[used - 1]))
    for (const spelled of spellings) {
      const known = isKnown(spelled)
      if (!known) continue
      const again = segmentDerivation(word, known, prefer)
      if (again && again.suffixes.length < best.suffixes.length) best = again
    }
  }
  // 前缀 + 词根 + 后缀里，词根带上后缀是课标词（un + certain + ty → un + certainty）。
  for (const spelled of spellings.flatMap(stem => attach(stem, suffixes.at(-1) ?? ''))) {
    const known = suffixes.length && prefixes.length ? isKnown(spelled) : null
    if (!known || known === base) continue
    const again = segmentDerivation(word, known, prefer)
    if (again && !again.suffixes.length) return again
  }
  return best
}

/**
 * -ion / -ation 名词优先挂动词词根：reproduction 是 reproduce（或 re- + produce）+ -ion，不是 re- + product + -ion；
 * motivation 是 motivate + -ion。isKnown(form) → 课标词头或 null。找不到动词词根时返回 null，照旧用原来的拆法。
 */
const ION_ENDINGS = [['uction', 'uce'], ['ation', 'ate'], ['ation', 'e'], ['ation', ''], ['ition', 'ite'], ['ition', 'ish'],
  ['ception', 'ceive'], ['scription', 'scribe'], ['sumption', 'sume'], ['ption', 'pt'], ['ction', 'ct'], ['ssion', 'ss'], ['ion', 'e'], ['ion', '']]
export function verbRootForIon(word, isKnown, prefer = () => 0) {
  if (!word.endsWith('ion')) return null
  for (const prefix of ['', ...PREFIXES]) {
    if (prefix && !word.startsWith(prefix)) continue
    const stem = word.slice(prefix.length)
    for (const [ending, verbEnding] of ION_ENDINGS) {
      if (!stem.endsWith(ending)) continue
      const known = isKnown(stem.slice(0, -ending.length) + verbEnding)
      if (!known) continue
      const segmented = segmentDerivation(word, known, prefer)
      if (segmented && segmented.suffixes.length === 1) return segmented
    }
  }
  return null
}

/** MorphoLex 拆分串 <un<{(happy)}>ness> → { prefixes, roots, suffixes }。 */
export function parseMorpholex(segm) {
  const body = String(segm ?? '')
  const open = body.indexOf('{')
  const head = open < 0 ? '' : body.slice(0, open)
  return {
    prefixes: [...head.matchAll(/<([a-z]+)</gu)].map(match => match[1]),
    roots: [...body.matchAll(/\(([a-z]+)\)/gu)].map(match => match[1]),
    suffixes: [...body.slice(open < 0 ? 0 : open).matchAll(/>([a-z]+)>/gu)].map(match => match[1]),
  }
}

/**
 * 我们的拆法和 MorphoLex 的人工拆分是否一致：前缀一个不差，词根和课标词在 MorphoLex 里的词根相同。
 * 后缀不逐个比（MorphoLex 按底层形式记，-ation 记成 ate + ion），但 MorphoLex 要认这个词有后缀才算我们的后缀对。
 * 原词不在 MorphoLex 里的返回 null（没法核对）。
 */
export function morpholexAgrees(segmented, morpholex) {
  const word = morpholex.get(segmented.word)
  if (!word) return null
  const mine = parseMorpholex(word)
  const baseSegm = morpholex.get(segmented.base)
  const base = baseSegm ? parseMorpholex(baseSegm) : { prefixes: [], roots: [segmented.base], suffixes: [] }
  // 课标词自己带的前缀也算进去（internationally = international + ly，MorphoLex 记成 inter + nation + al + ly）。
  const prefixes = [...segmented.prefixes, ...base.prefixes]
  if (mine.prefixes.join(' ') !== prefixes.join(' ')) return false
  if (mine.roots.join(' ') !== base.roots.join(' ')) return false
  const baseSuffixes = base.suffixes.length
  // -ing、-ed MorphoLex 当屈折，不记成后缀（misunderstanding 记成 <mis<{(understand)}）。
  const derivational = segmented.suffixes.filter(suffix => suffix !== 'ing' && suffix !== 'ed')
  if (derivational.length && mine.suffixes.length <= baseSuffixes) return false
  return true
}
