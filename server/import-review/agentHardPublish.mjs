// Walkthrough agent tiered hard publication (docs/cuts/agent-soft-publish/spec.md S8 / D8,
// Owner 2026-12-09). The server, not the caller, decides whether a repaired revision of a
// public paper only changed what an agent may publish: lecture analysis, layout and PDFs,
// and small spelling fixes in visible text. Everything else stays with the Owner (S3).
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { digestJson, stableStringify } from '../../shared/paper-canonical/stable.mjs'
import { getCurrentCanonicalPublication } from '../paper-import/publisher.mjs'

function hardPublishError(code, message, status, extra = {}) {
  return Object.assign(new Error(message), { code, status, ...extra })
}

// Visible prose where a spelling fix is allowed. Answers, model answers, ids, numbers,
// labels, media digests and every other leaf are locked.
const TEXT_KEYS = new Set(['text', 'stem', 'title', 'instruction'])
// Free to change: lecture analysis and layout; `paper` carries the new asset version.
const FREE_TOP_LEVEL = new Set(['analysis', 'layoutTree', 'paper', 'schemaVersion'])
export const AGENT_HARD_PUBLISH_LIMITS = Object.freeze({ wordsPerString: 2, charsPerWord: 3, editsPerPaper: 20 })

function editDistance(a, b) {
  const x = [...a], y = [...b]
  let previous = Array.from({ length: y.length + 1 }, (_, index) => index)
  for (let i = 1; i <= x.length; i++) {
    const row = [i]
    for (let j = 1; j <= y.length; j++) {
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1))
    }
    previous = row
  }
  return previous[y.length]
}

// A spelling fix keeps the word count, changes at most two words by at most three
// characters each, and never touches digits (question numbers, years, amounts).
export function spellingEdit(before, after) {
  const a = before.trim().split(/\s+/u), b = after.trim().split(/\s+/u)
  if (a.length !== b.length) return null
  const changed = []
  for (let index = 0; index < a.length; index++) {
    if (a[index] === b[index]) continue
    if (/\d/u.test(a[index]) || /\d/u.test(b[index])) return null
    const distance = editDistance(a[index], b[index])
    if (distance > AGENT_HARD_PUBLISH_LIMITS.charsPerWord) return null
    changed.push({ from: a[index], to: b[index] })
  }
  return changed.length <= AGENT_HARD_PUBLISH_LIMITS.wordsPerString ? changed : null
}

// Compares the public asset with the candidate asset. Returns { allowed, locked, edits }:
// `locked` lists the first paths that changed outside the allowed categories.
export function classifyAgentHardPublication(current, candidate) {
  const locked = [], edits = []
  const lock = (where, why) => { if (locked.length < 20) locked.push(`${where || '(root)'}: ${why}`) }
  function walk(a, b, where, key) {
    if (locked.length >= 20) return
    if (typeof a === 'string' && typeof b === 'string') {
      if (a === b) return
      const fix = TEXT_KEYS.has(key) ? spellingEdit(a, b) : null
      if (!fix) { lock(where, TEXT_KEYS.has(key) ? 'text changed beyond a spelling fix' : 'locked value changed'); return }
      for (const change of fix) edits.push({ path: where, ...change })
      return
    }
    if (Array.isArray(a) || Array.isArray(b)) {
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) { lock(where, 'list changed'); return }
      a.forEach((item, index) => walk(item, b[index], `${where}[${index}]`, key))
      return
    }
    if (a && b && typeof a === 'object' && typeof b === 'object') {
      const keys = Object.keys(a)
      if (keys.length !== Object.keys(b).length || keys.some(name => !Object.hasOwn(b, name))) { lock(where, 'fields changed'); return }
      for (const name of keys) {
        if (!where && FREE_TOP_LEVEL.has(name)) continue
        walk(a[name], b[name], where ? `${where}.${name}` : name, name)
      }
      return
    }
    if (!Object.is(a, b)) lock(where, 'locked value changed')
  }
  if (!current || typeof current !== 'object' || !candidate || typeof candidate !== 'object') {
    return { allowed: false, locked: ['(root): asset unreadable'], edits }
  }
  walk(current, candidate, '', null)
  if (edits.length > AGENT_HARD_PUBLISH_LIMITS.editsPerPaper) lock('', `${edits.length} spelling edits exceed ${AGENT_HARD_PUBLISH_LIMITS.editsPerPaper}`)
  return { allowed: locked.length === 0, locked, edits }
}

