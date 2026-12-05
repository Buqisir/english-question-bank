// BUB-368: the draft workbench preview (web fonts) of the last few layouts of
// each draft and product. Going back to a layout already shown (undo a
// removal, move a group back, toggle a page break off again) returns it
// without a render.
//
// Entries hold only the small web-font HTML, its page spans and page count,
// never the embedded-font HTML or the PDF: exports, print HTML and My Space
// keep reading the full render. Bounded per key and by total size (UTF-16
// bytes of the HTML). One web-font preview of a 16-group paper is roughly 0.5
// to 1.5 MB, so the default 64 MB holds the recent layouts of tens of drafts.
export const DRAFT_PREVIEW_HISTORY_PER_KEY = 4
export const DRAFT_PREVIEW_HISTORY_MAX_BYTES = 64 * 1024 * 1024

// A string built by slicing a larger one can keep the larger one alive (V8
// sliced and cons strings). The web-font preview is cut out of the ~32 MB
// embedded-font HTML, so store a flat copy that owns its characters.
function ownedCopy(text) {
  return Buffer.from(text, 'utf16le').toString('utf16le')
}

// The page spans are keyed by group ids matched out of that same ~32 MB HTML,
// so each id would keep the whole render alive too (about 64 MB per entry,
// BUB-365 load test). Store owned copies of the ids.
function ownedPageSpans(pageSpans) {
  return pageSpans instanceof Map
    ? new Map([...pageSpans].map(([groupId, pages]) => [ownedCopy(groupId), pages]))
    : pageSpans
}

export function createDraftPreviewHistory({ perKey = DRAFT_PREVIEW_HISTORY_PER_KEY,
  maxBytes = DRAFT_PREVIEW_HISTORY_MAX_BYTES } = {}) {
  // key -> entries, newest first. Map order is least recently used first.
  const byKey = new Map()
  let bytes = 0

  function touch(key, entries) {
    byKey.delete(key)
    byKey.set(key, entries)
  }

  function find(key, signature) {
    const entries = byKey.get(key)
    const index = entries?.findIndex(entry => entry.signature === signature) ?? -1
    if (index === -1) return undefined
    const [entry] = entries.splice(index, 1)
    entries.unshift(entry)
    touch(key, entries)
    return entry
  }

  // `makeHtml` runs only when the layout is not stored yet.
  function add(key, { signature, pageCount, pageSpans }, makeHtml) {
    const existing = find(key, signature)
    if (existing) return existing
    const html = ownedCopy(makeHtml())
    const stored = { signature, html, pageCount, pageSpans: ownedPageSpans(pageSpans), bytes: html.length * 2 }
    const entries = byKey.get(key) ?? []
    entries.unshift(stored)
    bytes += stored.bytes
    touch(key, entries)
    while (entries.length > perKey) bytes -= entries.pop().bytes
    // Evict the oldest entry of the least recently used key, never the entry
    // just added (it is the newest entry of the most recently used key).
    while (bytes > maxBytes) {
      const [oldestKey, oldest] = byKey.entries().next().value
      if (oldestKey === key && oldest.length === 1) break
      bytes -= oldest.pop().bytes
      if (!oldest.length) byKey.delete(oldestKey)
    }
    return stored
  }

  function stats() {
    let entries = 0
    for (const list of byKey.values()) entries += list.length
    return { keys: byKey.size, entries, bytes, maxBytes, perKey }
  }

  return { find, add, stats }
}
