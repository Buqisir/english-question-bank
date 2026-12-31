import { readFileSync } from 'node:fs'
import path from 'node:path'
import Ajv from 'ajv/dist/2020.js'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { mergeLineWrappedSentences } from '../../shared/listening-sentences/lineWraps.mjs'
import { readTeachingAnalysisPrompt } from './analyzerProviderShell.mjs'
import { listeningWrongOptions, mustExplainLabels } from './listeningHeardOptions.mjs'

import {
  TOPIC_LABEL_TAXONOMY,
  isExactTopicTriple,
} from '../../shared/topics/topicTaxonomy.mjs'

const schemaPath = path.resolve(import.meta.dirname, '../../schemas/paper-import/listening-analysis-v1.schema.json')
const promptPath = path.resolve(import.meta.dirname, '../../prompts/listening-analysis-v1.md')
export const LISTENING_ANALYSIS_FILE_NAME = 'listening-analysis-v1.json'
export const LISTENING_STAGED_ANALYSIS_FILE_NAME = 'analysis-listening.json'
export const LISTENING_ANALYSIS_PROFILE = 'complete-with-listening-v1'
export const LEGACY_NCK1_ANALYSIS_PROFILE = 'legacy-nine-v1'

export const LISTENING_ANALYSIS_SCHEMA = Object.freeze(
  JSON.parse(readFileSync(schemaPath, 'utf8')),
)
const validateSchema = new Ajv({ allErrors: true, strict: false }).compile(LISTENING_ANALYSIS_SCHEMA)

function fail(message, code = 'LISTENING_ANALYSIS_INVALID') {
  const error = new Error(message)
  error.code = code
  throw error
}

function formatSchemaErrors(errors = []) {
  return errors.map((error) => `${error.instancePath || '/'} ${error.message || 'invalid'}`).join('; ')
}

function exactKeys(value, expected, label) {
  const actual = Object.keys(value || {}).sort()
  const wanted = [...expected].sort()
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    fail(`${label} identity closure mismatch: expected ${wanted.join(', ')}, got ${actual.join(', ')}`)
  }
}

function sourceListening(materialization) {
  const listening = materialization?.listening
  if (listening?.state !== 'captured') {
    fail('Listening teaching analysis requires captured listening source material')
  }
  return listening
}

export function buildListeningAnalysisInput(materialization, { segmentIds = null } = {}) {
  const listening = sourceListening(materialization)
  const selectedIds = segmentIds === null
    ? new Set(listening.transcript.map(({ segmentId }) => segmentId))
    : new Set(segmentIds)
  if (selectedIds.size === 0) fail('Listening analysis input must select at least one material')
  const answers = new Map(listening.answers.map(({ canonicalNumber, value }) => [canonicalNumber, value]))
  const questions = new Map(listening.questions.map((question) => [question.canonicalNumber, question]))
  const materials = listening.transcript
    .filter(({ segmentId }) => selectedIds.has(segmentId))
    .map((segment) => ({
      segmentId: segment.segmentId,
      transcript: segment.text,
      questions: segment.questionNumbers.map((questionNo) => {
        const question = questions.get(questionNo)
        const officialAnswer = answers.get(questionNo)
        if (!question || !officialAnswer) fail(`${segment.segmentId} references unresolved question ${questionNo}`)
        return {
          questionId: `question:listening:${questionNo}`,
          questionNo,
          stem: question.stem,
          options: Object.fromEntries(question.options.map(({ label, text }) => [label, text])),
          officialAnswer,
        }
      }),
    }))
  exactKeys(Object.fromEntries(materials.map((material) => [material.segmentId, true])), selectedIds, 'Listening material selection')
  return {
    paperId: materialization.paperId,
    sourceAssetVersion: 1,
    materials,
  }
}

// The writer sees, for every wrong option, the words the program found in its transcript and whether
// it must be explained (docs/product/listening-methods.md §三). Validation recomputes them from source.
function withWrongOptionHints(input) {
  for (const material of input.materials) {
    for (const question of material.questions) question.wrongOptions = listeningWrongOptions(question, material.transcript)
  }
  return input
}

