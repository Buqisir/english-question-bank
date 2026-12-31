import data from 'virtual:eqb-paper-contracts'

export const { consumerContractRefs } = data
const byDigest = new Map(data.consumers.map(entry => [entry.ref.digest, entry]))

function find(ref) {
  const entry = byDigest.get(ref?.digest)
  return entry?.ref.id === ref?.id && entry?.ref.version === ref?.version ? entry : undefined
}

export function resolveConsumerContract(ref) {
  const entry = find(ref)
  return entry ? { ok: true, contract: entry.contract } : { ok: false, issues: [{
    code: 'CONSUMER_CONTRACT_UNAVAILABLE', message: 'Consumer Contract id, version, or digest is unknown',
  }] }
}

export function resolveConsumerPresentation(ref) {
  if (!ref) return null
  const entry = find(ref)
  if (!entry) throw Object.assign(new Error('Invalid presentation consumer contract'), { code: 'CANONICAL_CONSUMPTION_REJECTED' })
  return entry.presentation
}

export const consumerRendersApplicationDrawingArea = ref => find(ref)?.applicationDrawingArea === true
export const consumerRendersApplicationPromptFigures = ref => find(ref)?.applicationPromptFigures === true
export const consumerRendersReadingStemFigures = ref => find(ref)?.readingStemFigures === true