const ALLOWED_KEYS = new Set(['bundleDigest', 'rendererBuildId', 'walkReport', 'walkReportSha256'])

// The walk report is the agent's record that the candidate passed the walkthrough
// script. The server binds it to this paper and revision and keeps its digest.
export function agentHardPublishInput(input, paperId, revisionId) {
  const invalid = message => hardPublishError('AGENT_HARD_PUBLISH_INPUT_INVALID', message, 400)
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalid('Hard publication needs a JSON object')
  const unknown = Object.keys(input).filter(key => !ALLOWED_KEYS.has(key))
  if (unknown.length) throw invalid(`Unsupported fields: ${unknown.join(', ')}`)
  for (const key of ['bundleDigest', 'rendererBuildId', 'walkReportSha256']) {
    if (typeof input[key] !== 'string' || !input[key] || input[key].length > 200) throw invalid(`Requires ${key}`)
  }
  const report = input.walkReport
  if (!report || typeof report !== 'object' || Array.isArray(report)) throw invalid('Requires walkReport')
  const digest = digestJson(report)
  if (digest !== input.walkReportSha256) throw invalid('walkReportSha256 does not match walkReport')
  if (report.paperId !== paperId || report.revisionId !== revisionId) {
    throw hardPublishError('AGENT_HARD_PUBLISH_WALK_MISMATCH', 'The walk report is for another paper or revision', 409)
  }
  if (report.blockers !== 0 || report.layoutFailures !== 0) {
    throw hardPublishError('AGENT_HARD_PUBLISH_WALK_NOT_CLEAN', 'The walk report still has blockers or layout failures', 409)
  }
  if (Buffer.byteLength(stableStringify(report)) > 16_384) throw invalid('walkReport is too large')
  return { publish: { intent: 'publish', targetVisibility: 'public', bundleDigest: input.bundleDigest,
    rendererBuildId: input.rendererBuildId }, walkReport: report, walkReportSha256: digest }
}

export function assertAgentHardPublishAllowed(classification) {
  if (!classification.allowed) {
    throw hardPublishError('AGENT_HARD_PUBLISH_OWNER_REQUIRED',
      'This revision changes more than lecture, layout or spelling; the Owner promotes it', 409,
      { details: { locked: classification.locked } })
  }
}

// Shared by both promotion services: validate, classify against the current public
// version, and record the request before the publication starts.
export function prepareAgentHardPublication({ store, openDatabase, paperAssetsDir, paperId, revisionId, input, actor }) {
  const parsed = agentHardPublishInput(input, paperId, revisionId)
  const db = openDatabase({ readOnly: true })
  let current
  try { current = getCurrentCanonicalPublication(db, paperId) } finally { db.close() }
  if (current?.visibility !== 'public') {
    throw hardPublishError('AGENT_HARD_PUBLISH_NOT_PUBLIC', 'Only a repair of a public paper; the Owner publishes a new paper', 409)
  }
  const currentAsset = JSON.parse(readFileSync(path.join(paperAssetsDir, paperId, 'versions', current.versionName, 'paper-asset.json'), 'utf8'))
  const candidateAsset = store.productPreviewForRevision(revisionId).preview.paperAsset
  const classification = { ...classifyAgentHardPublication(currentAsset, candidateAsset), fromVersion: current.versionName }
  assertAgentHardPublishAllowed(classification)
  const receipt = { paperId, revisionId, actor, classification, walkReportSha256: parsed.walkReportSha256, walkReport: parsed.walkReport }
  store.recordAgentHardPublication({ ...receipt, status: 'requested' })
  return { publish: parsed.publish, settle: result => store.recordAgentHardPublication({ ...receipt,
    operationId: result?.operationId ?? null, status: result?.status ?? 'unknown' }), classification }
}