export function buildListeningAnalysisMessages({ materialization, segmentIds = null }) {
  const input = withWrongOptionHints(buildListeningAnalysisInput(materialization, { segmentIds }))
  const prompt = readTeachingAnalysisPrompt(promptPath)
  return [{
    role: 'system',
    content: [
      prompt,
      '',
      'Exact output JSON Schema (authoritative; do not assume repository access):',
      JSON.stringify(LISTENING_ANALYSIS_SCHEMA, null, 2),
      '',
      'Exact allowed topic taxonomy (choose one linked object per material):',
      JSON.stringify(TOPIC_LABEL_TAXONOMY.map(({ theme, themeGroup, subtopic }) => ({ theme, themeGroup, subtopic })), null, 2),
    ].join('\n'),
  }, {
    role: 'user',
    content: [
      'Create the complete listening-analysis-v1 JSON for LISTENING_INPUT.',
      'Return JSON text only.',
      '',
      'LISTENING_INPUT',
      JSON.stringify(input, null, 2),
    ].join('\n'),
  }]
}

export function buildListeningAnalysisAgentRequest({
  materialization,
  segmentIds = null,
  teachingDoctrine,
  sentenceTargets,
}) {
  const input = withWrongOptionHints(buildListeningAnalysisInput(materialization, { segmentIds }))
  for (const material of input.materials) {
    if (sentenceTargets) material.sentenceTargets = sentenceTargets[material.segmentId] ?? []
  }
  const responseSchema = sentenceTargets ? structuredClone(LISTENING_ANALYSIS_SCHEMA) : LISTENING_ANALYSIS_SCHEMA
  if (sentenceTargets) responseSchema.$defs.sentence = {
    type: 'object', additionalProperties: false, required: ['id', 'zh'],
    properties: { id: { type: 'string', minLength: 1 }, zh: { type: 'string', minLength: 1 } },
  }
  const outputContract = [
    readTeachingAnalysisPrompt(promptPath),
    '',
    'Exact output JSON Schema:',
    JSON.stringify(responseSchema, null, 2),
    '',
    'Exact allowed topic taxonomy:',
    JSON.stringify(TOPIC_LABEL_TAXONOMY.map(({ theme, themeGroup, subtopic }) => ({ theme, themeGroup, subtopic })), null, 2),
    ...(sentenceTargets ? ['Copy each id from sentenceTargets and translate its en. Translate every entry, even one word: a missing one stops the import. '
      + 'The importer supplies sentence text, timing, offsets and question links.'] : []),
  ].join('\n')
  return {
    group: 'listening-unit',
    sourceGroup: {
      groupKey: 'listening-unit',
      material: { groupId: 'listening-unit', ...input },
    },
    authoritativeAnswers: Object.fromEntries(input.materials.flatMap((material) =>
      material.questions.map(({ questionId, officialAnswer }) => [questionId, officialAnswer]))),
    outputContract,
    teachingDoctrine,
  }
}

// Sentences sealed before BUB-478 still split at printed line wraps, and every reader folds them back
// (lineWraps.mjs), keeping the ids that saved words, dictations and connected-speech marks point at.
// Such sentences pass as they are when folding them gives the program alignment; re-splitting them
// would renumber the ids. So the ids must still be the ones the split gave: segment:1, :2, :3, none
// missing, repeated or moved, and a segment with nothing to fold must equal the alignment. Text, speaker, translation, ranges and starts must be equal. A folded
// sentence alone may differ in two ways that aligning it in two halves causes: each pass may end a
// moment apart, and a question whose quote crosses the wrap has no number on it.
const FOLDED_END_TOLERANCE_SECONDS = 0.15

// A sentence no recogniser matched is timed to fill the gap: from the end of the sentence before it (or
// the clip start) to the start of the next one (or the clip end). When matching later improves ("gonna"
// for "going to"), the program finds narrower times inside that gap. The sealed ones still hold the whole
// sentence, so an end-to-end fill passes as it is; any other time must equal the alignment.
// The aligner fills gaps of 0.3–8 seconds only (listening-sentence-align.mjs, interpolateSentenceTimes).
function withFilledGaps(sentences, generated, clips) {
  if (sentences.length !== generated.length) return sentences
  const cents = value => Number.isFinite(value) ? Number(value.toFixed(2)) : null
  return sentences.map((sentence, index) => {
    const current = generated[index]
    if (sentence.passes?.length !== current.passes?.length) return sentence
    return { ...sentence, passes: sentence.passes.map((pass, n) => {
      const from = generated[index - 1]?.passes[n]?.end ?? cents(clips[n]?.startSeconds)
      const to = generated[index + 1]?.passes[n]?.start ?? cents(clips[n]?.endSeconds)
      const now = current.passes[n]
      const seconds = to - from
      return pass.start === from && pass.end === to && seconds >= 0.299 && seconds <= 8.001
        && now.start >= from && now.end <= to ? now : pass
    }) }
  })
}

