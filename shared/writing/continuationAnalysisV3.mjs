// Continuation writing analysis V3: shape and content checks.
// Spec: docs/cuts/continuation-writing-v3/spec.md (D1 data contract, D3 validation).
// Pure functions. The caller supplies the source text and the two starters.
// Rules ported from docs/cuts/continuation-writing-v3/trial/check.mjs, which
// ran on every trial output the Owner voted on.

export const CONTINUATION_ANALYSIS_V3 = 'continuation-analysis-v3'

export const CONTINUATION_V3_WORD_RANGES = Object.freeze({
  standard: Object.freeze([170, 210]),
  advanced: Object.freeze([240, 280]),
})

// The ranges above were set for tasks of "about 150 words"; V3 has not been
// tried on any other target.
export const CONTINUATION_V3_WORD_TARGET = 150

const WORD = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*/g
const CJK = /[㐀-鿿豈-﫿]/
const MARKDOWN = /^```|^#{1,6}\s|\*\*|__|^\s*[-*+]\s|^\s*\d+[.)]\s/m
const COPY_RUN = 8
const READING_TOPICS = ['人物', '视角与风格', '待解决问题']
const CHARACTER_LABELS = ['性格', '想要', '此刻', '表现']

// Days, months, holidays, languages and family forms of address are not new
// people when capitalised mid-sentence.
const NOT_A_NAME = /^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December|Christmas|Eve|Day|Year|English|Chinese|Mom|Mum|Dad|Mother|Father|Grandma|Grandpa|Granny|Uncle|Aunt|Sir|Madam)$/

export function countContinuationWords(text) {
  return (String(text).match(WORD) || []).length
}

/** Curly quotes to straight, runs of whitespace to one space. */
export function normalizeContinuationText(text) {
  return String(text).replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim()
}

/**
 * The words a model essay paragraph opens with. Some papers print the starter as
 * "Paragraph 1: … an album (唱片)." and the source keeps it that way; the essay
 * repeats the starter without the "Paragraph N:" label and without Chinese glosses.
 */
export function essayStarter(starter) {
  return String(starter)
    .replace(/^\s*Paragraph\s*\d+\s*[:：]\s*/iu, '')
    .replace(/\s*[(（][^()（）]*[㐀-鿿豈-﫿][^()（）]*[)）]/gu, '')
    .trim()
}

/** Percent of words inside double quotation marks. */
export function directSpeechShare(text) {
  const all = countContinuationWords(text)
  if (!all) return 0
  const quoted = (normalizeContinuationText(text).match(/"[^"]*"/g) || [])
    .reduce((sum, part) => sum + countContinuationWords(part), 0)
  return Math.round((100 * quoted) / all)
}

function isText(value) {
  return typeof value === 'string' && /\S/.test(value)
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function exactKeys(value, keys, where, problems, optional = []) {
  if (!isPlainObject(value)) {
    problems.push(`${where} must be an object`)
    return false
  }
  const allowed = new Set([...keys, ...optional])
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) problems.push(`${where} has unknown field ${key}`)
  }
  for (const key of keys) {
    if (!(key in value)) problems.push(`${where}.${key} is missing`)
  }
  return true
}

function countRange(value, where, min, max, problems) {
  if (value.length < min || value.length > max) {
    const want = min === max ? `${min}` : `${min}–${max}`
    problems.push(`${where} has ${value.length} entries, want ${want}`)
  }
}

function textArray(value, where, min, max, problems) {
  if (!Array.isArray(value)) {
    problems.push(`${where} must be an array`)
    return
  }
  countRange(value, where, min, max, problems)
  value.forEach((entry, index) => {
    if (!isText(entry)) problems.push(`${where}[${index}] is empty`)
  })
}

function objectArray(value, where, keys, min, max, problems, optional = []) {
  if (!Array.isArray(value)) {
    problems.push(`${where} must be an array`)
    return []
  }
  countRange(value, where, min, max, problems)
  value.forEach((entry, index) => {
    const at = `${where}[${index}]`
    if (!exactKeys(entry, keys, at, problems, optional)) return
    for (const key of keys) {
      if (key === 'items' || key === 'lines' || key === 'paragraph') continue
      if (!isText(entry[key])) problems.push(`${at}.${key} is empty`)
    }
  })
  return value
}

/** Shape problems only (D1 and the list sizes of D3.6–D3.9). Empty means valid. */
export function continuationAnalysisV3ShapeProblems(value) {
  const problems = []
  const top = ['schemaVersion', 'reading', 'taskCard', 'standard', 'advanced']
  if (!exactKeys(value, top, 'continuationAnalysis', problems)) return problems
  if (value.schemaVersion !== CONTINUATION_ANALYSIS_V3) {
    problems.push(`continuationAnalysis.schemaVersion must be ${CONTINUATION_ANALYSIS_V3}`)
  }
  const taskCard = value.taskCard
  const hasRoute = isPlainObject(taskCard) && ('route' in taskCard || 'paragraphs' in taskCard)
  if (exactKeys(value.reading, ['questions', 'sourceLinks'], 'reading', problems, ['characters'])) {
    const questions = objectArray(value.reading.questions, 'reading.questions', ['question', 'answer'], 3, 3, problems, ['evidence'])
    questions.forEach((item, index) => {
      if (!isPlainObject(item)) return
      if (hasRoute && index < READING_TOPICS.length && item.question !== READING_TOPICS[index]) {
        problems.push(`reading.questions[${index}].question must be ${READING_TOPICS[index]}`)
      }
      if ('evidence' in item) {
        textArray(item.evidence, `reading.questions[${index}].evidence`, 0, 2, problems)
      }
    })
    objectArray(value.reading.sourceLinks, 'reading.sourceLinks', ['sourceQuote', 'use'], 2, 3, problems)
    if ('characters' in value.reading) {
      const characters = objectArray(value.reading.characters, 'reading.characters', ['name', 'role', 'lines'], 1, Infinity, problems)
      characters.forEach((character, index) => {
        if (!isPlainObject(character)) return
        const where = `reading.characters[${index}].lines`
        const lines = objectArray(character.lines, where, ['label', 'text'], 1, Infinity, problems, ['evidence'])
        lines.forEach((line, i) => {
          if (!isPlainObject(line)) return
          if (!CHARACTER_LABELS.includes(line.label)) problems.push(`${where}[${i}].label must be 性格、想要、此刻 or 表现`)
          if ('evidence' in line && !isText(line.evidence)) {
            problems.push(`${where}[${i}].evidence must be one non-empty quote`)
          }
        })
      })
    }
  }
  const taskCardKeys = hasRoute ? ['route', 'paragraphs'] : ['taskRequires', 'thisEssayChooses']
  if (exactKeys(taskCard, taskCardKeys, 'taskCard', problems)) {
    if (hasRoute) {
      if (!isText(taskCard.route)) problems.push('taskCard.route is empty')
      const paragraphs = objectArray(taskCard.paragraphs, 'taskCard.paragraphs',
        ['paragraph', 'must', 'draft'], 2, 2, problems, ['bridgeQuote', 'bridge'])
      paragraphs.forEach((item, index) => {
        if (!isPlainObject(item)) return
        const where = `taskCard.paragraphs[${index}]`
        if (item.paragraph !== index + 1) problems.push(`${where}.paragraph must be ${index + 1}`)
        if (('bridgeQuote' in item) !== ('bridge' in item) || (index !== 0 && ('bridgeQuote' in item || 'bridge' in item))) {
          problems.push(`${where}: bridgeQuote and bridge must appear together and only in paragraph 1`)
        }
        for (const key of ['bridgeQuote', 'bridge']) {
          if (key in item && !isText(item[key])) problems.push(`${where}.${key} is empty`)
        }
      })
    } else {
      textArray(taskCard.taskRequires, 'taskCard.taskRequires', 2, 4, problems)
      if (!isText(taskCard.thisEssayChooses)) problems.push('taskCard.thisEssayChooses is empty')
    }
  }
  if (exactKeys(value.standard, ['essay', 'notes', 'expressions', 'pitfalls'], 'standard', problems)) {
    if (!isText(value.standard.essay)) problems.push('standard.essay is empty')
    const notes = objectArray(value.standard.notes, 'standard.notes', ['paragraph', 'role', 'items'], 1, Infinity, problems)
    notes.forEach((note, index) => {
      if (!isPlainObject(note)) return
      if (!Number.isInteger(note.paragraph) || note.paragraph < 1) {
        problems.push(`standard.notes[${index}].paragraph must be a positive integer`)
      }
      objectArray(note.items, `standard.notes[${index}].items`, ['quote', 'explain'], 2, 4, problems)
    })
    objectArray(value.standard.expressions, 'standard.expressions', ['expression', 'function'], 2, 3, problems)
    objectArray(value.standard.pitfalls, 'standard.pitfalls', ['pitfall', 'why'], 2, 3, problems)
  }
  if (exactKeys(value.advanced, ['essay', 'beyondStandard'], 'advanced', problems)) {
    if (!isText(value.advanced.essay)) problems.push('advanced.essay is empty')
    objectArray(value.advanced.beyondStandard, 'advanced.beyondStandard', ['quote', 'explain'], 2, 3, problems)
  }
  return problems
}

export function isContinuationAnalysisV3(value) {
  return continuationAnalysisV3ShapeProblems(value).length === 0
}

function copyRuns(material) {
  const tokens = (normalizeContinuationText(material).match(WORD) || []).map((w) => w.toLowerCase())
  const runs = new Set()
  for (let i = 0; i + COPY_RUN <= tokens.length; i += 1) runs.add(tokens.slice(i, i + COPY_RUN).join(' '))
  return runs
}

function newNames(essay, known) {
  const isKnown = (word) => {
    const lower = word.toLowerCase()
    const stem = lower.replace(/(?:'s|’s|s)$/, '')
    if (known.has(lower) || known.has(stem)) return true
    return lower.length >= 3 && [...known].some((k) => k.length > lower.length && k.startsWith(lower))
  }
  const names = new Set()
  for (const match of essay.matchAll(/(?<![.!?"“]\s)(?<!^)\b([A-Z][a-z]+)\b(?!\s*\d)/gm)) {
    const before = essay.slice(0, match.index).trimEnd()
    if (!before || /[.!?:"“”]$/.test(before)) continue
    if (!isKnown(match[1]) && !NOT_A_NAME.test(match[1])) names.add(match[1])
  }
  return [...names]
}

function checkEssay(essay, label, context, problems, warnings) {
  const { starters, range, runs, known, sourceShare } = context
  if (essay !== essay.trim()) problems.push(`${label}.essay must start and end with essay text`)
  if (CJK.test(essay)) problems.push(`${label}.essay contains Chinese`)
  if (MARKDOWN.test(essay)) problems.push(`${label}.essay contains Markdown or numbering`)
  if (/^\s*[[{]/.test(essay)) problems.push(`${label}.essay contains JSON`)
  const paragraphs = essay.trim().split(/\n[ \t]*\n/).map((p) => p.trim())
  if (/\n[ \t]*\n[ \t]*\n/.test(essay)) problems.push(`${label}.essay has more than one blank line between paragraphs`)
  if (paragraphs.length !== 2) problems.push(`${label}.essay has ${paragraphs.length} paragraphs, want 2`)
  // Each paragraph opens with the starter words alone (essayStarter). Analyses
  // written before 2026-12-07 (329549877) repeat the starter as printed, with its
  // "Paragraph N:" label; those stay valid, with a warning, so already approved
  // revisions keep projecting (print preview 500 on 2025 Ⅱ and 2025 八省, 2026-12-17).
  const opened = starters.map(({ opening }) => opening)
  paragraphs.slice(0, 2).forEach((paragraph, index) => {
    const { opening, printed } = starters[index]
    const text = normalizeContinuationText(paragraph)
    const form = [opening, printed].find((candidate) => text.startsWith(normalizeContinuationText(candidate)))
    if (form === undefined) {
      problems.push(`${label}.essay paragraph ${index + 1} does not start with starter ${index + 1}`)
      return
    }
    opened[index] = form
    if (form !== opening) {
      warnings.push(`${label}.essay paragraph ${index + 1} repeats starter ${index + 1} as printed, label included`)
    } else if (!paragraph.startsWith(opening.trim())) {
      warnings.push(`${label}.essay paragraph ${index + 1} matches starter ${index + 1} only after quote normalisation`)
    }
  })
  const newWords = countContinuationWords(essay) - opened.reduce((sum, s) => sum + countContinuationWords(s), 0)
  if (newWords < range[0] || newWords > range[1]) {
    problems.push(`${label}.essay has ${newWords} new words, want ${range[0]}–${range[1]}`)
  }
  let body = normalizeContinuationText(essay)
  for (const starter of opened) body = body.replace(normalizeContinuationText(starter), ' ')
  const tokens = (body.match(WORD) || []).map((w) => w.toLowerCase())
  for (let i = 0; i + COPY_RUN <= tokens.length; i += 1) {
    const run = tokens.slice(i, i + COPY_RUN).join(' ')
    if (runs.has(run)) {
      problems.push(`${label}.essay copies ${COPY_RUN}+ consecutive source words: "${run}"`)
      break
    }
  }
  const names = newNames(essay, known)
  if (names.length) warnings.push(`${label}.essay possible new named character: ${names.join(', ')}`)
  const share = directSpeechShare(essay)
  if (share > 2 * sourceShare + 10) {
    warnings.push(`${label}.essay has ${share}% of words in direct speech, source ${sourceShare}%`)
  }
  return { paragraphs, newWords, share }
}

function checkQuotes(entries, sources, where, field, problems) {
  const haystacks = sources.map(normalizeContinuationText)
  entries.forEach((entry, index) => {
    const raw = field ? entry[field] : entry
    if (raw === undefined) return
    const quote = normalizeContinuationText(raw)
    if (!quote || !haystacks.some(source => source.includes(quote))) {
      problems.push(`${where}[${index}]${field ? `.${field}` : ''} is not verbatim: ${raw}`)
    }
  })
}

/**
 * Full D3 check. `material` is the source passage, `starters` the two
 * paragraph starters, `wordCountTarget` the task's target.
 * Returns { problems, warnings, wordCounts, directSpeech }.
 */
export function checkContinuationAnalysisV3(analysis, { material = '', starters = [], wordCountTarget } = {}) {
  const problems = continuationAnalysisV3ShapeProblems(analysis)
  const warnings = []
  const wordCounts = {}
  const directSpeech = {}
  if (problems.length > 0) return { problems, warnings, wordCounts, directSpeech }
  if (!isText(material) || starters.length !== 2 || !starters.every(isText)) {
    problems.push('continuation task needs the source text and exactly two starters')
    return { problems, warnings, wordCounts, directSpeech }
  }
  if (wordCountTarget !== CONTINUATION_V3_WORD_TARGET) {
    problems.push(`word-count target ${wordCountTarget ?? 'missing'} is not supported by V3; handle manually`)
    return { problems, warnings, wordCounts, directSpeech }
  }
  const opening = starters.map(essayStarter)
  const sources = [material, ...starters, ...opening]
  const shared = {
    starters: starters.map((printed, index) => ({ opening: opening[index], printed })),
    runs: copyRuns(material),
    known: new Set(sources.flatMap(source => (source.match(WORD) || []).map(word => word.toLowerCase()))),
    sourceShare: directSpeechShare(material),
  }
  directSpeech.source = shared.sourceShare
  const { standard, advanced, reading, taskCard } = analysis
  const std = checkEssay(standard.essay, 'standard', { ...shared, range: CONTINUATION_V3_WORD_RANGES.standard }, problems, warnings)
  const adv = checkEssay(advanced.essay, 'advanced', { ...shared, range: CONTINUATION_V3_WORD_RANGES.advanced }, problems, warnings)
  wordCounts.standard = std.newWords
  wordCounts.advanced = adv.newWords
  directSpeech.standard = std.share
  directSpeech.advanced = adv.share
  checkQuotes(reading.sourceLinks, sources, 'reading.sourceLinks', 'sourceQuote', problems)
  reading.questions.forEach(({ evidence }, index) => {
    if (evidence) checkQuotes(evidence, [material], `reading.questions[${index}].evidence`, null, problems)
  })
  reading.characters?.forEach(({ lines }, index) => {
    checkQuotes(lines, [material], `reading.characters[${index}].lines`, 'evidence', problems)
  })
  if (taskCard.paragraphs) checkQuotes(taskCard.paragraphs, sources, 'taskCard.paragraphs', 'bridgeQuote', problems)
  const covered = new Set()
  standard.notes.forEach((note, index) => {
    if (note.paragraph > 2) problems.push(`standard.notes[${index}].paragraph ${note.paragraph} does not exist`)
    covered.add(note.paragraph)
    checkQuotes(note.items, [standard.essay], `standard.notes[${index}].items`, 'quote', problems)
  })
  for (const paragraph of [1, 2]) {
    if (!covered.has(paragraph)) problems.push(`standard.notes has no note for paragraph ${paragraph}`)
  }
  checkQuotes(advanced.beyondStandard, [advanced.essay], 'advanced.beyondStandard', 'quote', problems)
  return { problems, warnings, wordCounts, directSpeech }
}
