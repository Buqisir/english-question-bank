// 拆页: takes a sealed review bundle apart into content-addressed pages and a catalog, then binds them
// again at once. It hands nothing back unless every byte came out the same.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileIdentity } from '../../server/paper-canonical/contentReuse.mjs'
import { LEGACY_OCR_SOURCE_REFERENCES_PRODUCER_VERSION } from '../../server/paper-import/sourceReferenceSemantics.mjs'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { BINDER_VERSION, bindPaper, catalogBytes, tableDigest } from './bind.mjs'
import { SINGLE_PAGES, pageBytes, tidyCatalog } from './forms.mjs'
import { checkKeptFile, namedFiles, sealKeptFile } from './kept-files.mjs'
import { COUNTED_LISTS, OWNERSHIP_TABLE_VERSION, WORKSPACE_ONLY } from './ownership-table.mjs'
import {
  CATALOG_VERSION, CONFIRMATION, MANIFEST, MATERIALIZATION, PAGE_VERSION, PRODUCTS, REFERENCES,
  addPositions, checkIds, groupWithTask, keptRule, listOwner, makeModel, orderList, ownOrder, pageId, refuse, refuseUnregistered,
  relativeElement, readStyle, same, seal, tableOf,
} from './pages.mjs'
import { Recompute } from './recompute.mjs'

