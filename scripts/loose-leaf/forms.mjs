// The one way to write a page and a catalog. A page is named by its sha256, so the same content must never have
// two spellings: "the name did not change" has to mean "the content did not change", and the other way round.
import { isObject, refuse, tableOf } from './pages.mjs'

export const SINGLE_PAGES = Object.freeze(['listening', 'cover', 'source', 'layout'])

const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const sorted = (value, map = item => item) => Object.fromEntries(Object.keys(value).sort(byCodeUnit).map(key => [key, map(value[key], key)]))
// Known keys in this order; a key nobody knows goes last, for the check that names it.
const inOrder = (value, keys) => Object.fromEntries([...keys.filter(key => Object.hasOwn(value, key)), ...Object.keys(value).filter(key => !keys.includes(key)).sort(byCodeUnit)].map(key => [key, value[key]]))

const PAGE_KEYS = ['schemaVersion', 'paperId', 'kind', 'key', 'groupOrder', 'listOrder', 'fields', 'files']
const KEPT_KEYS = ['path', 'sha256', 'byteLength', 'computed', 'kept']
const CATALOG_KEYS = ['schemaVersion', 'paperId', 'binderVersion', 'ownershipTable', 'authority', 'replayReferencesAs', 'counts', 'fields', 'pages', 'files', 'bundleDigest', 'pdfBehind']

/** The table's node for a stored fragment such as `/groups`. */
function nodeAt(file, where) {
  return where.split('/').slice(1).reduce((node, key) => node?.fields?.get(key), tableOf(file).root)
}
// An empty share of a dealt-out list says nothing, so it is not written.
const saysNothing = (file, where, value) => Array.isArray(value) && !value.length && Boolean(nodeAt(file, where)?.split)

function tidyKept(entry) {
  const { computed, kept, ...rest } = entry
  return inOrder({ ...rest, ...(computed && Object.keys(computed).length ? { computed: sorted(computed) } : {}), ...(kept?.length ? { kept: [...new Set(kept)].sort(byCodeUnit) } : {}) }, KEPT_KEYS)
}

/** The order inside a stored value is content and stays; only the wrapping has a rule. */
export function tidyPage(page) {
  const fields = {}
  for (const file of Object.keys(page.fields).sort(byCodeUnit)) {
    const parts = Object.entries(sorted(page.fields[file])).filter(([where, value]) => !saysNothing(file, where, value))
    if (parts.length) fields[file] = Object.fromEntries(parts)
  }
  return inOrder({ ...page, ...(page.listOrder ? { listOrder: sorted(page.listOrder) } : {}), fields, files: page.files.map(tidyKept).sort((a, b) => byCodeUnit(a.path, b.path)) }, PAGE_KEYS)
}

/** The order of pages and files is checked where it is known: pages follow the cover page, files the manifest. */
export function tidyCatalog(catalog) {
  return inOrder({ ...catalog, ownershipTable: inOrder(catalog.ownershipTable, ['version', 'sha256']),
    authority: inOrder(catalog.authority, ['manifestId', 'manifestVersion', 'manifestDigest']), counts: sorted(catalog.counts), fields: sorted(catalog.fields, parts => sorted(parts)),
    pages: catalog.pages.map(entry => inOrder(entry, ['kind', 'key', 'sha256', 'byteLength'])),
    files: catalog.files.map(entry => inOrder({ ...entry, ...(isObject(entry.keys) ? { keys: sorted(entry.keys) } : {}) }, ['path', 'sha256', 'byteLength', 'indent', 'newline', 'pointZero', 'keys'])),
  }, CATALOG_KEYS)
}

export const pageBytes = page => Buffer.from(JSON.stringify(tidyPage(page)))

export function parseExact(bytes, what) {
  let value
  try { value = JSON.parse(bytes.toString('utf8')) } catch { refuse(`${what} 读不出来`) }
  if (!isObject(value) || !Buffer.from(JSON.stringify(value)).equals(bytes)) refuse(`${what} 不是规定的写法`)
  return value
}

export function requireForm(value, tidy, what) {
  let wanted
  try { wanted = JSON.stringify(tidy(value)) } catch (error) { if (error.code === 'LOOSE_LEAF_REFUSED') throw error; refuse(`${what} 的格式不对`) }
  if (wanted !== JSON.stringify(value)) refuse(`${what} 不是规定的写法：字段、文件的次序不对，或写了空的一项`)
}
