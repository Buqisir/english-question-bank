import { normalizeListeningUnits, projectListeningSpokenText } from '../../scripts/import-pipeline/lib-listening-segment-rule.mjs'
import { digestJson, exactKeys, sha256 } from './stable.mjs'

export const LISTENING_RULE_EVIDENCE_VERSION = 'listening-rule-evidence-v2'
export const LISTENING_REVIEW_VERSION = 'listening-review-v2'
export const LISTENING_FILE_BUDGET = 64 * 1024 ** 2
export const LISTENING_BUNDLE_BUDGET = 256 * 1024 ** 2

const pick = (value, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(value, key))
  .map(key => [key, value[key]]))
// Deliberately enumerate retained fields. Full observations live only in the
// lossless local diagnostic; a new algorithm field requires an explicit choice.
const groupKeys = ['segmentId', 'questionNumbers', 'engine', 'expectedReadings', 'sources',
  'sourceText', 'sourceProjection', 'decision', 'issue', 'issues', 'notes', 'playback',
  'occurrences', 'anchors', 'anchorEvidence', 'orderEvidence', 'independentlyAnchored',
  'durationRatio', 'durationRatios', 'selectedEngine', 'engineConflicts', 'engineNotes',
  'readingCountEvidence', 'boundaryAdjustments']
const engineKeys = groupKeys.filter(key => !['sourceText', 'sourceProjection', 'sources'].includes(key))
export function summarizeListeningGroup(group) {
  const partial = value => (value.partialOccurrences || []).map(({ words = [], ...range }) => ({
    ...pick(range, ['startSeconds', 'anchorEndSeconds']), wordCount: words.length, wordsSha256: digestJson(words),
  }))
  const windows = value => (value.observedWindows || []).map(window => pick(window,
    ['startSeconds', 'endSeconds', 'evidencePaths']))
  return { ...pick(group, groupKeys), partialOccurrences: partial(group),
    observedWindowBindings: windows(group),
    engineAttempts: (group.engineAttempts || []).map(attempt => ({ ...pick(attempt, engineKeys),
      partialOccurrences: partial(attempt), observedWindowBindings: windows(attempt) })) }
}

export function listeningNavigationGroup(group) {
  return { segmentId: group.segmentId, questionNumbers: group.questionNumbers, decision: group.decision,
    playback: group.playback, occurrences: group.decision === 'usable'
      ? group.occurrences.map(occurrence => ({ ...occurrence.playback, evidencePaths: occurrence.evidencePaths })) : [] }
}

export function listeningAsrWindowsCover(windows, { startSeconds, endSeconds }) {
  let coveredEnd = startSeconds
  for (const window of [...windows].sort((a, b) => a.startSeconds - b.startSeconds)) {
    if (window.startSeconds > coveredEnd) break
    coveredEnd = Math.max(coveredEnd, window.endSeconds)
    if (coveredEnd >= endSeconds) return true
  }
  return false
}

const edgeWordText = text => text.toLowerCase().replace(/\p{P}/gu, '').trim()

const CROSS_WINDOW_WORD_JITTER_SECONDS = 0.15
function samePronunciation(span, path, original) {
  const tolerance = (path === original.path ? 0 : CROSS_WINDOW_WORD_JITTER_SECONDS) + 1e-9
  return span.startSeconds <= original.runEndSeconds + tolerance && span.endSeconds >= original.runStartSeconds - tolerance
}

// Compare all timed runs, including the ones the boundary judgment did not cite.
function nearestCrossWindowRun(original, { words, speech }) {
  const token = edgeWordText(original.expressionText)
  let nearest, bestGap = Infinity, bestOffset = Infinity
  function consider(text, startSeconds, endSeconds) {
    const gap = Math.max(0, startSeconds - original.runEndSeconds, original.runStartSeconds - endSeconds)
    if (gap > CROSS_WINDOW_WORD_JITTER_SECONDS + 1e-9 || edgeWordText(text) !== token) return
    const offset = Math.abs(startSeconds - original.runStartSeconds) + Math.abs(endSeconds - original.runEndSeconds)
    if (gap < bestGap || (gap === bestGap && offset < bestOffset)) {
      nearest = { startSeconds, endSeconds }
      bestGap = gap
      bestOffset = offset
    }
  }
  for (const word of words) consider(word.expressionText, word.runStartSeconds, word.runEndSeconds)
  for (const span of speech) consider(span.text, span.startSeconds, span.endSeconds)
  return nearest
}