// The last sentence reaches the word its clip's end was judged on. Sentences sealed before that end where the
// one recognition ended its last word; the alignment names that end (`shortEndSeconds`) and they pass as they are.
// A sentence no recogniser matched used to get an even share of the silence; now it gets the time another sealed
// recognition or the other reading gives it (BUB-700); one whose first or last words nobody matched reaches over them
// (BUB-731). `former` is the alignment before, whole, and may name its own: papers sealed on any of them pass.
export function sentencesFollowAlignment(material, generated, clips = []) {
  if (followsWithEnds(material, generated, clips)) return true
  return clips.length > 0 && clips.every(({ former }) => former) && sentencesFollowAlignment(material,
    generated.map((sentence, i) => ({ ...sentence, passes: sentence.passes.map((_, n) => {
      const [start, end] = clips[n].former.times[i]
      return { start, end }
    }) })), clips.map(({ former }) => former))
}

function followsWithEnds(material, generated, clips) {
  const end = clips.at(-1)?.shortEndSeconds
  if (followsAlignment(material, generated, clips)) return true
  return end !== undefined && followsAlignment(material, generated.with(-1, { ...generated.at(-1),
    passes: generated.at(-1).passes.with(-1, { ...generated.at(-1).passes.at(-1), end }) }), clips)
}

function followsAlignment({ segmentId, transcript, sentences: stored }, generated, clips) {
  const sentences = withFilledGaps(stored, generated, clips)
  if (digestJson(sentences) === digestJson(generated)) return true
  const folded = mergeLineWrappedSentences(transcript, sentences)
  if (!folded.some(sentence => sentence.mergedIds)) return false
  if (!sentences.every((sentence, index) => sentence.id === `${segmentId}:${index + 1}`)) return false
  if (folded.length !== generated.length) return false
  return folded.every(({ id: _id, mergedIds, ...sentence }, index) => {
    const { id: _generatedId, ...current } = generated[index]
    if (!mergedIds) return digestJson(sentence) === digestJson(current)
    const { passes, questionNumbers = [], ...rest } = sentence
    const { passes: currentPasses, questionNumbers: currentNumbers = [], ...currentRest } = current
    return digestJson(rest) === digestJson(currentRest) && passes.length === currentPasses.length
      && passes.every((pass, n) => pass.start === currentPasses[n].start
        && Math.abs(pass.end - currentPasses[n].end) <= FOLDED_END_TOLERANCE_SECONDS)
      && questionNumbers.every(number => currentNumbers.includes(number))
  })
}

