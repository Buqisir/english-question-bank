// Files a page references as bytes, and the cut evidence inside them that follows the paper.
import path from 'node:path'
import { reviewMediaCandidateFileName, reviewMediaFileName } from '../../server/import-review/revisionProjection.mjs'
import { CONFIRMATION, MATERIALIZATION, OCR_EVIDENCE, isObject, keptRule, pageName, readPointer, refuse } from './pages.mjs'

const mark = recipe => `〔现算 ${recipe}〕`
const byRecipe = computed => {
  const places = new Map()
  for (const [pointer, recipe] of Object.entries(computed)) places.set(recipe, [...places.get(recipe) ?? [], pointer])
  return places
}
// Old rule evidence runs to 64 MB, so count without cutting the text into pieces.
function timesIn(text, word) {
  let times = 0
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + word.length)) times += 1
  return times
}
const hexOf = digest => digest.replace(/^sha256:/u, '')

/** Every file name the page itself gives; a kept file nobody names is refused. */
export function namedFiles(kind, fields) {
  const names = new Set(kind === 'source' ? [CONFIRMATION, OCR_EVIDENCE] : [])
  const visit = value => {
    if (Array.isArray(value)) value.forEach(visit)
    else if (isObject(value)) for (const [key, item] of Object.entries(value)) { if (key === 'path' && typeof item === 'string') names.add(item); else visit(item) }
  }
  visit(fields)
  if (kind === 'group') {
    for (const media of fields[MATERIALIZATION]?.['/media'] ?? []) {
      names.add(path.posix.join('materialization/media', reviewMediaFileName(media)))
      if (media.publication?.candidate) names.add(path.posix.join('materialization/media', reviewMediaCandidateFileName(media)))
    }
  }
  return names
}

export function checkKeptFile(id, fields, file) {
  const kind = id.split(' ')[0]
  const rule = keptRule(file)
  if (!rule) refuse(`归属表没有登记文件 ${file}`)
  if (rule.owner !== kind) refuse(`${file} 该在 ${pageName(rule.owner)}，却放在 ${pageName(id)}`)
  if (!namedFiles(kind, fields).has(file)) refuse(`${pageName(id)} 带着 ${file}，但页里没有一处用到它`)
  return rule
}

function digestPlaces(value, hexes) {
  const places = []
  const visit = (item, pointer) => {
    if (typeof item === 'string') { for (const hex of hexes) if (item.includes(hex)) places.push({ pointer, hex }) }
    else if (item && typeof item === 'object') for (const [key, child] of Object.entries(item)) visit(child, `${pointer}/${key}`)
  }
  visit(value, '')
  return places
}

/**
 * Decides, field by field, whether a digest in the evidence is computed again or kept as an older value.
 * `current` holds the paper's values by recipe name.
 */
export function sealKeptFile(file, rule, bytes, current) {
  if (!file.endsWith('.json')) return { bytes }
  const recipeOf = new Map(Object.entries(current).map(([recipe, digest]) => [hexOf(digest), recipe]))
  const hexes = [...recipeOf.keys()]
  const names = Object.keys(rule.follows ?? {})
  if (!hexes.some(hex => bytes.includes(hex)) && !names.some(name => bytes.includes(`"${name.split('/').at(-1)}"`))) return { bytes }
  let text = bytes.toString('utf8')
  const value = JSON.parse(text)
  const computed = {}, kept = []
  for (const name of names) {
    const found = readPointer(value, name)
    if (found === undefined) continue
    if (found === current[rule.follows[name]]) computed[name] = rule.follows[name]
    else kept.push(name)
  }
  for (const { pointer, hex } of digestPlaces(value, hexes)) {
    if (!computed[pointer] && ![rule.records?.[pointer]].flat().includes(recipeOf.get(hex))) refuse(`${file} 的 ${pointer} 跟着整卷变，归属表没有登记`)
  }
  for (const [recipe, places] of byRecipe(computed)) {
    const written = JSON.stringify(current[recipe])
    if (text.includes(mark(recipe))) refuse(`${file} 里已有记号 ${mark(recipe)}`)
    // As many as the fields named above, or one of them would be a place nobody looked at.
    if (timesIn(text, written) !== places.length) refuse(`${file} 的 ${places.join('、')} 和文件里写的处数对不上，换不准`)
    text = text.replaceAll(written, () => JSON.stringify(mark(recipe)))
  }
  return { bytes: Object.keys(computed).length ? Buffer.from(text) : bytes, ...(Object.keys(computed).length ? { computed } : {}), ...(kept.length ? { kept } : {}) }
}

/** Follows what the page says about each field; it never decides from the values. */
export function unsealKeptFile(entry, rule, bytes, compute) {
  const computed = Object.entries(entry.computed ?? {})
  const names = Object.keys(rule.follows ?? {})
  if (names.length || computed.length || entry.kept) {
    const value = names.some(name => bytes.includes(`"${name.split('/').at(-1)}"`)) ? JSON.parse(bytes) : {}
    for (const name of names) {
      const found = readPointer(value, name)
      const said = entry.computed?.[name] !== undefined ? 'computed' : entry.kept?.includes(name) ? 'kept' : undefined
      if (said === 'computed' && entry.kept?.includes(name)) refuse(`${entry.path} 的 ${name} 又说现算又说原样存`)
      if (found === undefined ? said : !said) refuse(`${entry.path} 的 ${name} 是现算还是原样存，页里没有写明`)
      if (said === 'computed' && (entry.computed[name] !== rule.follows[name] || found !== mark(rule.follows[name]))) refuse(`${entry.path} 的 ${name} 该现算，存的内容却不是记号`)
      if (said === 'kept' && !/^sha256:[0-9a-f]{64}$/u.test(found)) refuse(`${entry.path} 的 ${name} 说原样存，存的却不是校验值`)
      // An older value that is today's value would silently stop following the paper.
      if (said === 'kept' && found === compute(rule.follows[name])) refuse(`${entry.path} 的 ${name} 说原样存，存的却就是现在的值，该写成现算`)
    }
    if ([...Object.keys(entry.computed ?? {}), ...(entry.kept ?? [])].some(name => !names.includes(name))) refuse(`${entry.path} 登记了归属表没有的现算字段`)
  }
  if (!computed.length) return bytes
  let text = bytes.toString('utf8')
  for (const [recipe, places] of byRecipe(entry.computed)) {
    if (text.split(mark(recipe)).length !== places.length + 1) refuse(`${entry.path} 的记号 ${mark(recipe)} 应当恰好 ${places.length} 处`)
    text = text.replaceAll(mark(recipe), () => compute(recipe))
  }
  return Buffer.from(text)
}
