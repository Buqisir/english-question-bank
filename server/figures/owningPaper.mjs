// BUB-559: which paper directory holds a group. The draft print path asked this by parsing
// every paper-asset.json until one matched, inside the request; a group that no paper holds
// read the whole library. The group's source row already names its paper, so that one is
// tried first, and only a group whose row names no matching paper still scans (logged).
import { existsSync, readdirSync } from 'node:fs'
import { requestPublicationReader } from '../paper-canonical/visibility.mjs'
import { syncLibraryScan } from '../search/libraryScan.mjs'

/** First non-null `probe(directoryName)`, starting with the paper the group's source row names. */
export function findOwningPaper(root, groupId, probe, { reader = requestPublicationReader() } = {}) {
  if (!root || !groupId || !existsSync(root)) return null
  let names
  try {
    names = readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)
  } catch { return null }
  let named = null
  try { named = reader?.groupPaperId?.(groupId) } catch { /* only a hint: without it the scan decides */ }
  if (named && names.includes(named)) {
    const found = probe(named)
    if (found) return found
  }
  return syncLibraryScan('group-owning-paper', () => {
    for (const name of names) {
      const found = name === named ? null : probe(name)
      if (found) return found
    }
    return null
  })
}