function assertUsableAdjustment(machine, adjusted, asrByPath, windows, {
  source, rawSourceTokens, sourceTokens, previous, next: following, observedEdges, machinePaths,
  playbackAudioSha256, playbackPauses,
}, fail) {
  if (!Array.isArray(adjusted.occurrences) || machine.occurrences.length !== adjusted.occurrences.length) {
    fail(`${machine.segmentId}: usable adjustment must preserve occurrence count`)
  }
  for (const [i, occurrence] of machine.occurrences.entries()) {
    const next = adjusted.occurrences[i]
    const original = occurrence.playback
    const label = `${machine.segmentId} occurrence ${i + 1}`
    if (!Number.isFinite(next?.startSeconds) || !Number.isFinite(next?.endSeconds)
      || !Number.isFinite(adjusted.playback?.startSeconds) || !Number.isFinite(adjusted.playback?.endSeconds)) {
      fail(`${label}: usable adjustment requires occurrence bounds`)
    }
    // The teacher player uses group playback, which can extend past the occurrences.
    const start = i === 0 ? Math.min(next.startSeconds, adjusted.playback.startSeconds) : next.startSeconds
    const end = i === machine.occurrences.length - 1
      ? Math.max(next.endSeconds, adjusted.playback.endSeconds) : next.endSeconds
    if (original.startSeconds - start > 1 + 1e-9 || end - original.endSeconds > 1 + 1e-9) {
      fail(`${label}: usable adjustment cannot widen more than 1 second per edge`)
    }
    const originalStreams = occurrence.evidencePaths.filter(path => machinePaths.has(path))
      .map(path => ({ path, words: asrByPath.get(path)?.words ?? [] }))
    const edges = [
      ['start', 'startSeconds', i === 0, { startSeconds: start, endSeconds: original.startSeconds },
        word => word.startBoundary && Math.abs(word.runStartSeconds - occurrence.startSeconds) <= 1e-9],
      ['end', 'endSeconds', i === machine.occurrences.length - 1, { startSeconds: original.endSeconds, endSeconds: end },
        word => word.endBoundary && Math.abs(word.runEndSeconds - occurrence.endSeconds) <= 1e-9],
    ]
    for (const [side, key, outer, extension, atMachineEdge] of edges) {
      const inward = side === 'start' ? (cut, from) => cut > from : (cut, from) => cut < from
      const cuts = [[next[key], original[key]]]
      if (outer && (adjusted.playback[key] !== next[key] || machine.playback[key] !== original[key])) {
        cuts.push([adjusted.playback[key], machine.playback[key]])
      }
      const narrowed = cuts.filter(([cut, from]) => inward(cut, from))
      const widened = extension.startSeconds < extension.endSeconds
      if (!narrowed.length && !widened) continue
      if (narrowed.length) {
        for (const word of observedEdges[side]) {
          if (machinePaths.has(word.path)) continue
          const { audioSha256, window, recordWindow } = asrByPath.get(word.path)
          if (audioSha256 !== playbackAudioSha256) {
            fail(`${label} ${side}: supplemental ASR does not match bound playback audio`)
          }
          if (recordWindow?.startSeconds !== window.startSeconds || recordWindow?.endSeconds !== window.endSeconds) {
            fail(`${label} ${side}: supplemental ASR window bounds do not match the descriptor`)
          }
        }
      }
      const anchors = originalStreams.flatMap(({ path, words }) => words.filter(atMachineEdge).map(word => ({ ...word, path })))
      const nearestByAnchor = new Map()
      const matchesAnchor = (span, path, original) => {
        if (!samePronunciation(span, path, original)) return false
        if (path === original.path) return true
        if (!nearestByAnchor.has(original)) nearestByAnchor.set(original, new Map())
        const windows = nearestByAnchor.get(original)
        if (!windows.has(path)) windows.set(path, nearestCrossWindowRun(original, asrByPath.get(path)))
        const nearest = windows.get(path)
        return nearest?.startSeconds === span.startSeconds && nearest.endSeconds === span.endSeconds
      }
      const [near, far] = side === 'start' ? ['runStartSeconds', 'runEndSeconds'] : ['runEndSeconds', 'runStartSeconds']
      for (const [cut, from] of narrowed) {
        if (!playbackPauses().some(pause => pause.startSeconds < cut && cut < pause.endSeconds)) {
          fail(`${label} ${side}: narrowed boundary is outside measured silence`)
        }
        const removed = { startSeconds: Math.min(cut, from), endSeconds: Math.max(cut, from) }
        // A wide ASR run can cover both a quiet gap and the first/last word.
        // Only an independent observation of that same run can refine its edge.
        const corrected = anchors.filter(anchor => inward(cut, anchor[near]) && inward(anchor[far], cut)
          && observedEdges[side].some(word => word.path !== anchor.path && !inward(cut, word[key])
            && edgeWordText(word.text) === edgeWordText(anchor.expressionText)
            && listeningAsrWindowsCover([asrByPath.get(word.path).window], removed)
            && matchesAnchor(word, word.path, anchor)))
        if (!anchors.length || anchors.some(anchor => inward(cut, anchor[near]) && !corrected.includes(anchor))
          || [...asrByPath].some(([path, { words, speech, segmentSpeech }]) => words.some(word =>
            inward(cut, word[near]) && inward(word[far], from)
            && (sourceTokens.has(word.token) || rawListeningWords(word.rawRunText).some(token => rawSourceTokens.has(token)))
            && !corrected.some(anchor => anchor.path === path && anchor.runId === word.runId))
            || [...segmentSpeech, ...speech.filter(span => span.rawRun || span.startSeconds === span.endSeconds)].some(span => {
              const overlaps = span.startSeconds === span.endSeconds
                ? removed.startSeconds <= span.startSeconds && span.startSeconds <= removed.endSeconds
                : span.startSeconds < removed.endSeconds && span.endSeconds > removed.startSeconds
              if (!overlaps) return false
              const raw = rawListeningWords(span.text)
              // The original run remains evidence when no normalized unit covers it.
              if (span.rawRun && raw.length && words.some(word => word.runStartSeconds <= span.startSeconds
                && word.runEndSeconds >= span.endSeconds
                && ` ${rawListeningWords(word.rawRunText).join(' ')} `.includes(` ${raw.join(' ')} `))) return false
              return normalizeListeningUnits(span.text).some(unit => sourceTokens.has(unit.token))
                || raw.some(token => rawSourceTokens.has(token))
            }))) {
          fail(`${label} ${side}: narrowed range may remove source speech`)
        }
      }
      if (!widened) continue
      if (!listeningAsrWindowsCover(windows, extension)) {
        fail(`${label} ${side}: ASR evidence does not cover the widened range`)
      }
      const boundaryWords = new Set(anchors.map(word => edgeWordText(word.expressionText)))
      const [boundaryWord] = boundaryWords
      const echo = boundaryWords.size === 1 && boundaryWord && !/\s/u.test(boundaryWord) ? boundaryWord : null
      const overlaps = span => span.endSeconds > span.startSeconds
        ? Math.max(span.startSeconds, extension.startSeconds) < Math.min(span.endSeconds, extension.endSeconds)
        : side === 'end'
          ? span.startSeconds > extension.startSeconds && span.startSeconds <= extension.endSeconds
          : span.startSeconds >= extension.startSeconds && span.startSeconds < extension.endSeconds
      const ownWords = side === 'end' ? source.slice(-2) : source.slice(0, 2)
      const neighbor = side === 'end' ? following?.[0] : previous?.at(-1)
      const originals = originalStreams.flatMap(({ path, words }) => words.flatMap((word, index) => {
        if (!atMachineEdge(word)) return []
        const pair = side === 'end' ? words.slice(Math.max(0, index - 1), index + 1) : words.slice(index, index + 2)
        return pair.map(original => ({ ...original, path }))
      }))
      const judged = observedEdges[side].filter(word => ownWords.includes(edgeWordText(word.text))
        && originals.some(original => edgeWordText(original.expressionText) === edgeWordText(word.text) && matchesAnchor(word, word.path, original)))
      for (const [path, { words, speech }] of asrByPath) {
        const conflicts = (span, text) => {
          const token = edgeWordText(text)
          if (!overlaps(span)) return false
          if (token === 'text' || token === neighbor) return true
          if (token === echo && ownWords.includes(token) && anchors.some(word => matchesAnchor(span, path, word))) return false
          if (judged.some(word => word.path === path && edgeWordText(word.text) === token
            && word.startSeconds <= span.startSeconds && word.endSeconds >= span.endSeconds)) return false
          // A cropped window can report a different word within the same spoken syllables.
          // Only independent, timed source words can account for that part of the extension.
          if (!/^[a-z]+$/u.test(token)) return true
          // A competing same-word run cannot be rescued by another window's judgment.
          if (originals.some(original => original.path !== path && edgeWordText(original.expressionText) === token
            && samePronunciation(span, path, original)) && !originals.some(original =>
              edgeWordText(original.expressionText) === token && matchesAnchor(span, path, original))) return true
          const corroborating = judged.filter(word => word.path !== path)
          if (span.startSeconds === span.endSeconds) return !corroborating.some(word =>
            word.startSeconds <= span.startSeconds && word.endSeconds >= span.endSeconds)
          return !listeningAsrWindowsCover(corroborating, span)
        }
        if (words.some(word => conflicts(word, word.expressionText))
          || speech.some(span => conflicts(span, span.text))) {
          fail(`${label} ${side}: widened range contains other speech`)
        }
      }
    }
  }
}

