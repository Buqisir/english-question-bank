// 读发布版试卷的几个入口。
import {
  withBankPublicationSnapshot, requestBankPublicationSnapshot, hasPublicationRequest, runSynchronousBankRead,
  requireReadablePublication,
} from './visibility.mjs'
import { completeCanonicalPrepare, createCanonicalConsumerRuntime } from './consumerRuntime.mjs'
import { paperAssetsDir } from '../config.mjs'
import { openDatabase } from '../user-data/bankDatabase.mjs'
import { withQuestionGroupWorkset } from '../question-bank/printReady.mjs'

function withCanonicalConsumerRuntime(callback) {
  const snapshot = requestBankPublicationSnapshot()
  const db = snapshot?.db ?? openDatabase()
  try {
    return callback(createCanonicalConsumerRuntime({
      rootDir: paperAssetsDir,
      db,
    }))
  } finally {
    if (!snapshot) db.close()
  }
}

export function loadCanonicalConsumption(input, onValidatedSource) {
  return withCanonicalConsumerRuntime((runtime) => runtime.load(input, onValidatedSource))
}

// BUB-503: a cold canonical validation (seconds of hashing and base64 checks on
// a large paper) runs in a worker before `action`, whose synchronous load then
// hits the validation cache. Visibility is checked first; any failure leaves the
// synchronous load to validate in full as before. Inside a request, prepare and
// action share one bank connection and read snapshot (one open per request).
export async function withPreparedCanonicalConsumption(input, action, { includeScreenSource = false } = {}) {
  const plan = () => {
    try {
      return withCanonicalConsumerRuntime((runtime) => runtime.planPrepare(input, { includeSource: includeScreenSource }))
    } catch {
      return null
    }
  }
  if (!hasPublicationRequest() || requestBankPublicationSnapshot()) {
    await completeCanonicalPrepare(plan())
    return action()
  }
  // The plan reads in one short snapshot that ends before the worker wait, so no
  // read transaction (or SHARED lock in rollback-journal mode) spans the wait.
  const db = openDatabase()
  try {
    await completeCanonicalPrepare(withBankPublicationSnapshot(db, plan))
    return withBankPublicationSnapshot(db, () => action())
  } finally {
    db.close()
  }
}

// BUB-495: opening a draft validates every source paper's publication. Each cold
// one is validated in the worker first (one at a time; failures are ignored).
// All plans read in one connection and one short snapshot; the waits share a budget,
// after which the remaining papers are left to the synchronous open.
export async function prepareCanonicalPapers(paperIds, consumerId, { budgetMs = 20_000 } = {}) {
  return prepareCanonicalTargets(paperIds.map(paperId => ({ paperId, consumerId })), { budgetMs })
}

// BUB-554: the same for any list of { paperId, consumerId, version?, includeSource? }
// (a route's canonicalTargets). Duplicates are prepared once.
export async function prepareCanonicalTargets(targets, { budgetMs = 20_000 } = {}) {
  const deadline = Date.now() + budgetMs
  const seen = new Set()
  const unique = []
  for (const target of targets) {
    if (!target || typeof target.paperId !== 'string' || typeof target.consumerId !== 'string') continue
    const key = [target.paperId, target.consumerId, target.version || '', target.includeSource ? 'source' : ''].join('\n')
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(target)
  }
  if (!unique.length) return
  const planAll = () => withCanonicalConsumerRuntime((runtime) => unique.map(({ paperId, consumerId, version = null, includeSource = false }) => {
    try {
      return runtime.planPrepare({ paperId, consumerId, version }, { includeSource })
    } catch {
      return null
    }
  }))
  let plans
  if (!hasPublicationRequest() || requestBankPublicationSnapshot()) plans = planAll()
  else {
    const db = openDatabase()
    try {
      plans = withBankPublicationSnapshot(db, planAll)
    } finally {
      db.close()
    }
  }
  for (const plan of plans) {
    if (Date.now() > deadline) break
    if (plan) await completeCanonicalPrepare(plan)
  }
}

// BUB-481: playback bytes need only the digest-bound playback descriptor.
export function loadPlaybackBinding(input) {
  return withCanonicalConsumerRuntime((runtime) => runtime.loadPlaybackBinding(input))
}

export function withReadablePaperGroupWorkset(input, action, { includeScreenSource = false } = {}) {
  return withQuestionGroupWorkset(null, (workset, db) => {
    const target = requireReadablePublication(input.paperId, input.version)
    if (target) workset.assertPublicationCoverage(input.paperId, target)
    let screenSource
    const consumption = loadCanonicalConsumption(input, includeScreenSource ? source => { screenSource = source } : undefined)
    return runSynchronousBankRead(action, { db, workset, consumption, publication: target, screenSource })
  })
}

export function resolveCanonicalConsumption(input) {
  return withCanonicalConsumerRuntime((runtime) =>
    runtime.resolveForItems(input))
}
