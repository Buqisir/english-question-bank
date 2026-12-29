// The passage of a published paper: the paragraph joins (passageParagraphs.mjs) and the Canonical blocks they are read
// from. A server thread that needs only the joins imports passageParagraphs.mjs.

import { resolveCanonicalConsumerOccurrence, selectConsumerGroupMode } from '../paper-canonical/consumerProjection.mjs'

export * from './passageParagraphs.mjs'

/** One group's blocks in a whole-paper Consumption Plan, or null without a plan. A legacy selection throws, like the page. */
export function canonicalGroupBlocks(consumption, familyContractId, groupId) {
  if (!consumption) return null
  const input = { consumption, familyContractId, groupId }
  if (selectConsumerGroupMode(input).mode !== 'canonical') return null
  return resolveCanonicalConsumerOccurrence(input).content?.blocks ?? null
}