const rawListeningWords = text => text.match(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)?.map(edgeWordText) ?? []

export function assertListeningRuleEvidence(value, review, transcript, asrByPath = new Map(), playbackPauses = () => []) {
  const fail = detail => { throw new Error(`Listening rule evidence: ${detail}`) }
  const allWindows = review.evidence.filter(file => file.kind === 'asr_window')
  // A supplemental window cited by the agent provides word times without rerunning the machine decision.
  const machinePaths = new Set(value?.rawEvidence?.map?.(file => file.path))
  const cited = new Set(review.method === 'agent_asr_comparison' ? review.groups.flatMap(group =>
    Object.values(group.boundaryJudgment ?? {}).flatMap(edge => edge?.words?.map?.(word => word.evidencePath) ?? [])) : [])
  if (!exactKeys(value, ['schemaVersion', 'rule', 'normalization', 'input', 'rawEvidence', 'groups', 'diagnostic'])
    || value.schemaVersion !== LISTENING_RULE_EVIDENCE_VERSION
    || !value.rule?.version || !value.rule?.normalizationVersion || !value.normalization
    || digestJson(value.input?.subject) !== digestJson(review.subject)
    || !Array.isArray(value.groups) || value.groups.length !== review.groups.length
    || !Array.isArray(value.rawEvidence)
    || digestJson(value.rawEvidence) !== digestJson(allWindows.filter(file => machinePaths.has(file.path) || !cited.has(file.path)))) {
    fail('invalid version, input or raw evidence binding')
  }
  for (const key of ['sourceTextSha256', 'materializationSha256', 'audioSha256',
    'silenceSha256', 'ruleCodeSha256', 'adapterSha256', 'instructionsSha256', 'questionsSha256']) {
    if (!/^sha256:[a-f0-9]{64}$/.test(value.input[key] || '')) fail(`missing ${key}`)
  }
  if (value.input.audioSha256 !== review.subject.playbackAudioSha256
    || value.input.sourceTextSha256 !== sha256(JSON.stringify(transcript))
    || digestJson(value.rule) !== digestJson(value.input.rule)
    || digestJson(value.normalization) !== digestJson(value.input.normalization)) fail('inconsistent rule/input binding')
  const windows = value.rawEvidence.map(file => file.window)
  const projected = new Map(transcript.map(group => [group.segmentId, projectListeningSpokenText(group, transcript).text]))
  const spoken = new Map([...projected].map(([segmentId, text]) => [segmentId, text
    .match(/[A-Za-z]+(?:['’][A-Za-z]+)*/gu)?.map(edgeWordText) ?? []]))
  for (const [i, group] of value.groups.entries()) {
    if (group.segmentId !== review.groups[i].segmentId
      || group.sourceText !== transcript.find(source => source.segmentId === group.segmentId)?.text
      || digestJson(group.questionNumbers) !== digestJson(review.groups[i].questionNumbers)
      || !['usable', 'blocked', 'review_required'].includes(group.decision)
      || !Array.isArray(group.issues) || !Array.isArray(group.engineAttempts)
      || Object.keys(group).some(key => ![...groupKeys, 'partialOccurrences', 'observedWindowBindings', 'engineAttempts'].includes(key))
      || group.engineAttempts.some(attempt => Object.keys(attempt).some(key =>
        ![...engineKeys, 'partialOccurrences', 'observedWindowBindings'].includes(key)))) fail('invalid group summary')
    const differs = review.method !== 'audio_source_comparison'
      && digestJson(listeningNavigationGroup(group)) !== digestJson(pick(review.groups[i],
      ['segmentId', 'questionNumbers', 'decision', 'playback', 'occurrences']))
    if (differs && (review.method === 'asr_source_comparison'
      || (review.method === 'agent_asr_comparison' && group.decision === 'blocked'))) fail('navigation differs from rule')
    if (review.method === 'agent_asr_comparison'
      && (differs || Object.hasOwn(review.groups[i], 'boundaryJudgment'))) {
      const observedEdges = { start: [], end: [] }
      const basis = review.groups[i].boundaryJudgment
      const nonempty = text => typeof text === 'string' && text.trim().length > 0
      if (!exactKeys(basis, ['start', 'end'])) fail('missing agent ASR boundary basis')
      for (const [side, edge] of Object.entries(basis)) {
        if (!exactKeys(edge, ['sourceText', 'words']) || !nonempty(edge.sourceText)
          || !Array.isArray(edge.words) || !edge.words.length) fail('missing agent ASR boundary basis')
        for (const word of edge.words) {
          if (!exactKeys(word, ['text', 'startSeconds', 'endSeconds', 'evidencePath'])
            || !nonempty(word.text) || !Number.isFinite(word.startSeconds) || !Number.isFinite(word.endSeconds)
            || word.startSeconds < 0 || word.endSeconds <= word.startSeconds
            || word.endSeconds > review.subject.durationSeconds
            || !review.evidence.some(file => file.kind === 'asr_window' && file.path === word.evidencePath)) {
            fail('invalid agent ASR boundary basis')
          }
          if (!machinePaths.has(word.evidencePath)) {
            const key = side === 'start' ? 'startSeconds' : 'endSeconds'
            const candidate = review.groups[i].playback?.[key], original = group.playback?.[key]
            if (group.decision !== 'usable' || !Number.isFinite(candidate) || candidate === original) {
              fail('supplemental ASR requires a widened usable edge or a narrowed usable edge')
            }
          }
          const nearby = side === 'start' ? word.startSeconds - review.groups[i].playback?.startSeconds
            : review.groups[i].playback?.endSeconds - word.endSeconds
          const observed = asrByPath.get(word.evidencePath)?.words.find(observed => observed.rawRunText === word.text
            && Math.abs(observed.runStartSeconds - word.startSeconds) <= 0.05 + 1e-9
            && Math.abs(observed.runEndSeconds - word.endSeconds) <= 0.05 + 1e-9)
          if (!(nearby >= 0 && nearby <= 1.5) || !observed) fail('agent ASR boundary word missing or far from playback')
          observedEdges[side].push({ text: word.text, path: word.evidencePath,
            startSeconds: observed.runStartSeconds, endSeconds: observed.runEndSeconds })
        }
      }
      if (differs && group.decision === 'usable') assertUsableAdjustment(group, review.groups[i], asrByPath, windows, {
        source: spoken.get(group.segmentId),
        rawSourceTokens: new Set(rawListeningWords(projected.get(group.segmentId))),
        sourceTokens: new Set(normalizeListeningUnits(projected.get(group.segmentId)).map(unit => unit.token)),
        previous: spoken.get(value.groups[i - 1]?.segmentId),
        next: spoken.get(value.groups[i + 1]?.segmentId), observedEdges, machinePaths,
        playbackAudioSha256: value.input.audioSha256, playbackPauses,
      }, fail)
    }
  }
  const d = value.diagnostic
  if (!exactKeys(d, ['schemaVersion', 'path', 'encoding', 'sha256', 'byteLength', 'decodedSha256', 'decodedByteLength'])
    || d.schemaVersion !== 'listening-diagnostics-v1' || d.path !== 'diagnostics.json.gz' || d.encoding !== 'gzip'
    || ![d.sha256, d.decodedSha256].every(hash => /^sha256:[a-f0-9]{64}$/.test(hash || ''))
    || ![d.byteLength, d.decodedByteLength].every(n => Number.isSafeInteger(n) && n > 0)) fail('invalid local diagnostic descriptor')
  return value
}

export function assertListeningUploadBudget(files) {
  let total = 0
  for (const file of files) {
    if (!Number.isSafeInteger(file.byteLength) || file.byteLength <= 0 || file.byteLength > LISTENING_FILE_BUDGET) {
      throw new Error(`IMPORT_REVIEW_SIZE_INVALID: ${file.path} (${file.byteLength} bytes; max ${LISTENING_FILE_BUDGET})`)
    }
    total += file.byteLength
  }
  if (total > LISTENING_BUNDLE_BUDGET) throw new Error(`IMPORT_REVIEW_SIZE_INVALID: bundle ${total} bytes; max ${LISTENING_BUNDLE_BUDGET}`)
}
