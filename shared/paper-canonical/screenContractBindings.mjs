import { resolveCanonicalAuthority } from './authority.mjs'
import { resolveConsumerContract } from './consumers.mjs'

export function assertScreenContractBindings({ authorityRef, consumerContractRef }) {
  if (authorityRef !== undefined && !resolveCanonicalAuthority(authorityRef).ok) {
    throw new Error('Canonical consumption authority is unavailable')
  }
  if (consumerContractRef !== undefined && (
    consumerContractRef?.id !== 'screen' || !resolveConsumerContract(consumerContractRef).ok
  )) {
    throw new Error('Canonical screen consumer contract is unavailable')
  }
}
