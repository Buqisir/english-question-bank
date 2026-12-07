// Agent soft publication (docs/cuts/agent-soft-publish/spec.md S1, Owner 2026-12-07).
// An import_agent session may publish the latest Candidate to staff only. The
// request is reduced to the exact Owner-publish shape with staff forced, so the
// existing publication gates, slot, idempotency and recovery apply unchanged.

function softPublishError(code, message, status) {
  return Object.assign(new Error(message), { code, status })
}

const ALLOWED_KEYS = new Set(['intent', 'bundleDigest', 'rendererBuildId', 'targetVisibility'])

export function agentSoftPublishInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw softPublishError('IMPORT_REVIEW_PROMOTION_INTENT_INVALID', 'Soft publication needs a JSON object', 400)
  }
  if (input.targetVisibility !== undefined && input.targetVisibility !== 'staff') {
    throw softPublishError('IMPORT_REVIEW_PROMOTION_VISIBILITY_FORBIDDEN', 'Agents may only publish to staff', 403)
  }
  const unknown = Object.keys(input).filter(key => !ALLOWED_KEYS.has(key))
  if (unknown.length) {
    throw softPublishError('IMPORT_REVIEW_PROMOTION_INTENT_INVALID', `Unsupported soft publication fields: ${unknown.join(', ')}`, 400)
  }
  if (input.intent !== 'publish') {
    throw softPublishError('IMPORT_REVIEW_PROMOTION_INTENT_INVALID', 'Soft publication requires intent "publish"', 400)
  }
  for (const key of ['bundleDigest', 'rendererBuildId']) {
    if (typeof input[key] !== 'string' || !input[key] || input[key].length > 200) {
      throw softPublishError('IMPORT_REVIEW_PROMOTION_INTENT_INVALID', `Soft publication requires ${key}`, 400)
    }
  }
  return { intent: 'publish', bundleDigest: input.bundleDigest, rendererBuildId: input.rendererBuildId, targetVisibility: 'staff' }
}

// Only a signed-in import account. Agent bearer tokens carry no account name and
// cannot be audited, so they are refused like every other identity.
export function agentSoftPublishActor(context) {
  const session = context?.session
  if (session?.accountKind !== 'import_agent' || typeof session.username !== 'string' || !session.username) return null
  return session.username
}

// The shipping token publishes public from an existing approval. An approval made
// for a staff publication (including an import account's soft publication) never
// stands in for the Owner's public approval, even if no promotion row exists yet.
// Consequence (review round 2): if the Owner publishes public from such an
// approval and it fails, recovery goes through the Owner's own retry, not the
// token's retry_ship.
export function assertShippableApproval(store, input) {
  const approval = typeof input?.revisionId === 'string' ? store.getRevision(input.revisionId)?.approval : null
  if (approval?.approvalTarget === 'staff' && approval.approvalId === input?.approvalId) {
    throw softPublishError('IMPORT_REVIEW_PROMOTION_APPROVAL_STAFF_ONLY',
      'This approval was made for a staff publication and cannot ship public', 403)
  }
}