export function mergeListeningSentenceAnalysis(draft, segments = [], authored = null) {
  const analysis = structuredClone(draft)
  const byId = new Map(segments.filter(({ degraded }) => !degraded).map(segment => [segment.segment, segment.sentences]))
  for (const material of Object.values(analysis?.materials ?? {})) {
    const supplied = authored?.materials?.[material.segmentId]?.sentences
    const translated = entries => (Array.isArray(entries) ? entries : [])
      .filter(entry => typeof entry?.id === 'string' && typeof entry.zh === 'string' && entry.zh.trim())
    // Stored sentences carry their source range. When splitting changed (BUB-478: a printed line
    // wrap is no longer a boundary), ids shift, so a stored translation follows its range, never its id.
    // Freshly authored entries are just { id, zh } for the current sentence targets: those match by id.
    const ranged = entry => Number.isSafeInteger(entry.utf16Start) && Number.isSafeInteger(entry.utf16End)
    const drafted = translated(material.sentences)
    const stored = drafted.filter(ranged)
    const authoredById = new Map([...drafted.filter(entry => !ranged(entry)), ...translated(supplied)]
      .map(({ id, zh }) => [id, zh.trim()]))
    const translationFor = ({ id, utf16Start, utf16End }) => {
      if (authoredById.has(id)) return authoredById.get(id)
      const same = stored.find(entry => entry.utf16Start === utf16Start && entry.utf16End === utf16End)
      if (same) return same.zh.trim()
      const inside = stored.filter(entry => entry.utf16Start >= utf16Start && entry.utf16End <= utf16End)
        .sort((a, b) => a.utf16Start - b.utf16Start)
      return inside.length ? inside.map(entry => entry.zh.trim()).join('') : undefined
    }
    delete material.sentences
    const aligned = byId.get(material.segmentId)
    if (!aligned?.length) continue
    const questions = (material.questionIds ?? []).flatMap(id => {
      const quote = analysis.questions?.[id]?.evidence?.quote
      const questionNo = Number(id.split(':').at(-1))
      if (!quote || !Number.isSafeInteger(questionNo) || questionNo < 1) return []
      const matches = aligned.filter(({ en }) => en.includes(quote))
      return matches.length === 1 ? [{ id: matches[0].id, questionNo }] : []
    })
    material.sentences = aligned.map(({ id, en, speaker, utf16Start, utf16End, passes }) => {
      const questionNumbers = questions.filter(question => question.id === id).map(({ questionNo }) => questionNo)
      const zh = translationFor({ id, utf16Start, utf16End })
      return { id, en, ...(zh ? { zh } : {}), ...(speaker ? { speaker } : {}), utf16Start, utf16End,
        passes: passes.map(({ start, end }) => ({ start, end })), ...(questionNumbers.length ? { questionNumbers } : {}) }
    })
  }
  return analysis
}

export function validateListeningAnalysis(analysis, {
  materialization,
  segmentIds = null,
  sourceAssetVersion = 1,
  sealed = false,
  getSentenceAlignment,
  requireHeardDistractors = false,
} = {}) {
  return validateListeningAnalysisInput(analysis, {
    ...buildListeningAnalysisInput(materialization, { segmentIds }),
    sourceAssetVersion,
  }, { sealed, getSentenceAlignment, requireHeardDistractors })
}

