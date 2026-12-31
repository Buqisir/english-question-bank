// Characters the paper fonts cannot draw (BUB-372). The paper page draws such a character in the
// browser's fallback font instead of refusing to open (it used to refuse: one CO₂ kept 2025-i and
// 苏北七市二调 closed), so import QA must catch it before publication: the fallback glyph looks
// different from Termes / 思源宋体 and its width differs between Screen and the server PDF.
//
// Coverage is the paper faces' own manifests, the same data paperFontLoader selects faces with:
// Termes (paperTermesFonts.json), its superscript/subscript supplement
// (paperTermesSubSupFonts.json) and the Source Han Serif shards (paperWebFonts.json). A
// character counts as covered when every face the paper can use for it (regular and bold) has
// it, so a heading in bold cannot slip through. Whitespace, format characters and variation
// selectors draw nothing and are exempt, as in paperFontLoader.
//
// A finding is { ruleId: 'F1.glyph-not-in-paper-fonts', level: 'fail', index, length, excerpt,
// message, codepoint }. One finding per distinct character, at its first occurrence.
import { readFileSync } from 'node:fs'

export const PAPER_GLYPH_RULES_VERSION = 'paper-glyph-rules-v1'

const manifest = (name) => JSON.parse(readFileSync(
  new URL(`../../app/src/shared-ui/papersurface/${name}`, import.meta.url), 'utf8'))

const EXEMPT = /[\s\p{Cf}\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/u

let coverage
// Per weight: the code point ranges some paper face of that weight (upright) draws.
function weightCoverage() {
  if (coverage) return coverage
  const termes = manifest('paperTermesFonts.json')
  const subSup = manifest('paperTermesSubSupFonts.json')
  const han = manifest('paperWebFonts.json')
  coverage = ['400', '700'].map((weight) => [
    ...termes.filter((face) => face.weight === weight && face.style === 'normal').flatMap((face) => face.ranges),
    ...subSup.filter((face) => face.weight === weight && face.style === 'normal').flatMap((face) => face.ranges),
    ...han.filter((face) => face.weight === weight).flatMap((face) => face.shards.flatMap((shard) => shard.ranges)),
  ].sort((a, b) => a[0] - b[0]).reduce((merged, [from, to]) => {
    // The faces overlap (Termes and Han both draw Latin): merge so the search is valid.
    const last = merged.at(-1)
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to)
    else merged.push([from, to])
    return merged
  }, []))
  return coverage
}

function covers(ranges, code) {
  let low = 0
  let high = ranges.length
  while (low < high) {
    const middle = (low + high) >> 1
    const [from, to] = ranges[middle]
    if (code < from) high = middle
    else if (code > to) low = middle + 1
    else return true
  }
  return false
}

export function paperFontsCover(char) {
  if (EXEMPT.test(char)) return true
  const code = char.codePointAt(0)
  return weightCoverage().every((ranges) => covers(ranges, code))
}

export function checkPaperGlyphs(text) {
  const findings = []
  const seen = new Set()
  let index = 0
  for (const char of String(text)) {
    if (!seen.has(char)) {
      seen.add(char)
      if (!paperFontsCover(char)) {
        const code = char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')
        findings.push({
          ruleId: 'F1.glyph-not-in-paper-fonts', level: 'fail', index, length: char.length,
          excerpt: text.slice(Math.max(0, index - 12), index + char.length + 12), codepoint: `U+${code}`,
          message: `试卷字体里没有「${char}」（U+${code}），网页会用后备字体画，样子和宽度都对不上：换成字体里有的写法，或确认原卷就是这样`,
        })
      }
    }
    index += char.length
  }
  return findings
}
