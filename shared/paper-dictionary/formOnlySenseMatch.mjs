// 只用于某个词形的义项（sense.form，分词形容词义，如 w:develop 下 developed「发达的」；规划 12-20）：
// 这一处的表面形式算不算这个 form。服务端判义队列（senseQueue/otter）和判义脚本（sense-judge.mjs）共用这一份；
// neighbor.py 用队列给的 formAlts，另有一份 fold_form 兜底，verify-otter-sense-queue 对拍。

const lower = value => String(value ?? '').trim().toLowerCase()

// 兜底：折掉常见英美拼写差。our→or、词尾 -is(e/ed/es/ing/ation) → -iz…、元音后 -ll(ed/ing/er) → -l…。
// 两边都折，只在同一词条的 form 之间比，撞车无害。
export function foldForm(word) {
  return lower(word).replace(/our/g, 'or').replace(/is(e|ed|es|ing|ation|ations)$/, 'iz$1')
    .replace(/([aeiou])ll(ed|ing|er)$/, '$1l$2')
}

// 优先用词条自己的数据：词头的拼写变体（organise ↔ organize、centre ↔ center、practise ↔ practice）给出差异段，
// 把 form 里的这一段换成变体的写法；换出来的词在词条的 forms / 词头 / 变体里真有，才算 form 的另一种拼法。
export function formAltsOf(entry, form) {
  const target = lower(form)
  const headword = lower(entry?.headword)
  const variants = (entry?.variants ?? []).map(lower).filter(Boolean)
  const known = new Set([headword, ...variants, ...(entry?.forms ?? []).map(item => lower(typeof item === 'string' ? item : item?.form))])
  const alts = new Set()
  for (const pair of variants.flatMap(variant => [[headword, variant], [variant, headword]])) {
    const [from, to] = pair
    if (!from || !to || /\s/.test(from) || /\s/.test(to)) continue
    let prefix = 0
    while (prefix < from.length && prefix < to.length && from[prefix] === to[prefix]) prefix++
    let suffix = 0
    while (suffix < from.length - prefix && suffix < to.length - prefix && from.at(-1 - suffix) === to.at(-1 - suffix)) suffix++
    const fromPart = from.slice(prefix, from.length - suffix)
    const toPart = to.slice(prefix, to.length - suffix)
    // 词尾 e 在变形里会掉（centre → centred）：差异段末尾的 e 也试一次去掉。
    for (const part of fromPart.endsWith('e') && suffix === 0 ? [fromPart, fromPart.slice(0, -1)] : [fromPart]) {
      if (!target.startsWith(from.slice(0, prefix) + part)) continue
      const alt = from.slice(0, prefix) + toPart + target.slice(prefix + part.length)
      if (alt !== target && known.has(alt)) alts.add(alt)
    }
  }
  return [...alts].sort()
}

// sense 是带 form（和可选 formAlts）的义项。
export function formMatches(sense, surface) {
  if (!sense?.form) return false
  const word = lower(surface)
  if (!word) return false
  return sense.form === word || (sense.formAlts ?? []).includes(word) || foldForm(sense.form) === foldForm(word)
}