// The bounded input is also the exact source sent to an isolated worker.
export function validateListeningAnalysisInput(analysis, input, {
  sealed = false,
  getSentenceAlignment,
  requireHeardDistractors = false,
} = {}) {
  if (!validateSchema(analysis)) fail(`Listening analysis schema invalid: ${formatSchemaErrors(validateSchema.errors)}`)
  if (analysis.paperId !== input.paperId) fail('Listening analysis paperId does not match the source')
  if (analysis.sourceAssetVersion !== input.sourceAssetVersion) fail('Listening analysis sourceAssetVersion does not match the Review Candidate')
  const expectedMaterials = new Map(input.materials.map((material) => [material.segmentId, material]))
  const expectedQuestions = new Map(input.materials.flatMap((material) =>
    material.questions.map((question) => [question.questionId, { ...question, segmentId: material.segmentId }])))
  exactKeys(analysis.materials, expectedMaterials.keys(), 'Listening materials')
  exactKeys(analysis.questions, expectedQuestions.keys(), 'Listening questions')

  const assignedQuestions = new Set()
  const warnings = []
  for (const [segmentId, expected] of expectedMaterials) {
    const material = analysis.materials[segmentId]
    if (material.segmentId !== segmentId) fail(`${segmentId} material identity is forged`)
    if (material.transcript !== expected.transcript) fail(`${segmentId} transcript must exactly match the captured source`)
    const questionNumbers = new Set(expected.questions.map(({ questionNo }) => questionNo))
    // A sealed revision retains the sentence values checked when it was admitted.
    const sentences = sealed ? [] : material.sentences ?? []
    for (const [index, sentence] of sentences.entries()) {
      const previous = sentences[index - 1]
      if (sentence.utf16Start >= sentence.utf16End || sentence.utf16End > expected.transcript.length
        || sentence.en !== expected.transcript.slice(sentence.utf16Start, sentence.utf16End)
        || (previous && (sentence.utf16Start < previous.utf16End || sentence.passes.length !== previous.passes.length))
        || sentence.passes.some(({ start, end }, pass) => start >= end || start < previous?.passes[pass]?.end)
        || (sentence.passes[1] && sentence.passes[1].start < sentences.at(-1).passes[0].end)) {
        fail(`${segmentId} has an invalid sentence range`)
      }
      if (sentence.questionNumbers?.some(number => !questionNumbers.has(number))) {
        fail(`${segmentId} has a sentence question outside the material`)
      }
    }
    if (!isExactTopicTriple(material.topic)) fail(`${segmentId} topic is not one valid taxonomy parent-child triple`)
    const expectedIds = expected.questions.map(({ questionId }) => questionId)
    if (new Set(material.questionIds).size !== material.questionIds.length) fail(`${segmentId} has duplicate questionIds`)
    if (JSON.stringify([...material.questionIds].sort()) !== JSON.stringify([...expectedIds].sort())) {
      fail(`${segmentId} questionIds do not match its captured questionNumbers`)
    }
    for (const questionId of material.questionIds) {
      if (assignedQuestions.has(questionId)) fail(`${questionId} is assigned to more than one listening material`)
      assignedQuestions.add(questionId)
    }
    const chineseCharacters = (material.summaryZh.match(/\p{Script=Han}/gu) || []).length
    if (chineseCharacters < 20 || chineseCharacters > 40) {
      warnings.push({
        code: chineseCharacters < 20 ? 'LISTENING_SUMMARY_SHORT' : 'LISTENING_SUMMARY_LONG',
        segmentId,
        chineseCharacters,
        message: `${segmentId} summary has ${chineseCharacters} Chinese characters; 20–40 is a soft target`,
      })
    }
  }

  for (const [questionId, expected] of expectedQuestions) {
    const question = analysis.questions[questionId]
    if (question.questionId !== questionId) fail(`${questionId} question identity is forged`)
    if (question.segmentId !== expected.segmentId) fail(`${questionId} is bound to the wrong listening material`)
    if (question.officialAnswer !== expected.officialAnswer) fail(`${questionId} official answer disagrees with source authority`)
    const material = analysis.materials[expected.segmentId]
    const { quote } = question.evidence
    if (!quote.trim()) fail(`${questionId} evidence quote must not be blank`)
    if (!material.transcript.includes(quote)) fail(`${questionId} evidence quote must exactly occur in its transcript`)
    const distractorLabels = (question.distractors || []).map(({ label }) => label)
    if (new Set(distractorLabels).size !== distractorLabels.length) fail(`${questionId} has duplicate distractor labels`)
    if (distractorLabels.includes(question.officialAnswer)) fail(`${questionId} marks the official answer as a distractor`)
    const unexplained = mustExplainLabels(expected, material.transcript).filter((label) => !distractorLabels.includes(label))
    if (unexplained.length) {
      // New drafts must explain options built from heard words; stored analyses only get a reminder.
      if (requireHeardDistractors) {
        fail(`${questionId} must explain wrong option(s) ${unexplained.join(', ')} built from words heard in the recording`,
          'LISTENING_HEARD_OPTION_UNEXPLAINED')
      }
      warnings.push({
        code: 'LISTENING_HEARD_OPTION_UNEXPLAINED',
        questionId,
        labels: unexplained,
        message: `${questionId} wrong option(s) ${unexplained.join(', ')} reuse words heard in the recording but have no distractor`,
      })
    }
  }
  if (assignedQuestions.size !== expectedQuestions.size) fail('Listening material question coverage is incomplete')

  if (!sealed && getSentenceAlignment && Object.values(analysis.materials).some(material => material.sentences)) {
    const segments = getSentenceAlignment()
    const clips = new Map(segments.map(({ segment, passes }) => [segment, passes]))
    const expected = mergeListeningSentenceAnalysis(analysis, segments)
    for (const [segmentId, { sentences }] of Object.entries(analysis.materials)) {
      const generated = expected.materials[segmentId].sentences
      if (sentences && (!generated || !sentencesFollowAlignment(analysis.materials[segmentId], generated, clips.get(segmentId)))) {
        fail(`${segmentId} sentences must match the program alignment`)
      }
    }
  }
  return { ok: true, warnings }
}
