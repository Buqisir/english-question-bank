// Changing a paper by its pages: replace one page, work out the digests again, write a new catalog.
import { bindPaper, catalogBytes, readCatalog, readPages } from './bind.mjs'
import { tidyCatalog } from './forms.mjs'
import { pageId, pageName, refuse } from './pages.mjs'

export const openPage = ({ catalog, objects, id }) => structuredClone(readPages(readCatalog(catalogBytes(catalog)), objects).get(id) ?? refuse(`没有 ${pageName(id)}`))

/** Stores a page as it is given (see `tidyPage`) and names it in a copy of the catalog. The copy cannot be bound until it is minted. */
export function withPage({ catalog, objects, page }) {
  const id = pageId(page.kind, page.key)
  const stored = objects.put(Buffer.from(JSON.stringify(page)))
  return { ...catalog, pages: catalog.pages.map(entry => (pageId(entry.kind, entry.key) === id ? { kind: page.kind, key: page.key, ...stored } : entry)) }
}

/**
 * Binds the draft into `out` and returns the catalog with its new digests. `pdfBehind` must say whether the
 * PDFs still show the earlier text; the binder refuses either answer when it is wrong. An edit that adds or
 * removes records of a list says so in `counts`, as `{ '<file> <field>': <new number> }`.
 */
export function mintCatalog({ draft, objects, out, pdfBehind = false, counts = {} }) {
  const { pdfBehind: _earlier, ...rest } = { ...draft, counts: { ...draft.counts, ...counts } }
  return bindPaper({ catalogBytes: catalogBytes(tidyCatalog(pdfBehind ? { ...rest, pdfBehind: true } : rest)), objects, out, mint: true })
}