const filesUnder = (root, prefix = '') => readdirSync(path.join(root, prefix), { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? filesUnder(root, `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`])

function checkSealed(dir, manifest) {
  if (manifest.schemaVersion !== 'web-import-review-bundle-v3') refuse(`封存包的 schemaVersion 是 ${manifest.schemaVersion ?? '（没写）'}，只拆 web-import-review-bundle-v3，整本留着`)
  const named = new Set(manifest.files.map(file => file.path))
  for (const file of filesUnder(dir)) if (!named.has(file) && !WORKSPACE_ONLY.some(prefix => file.startsWith(prefix))) refuse(`封存清单没有列 ${file}`)
  for (const file of manifest.files) {
    const found = fileIdentity(path.join(dir, file.path))
    if (found.byteLength !== file.byteLength || found.sha256 !== file.sha256) refuse(`${file.path} 和封存清单对不上`)
  }
}

/** The catalog says so when the PDFs were typeset from an earlier text, which the PDF list records (BUB-766). */
export function splitPaper({ dir, manifest, objects, verify = true }) {
  checkSealed(dir, manifest)
  const { paperId } = manifest
  const files = manifest.files.map(file => file.path)
  const values = new Recompute({ dir, paperId, files })
  const pages = new Map()
  const page = id => {
    if (!pages.has(id)) pages.set(id, { schemaVersion: PAGE_VERSION, paperId, kind: id.split(' ')[0], key: id.startsWith('group ') ? id.slice(6) : id, fields: {}, files: [] })
    return pages.get(id)
  }
  const catalogFields = {}
  const store = (id, file, where, value) => { (((id === 'catalog' ? catalogFields : page(id).fields)[file]) ??= {})[where] = value }

  const texts = new Map(files.filter(file => !keptRule(file)).map(file => { tableOf(file); return [file, readFileSync(path.join(dir, file), 'utf8')] }))
  const parsed = new Map([...texts].map(([file, text]) => [file, JSON.parse(text)]))
  const authority = values.adoptAuthority(manifest.candidateDigest)

  const materialization = parsed.get(MATERIALIZATION)
  const model = makeModel(paperId, materialization.groups, new Map(materialization.groups.map(group =>
    [group.groupId, materialization.answers.filter(answer => group.questions.some(question => question.questionId === answer.questionId))])))
  model.references = parsed.get(REFERENCES)?.groups ?? refuse('缺 source-references-v1.json，整本留着不拆')
  model.visuals = materialization.sourceCoverage.visuals
  addPositions(model, materialization, () => values.json(CONFIRMATION))
  for (const groupId of model.order) page(pageId('group', groupId))
  for (const kind of SINGLE_PAGES) page(kind)

  const check = ({ where, recipe, sibling, value }) => {
    if (digestJson(values.value(recipe, sibling) ?? null) !== digestJson(value ?? null)) refuse(`${where} 该等于现算的 ${recipe}，实际不等`)
  }
  const current = Object.fromEntries(['sourceDigest', 'candidateDigest', 'materializationDigest', 'materializationSha256'].map(name => [name, values.value(name)]))
  if (parsed.has('listening-review-v1.json')) current.transcriptDigest = values.value('transcriptDigest')
  // A file kept as it is stays on disk until its turn: recordings and scans would add up to hundreds of MB here.
  const sealedFiles = new Map()
  const sealedFile = file => {
    if (!sealedFiles.has(file)) {
      const rule = keptRule(file) ?? refuseUnregistered(`文件 ${file}`)
      const bytes = file.endsWith('.json') ? readFileSync(path.join(dir, file)) : null
      const sealed = bytes ? sealKeptFile(file, rule, bytes, current) : {}
      sealedFiles.set(file, sealed.bytes === bytes ? { ...sealed, bytes: null } : sealed)
    }
    return sealedFiles.get(file)
  }
  const putKept = file => objects.putFile ? objects.putFile(path.join(dir, file)) : objects.put(readFileSync(path.join(dir, file)))
  const follows = file => Boolean(sealedFile(file).computed)
  const styles = new Map(), counts = {}
  for (const [file, value] of parsed) {
    const { root, home } = tableOf(file)
    const keys = {}
    const homePage = () => pageId('group', home === 'target-group' ? value.targetGroups?.[0] : groupWithTask(model, home))
    const take = (node, item, where) => {
      keys[where] = Object.keys(item)
      for (const [key, part] of Object.entries(item)) {
        const child = node.fields.get(key) ?? refuseUnregistered(`字段 ${file}${where}/${key}`)
        const at = `${where}/${key}`
        if (child.recipe && !child.stored) check({ where: `${file}${at}`, recipe: child.recipe, value: part })
        else if (child.mixed) take(child, part, at)
        else if (child.split) {
          const owned = new Map()
          for (const element of part) {
            const owner = listOwner(model, child.split, element)
            owned.set(owner, [...owned.get(owner) ?? [], element])
          }
          const entries = [...pages.keys()].flatMap(id => (owned.get(id) ?? []).map(element => ({ element, page: id })))
          const listed = ownOrder(model, child.split, entries, part)
          if (listed) (page('cover').listOrder ??= {})[`${file}${at}`] = model.listOrder[`${file}${at}`] = listed
          if (!same(orderList(model, child.split, entries, `${file}${at}`), part)) refuse(`${file}${at} 的次序不是规则排出来的次序`)
          counts[`${file} ${at}`] = part.length
          for (const [id, elements] of owned) store(id, file, at, elements.map(element => relativeElement(model, child.split, seal(child.items ?? {}, element, `${file}${at}`, check, follows))))
        } else {
          if (COUNTED_LISTS[file]?.includes(at)) counts[`${file} ${at}`] = part.length
          store(child.owner === 'group' || !child.owner ? homePage() : child.owner, file, at, seal(child, part, `${file}${at}`, check, follows))
        }
      }
    }
    take(root, value, '')
    styles.set(file, { ...readStyle(file, texts.get(file), value), keys })
  }
  page('cover').groupOrder = model.order

  const { root } = tableOf(MANIFEST)
  for (const [key, value] of Object.entries(manifest)) {
    const node = root.fields.get(key) ?? refuse(`归属表没有登记封存清单的 ${key}`)
    if (!node.recipe) store('catalog', MANIFEST, `/${key}`, value)
  }

  for (const file of files.filter(entry => keptRule(entry))) {
    const { owner } = keptRule(file)
    const id = owner !== 'group' ? owner : [...pages.keys()].find(entry => entry.startsWith('group ') && namedFiles('group', pages.get(entry).fields).has(file)) ?? refuse(`${file} 归哪个题组判定不了`)
    checkKeptFile(id, page(id).fields, file)
    const { bytes, ...notes } = sealedFile(file)
    page(id).files.push({ path: file, ...(bytes ? objects.put(bytes) : putKept(file)), ...notes })
  }
  for (const [id, { fields }] of pages) if (id !== 'source') checkIds(model, id, fields)

  const catalog = tidyCatalog({
    schemaVersion: CATALOG_VERSION, paperId, binderVersion: BINDER_VERSION, ownershipTable: { version: OWNERSHIP_TABLE_VERSION, sha256: tableDigest }, authority,
    ...(Object.hasOwn(parsed.get(REFERENCES), 'producerVersion') ? {} : { replayReferencesAs: LEGACY_OCR_SOURCE_REFERENCES_PRODUCER_VERSION }),
    counts, fields: catalogFields,
    pages: [...pages.values()].map(entry => ({ kind: entry.kind, key: entry.key, ...objects.put(pageBytes(entry)) })),
    files: manifest.files.map(({ path: file, sha256: digest, byteLength }) => ({ path: file, sha256: digest, byteLength, ...styles.get(file) })),
    bundleDigest: manifest.bundleDigest,
    ...(parsed.get(PRODUCTS)?.behind ? { pdfBehind: true } : {}),
  })
  if (verify) verifyBound({ dir, manifest, catalog, objects })
  return { catalog, pages, authority }
}

/** Binds the pages in an empty directory and compares every file with the sealed bundle, byte for byte. */
export function verifyBound({ dir, manifest, catalog, objects, workDir = path.dirname(path.resolve(objects.directory)), ...how }) {
  const scratch = mkdtempSync(path.join(workDir, 'loose-leaf-check-'))
  try {
    const out = path.join(scratch, 'bundle')
    const { manifest: bound } = bindPaper({ catalogBytes: catalogBytes(catalog), objects, out, ...how })
    if (digestJson(bound) !== digestJson(manifest)) refuse('装回的封存清单和原来不同')
    const made = filesUnder(out)
    if (made.length !== manifest.files.length) refuse('装回的文件数和原来不同')
    for (const file of manifest.files) if (!readFileSync(path.join(out, file.path)).equals(readFileSync(path.join(dir, file.path)))) refuse(`装回的 ${file.path} 和原来不是逐字节相同`)
  } finally { rmSync(scratch, { recursive: true, force: true }) }
}
