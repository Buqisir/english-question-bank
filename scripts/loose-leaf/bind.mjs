// 装订: puts a whole review bundle back together from a catalog and its pages, and nothing else.
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { nck1OcrEvidenceDigest } from '../../server/paper-import/nck1OcrSourceEvidence.mjs'
import { LEGACY_OCR_SOURCE_REFERENCES_PRODUCER_VERSION } from '../../server/paper-import/sourceReferenceSemantics.mjs'
import { pdfBindingProblem } from '../../server/paper-import/pdfBehind.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import * as table from './ownership-table.mjs'
import { SINGLE_PAGES, parseExact, requireForm, tidyCatalog, tidyPage } from './forms.mjs'
import { checkKeptFile, unsealKeptFile } from './kept-files.mjs'
import {
  CATALOG_VERSION, CONFIRMATION, LISTENING_REVIEW, MANIFEST, MATERIALIZATION, OCR_EVIDENCE, OCR_REPORT, PAGE_VERSION, PRODUCTS, REFERENCES, SPELLING,
  absoluteElement, addPositions, checkCorrections, checkGroups, checkIds, groupWithTask, isObject, makeModel, orderList,
  pageId, pageName, readStyle, refuse, same, tableOf, unseal, writeStyle,
} from './pages.mjs'
import { Recompute, findAuthority } from './recompute.mjs'

export const BINDER_VERSION = 'loose-leaf-binder-v1'
export const tableDigest = digestJson({ version: table.OWNERSHIP_TABLE_VERSION, files: table.JSON_FILES, manifest: table.MANIFEST_FIELDS,
  kept: table.KEPT_FILES, split: table.SPLIT_RULES, recipes: table.RECIPES, aliases: table.GROUP_ID_ALIASES, crossGroup: table.CROSS_GROUP_REFERENCES, counted: table.COUNTED_LISTS })
/** The binder and the table a catalog was made with, in one string. */
export const LOOSE_LEAF_PROGRAM = `${BINDER_VERSION} ${table.OWNERSHIP_TABLE_VERSION} ${tableDigest}`

function onlyKeys(value, required, optional, what) {
  if (!isObject(value)) refuse(`${what} 的格式不对`)
  const missing = required.filter(key => !Object.hasOwn(value, key))
  const extra = Object.keys(value).filter(key => !required.includes(key) && !optional.includes(key))
  if (missing.length || extra.length) refuse(`${what} ${missing.length ? `缺 ${missing.join('、')}` : `多了 ${extra.join('、')}`}`)
}

/** `anyTable` also reads a catalog made with another ownership table. Only the nightly comparison may ask for that. */
export function readCatalog(bytes, { anyTable = false } = {}) {
  const catalog = parseExact(bytes, '目录')
  onlyKeys(catalog, ['schemaVersion', 'paperId', 'binderVersion', 'ownershipTable', 'authority', 'counts', 'fields', 'pages', 'files', 'bundleDigest'], ['replayReferencesAs', 'pdfBehind'], '目录')
  if (catalog.schemaVersion !== CATALOG_VERSION) refuse(`目录格式版本是 ${catalog.schemaVersion}，这里只认 ${CATALOG_VERSION}`)
  if (catalog.binderVersion !== BINDER_VERSION) refuse(`目录要的装订程序是 ${catalog.binderVersion}，这里是 ${BINDER_VERSION}`)
  onlyKeys(catalog.ownershipTable, ['version', 'sha256'], [], '目录的归属表版本')
  if (!anyTable && (catalog.ownershipTable.version !== table.OWNERSHIP_TABLE_VERSION || catalog.ownershipTable.sha256 !== tableDigest)) refuse('目录要的归属表和现在的不是同一版')
  if (Object.hasOwn(catalog, 'pdfBehind') && catalog.pdfBehind !== true) refuse('目录的 pdfBehind 只能写 true')
  // Only the first producer left its version out, so no other one can stand in for it.
  if (Object.hasOwn(catalog, 'replayReferencesAs') && catalog.replayReferencesAs !== LEGACY_OCR_SOURCE_REFERENCES_PRODUCER_VERSION) refuse(`没写产出版本的范文文件只会是 ${LEGACY_OCR_SOURCE_REFERENCES_PRODUCER_VERSION} 出的，目录写的是 ${catalog.replayReferencesAs}`)
  requireForm(catalog, tidyCatalog, '目录')
  return catalog
}

/** Reads every page the catalog names. `supplied`, when given, is the exact set of pages and files that came with it. */
export function readPages(catalog, objects, supplied = null) {
  const pages = new Map(), used = new Set()
  for (const entry of catalog.pages) {
    onlyKeys(entry, ['kind', 'key', 'sha256', 'byteLength'], [], '目录里的一页')
    const id = pageId(entry.kind, entry.key)
    if (!table.PAGE_KINDS[entry.kind] || entry.kind === 'catalog') refuse(`目录里有不认识的页 ${entry.kind}`)
    if (entry.kind !== 'group' && entry.key !== entry.kind) refuse(`${pageName(id)} 的 key 写成了 ${entry.key}`)
    if (pages.has(id)) refuse(`${pageName(id)} 有两页`)
    const page = parseExact(objects.get(entry, pageName(id)), pageName(id))
    onlyKeys(page, ['schemaVersion', 'paperId', 'kind', 'key', 'fields', 'files'], ['groupOrder', 'listOrder'], pageName(id))
    if (page.schemaVersion !== PAGE_VERSION) refuse(`${pageName(id)} 的页格式版本不对`)
    if (page.paperId !== catalog.paperId) refuse(`${pageName(id)} 是 ${page.paperId} 的页`)
    if (page.kind !== entry.kind || page.key !== entry.key) refuse(`目录说是 ${pageName(id)}，内容却是 ${pageName(pageId(page.kind, page.key))}`)
    if (Object.hasOwn(page, 'groupOrder') !== (page.kind === 'cover')) refuse(`题组次序只在卷面页，${pageName(id)} 不对`)
    if (page.listOrder && (page.kind !== 'cover' || !isObject(page.listOrder) || !Object.values(page.listOrder).every(Array.isArray) || !Object.keys(page.listOrder).length)) refuse(`清单次序只在卷面页，${pageName(id)} 不对`)
    requireForm(page, tidyPage, pageName(id))
    pages.set(id, page)
    used.add(entry.sha256)
    for (const file of page.files) used.add(file.sha256)
  }
  for (const kind of SINGLE_PAGES) if (!pages.has(kind)) refuse(`缺 ${pageName(kind)}`)
  const order = pages.get('cover').groupOrder
  for (const groupId of order) if (!pages.has(pageId('group', groupId))) refuse(`缺 ${pageName(pageId('group', groupId))}`)
  if (new Set(order).size !== order.length) refuse('卷面页的题组次序有重复')
  if (pages.size !== order.length + SINGLE_PAGES.length) refuse('目录里多了卷面页没有列的题组页')
  if (!same([...pages.keys()], [...order.map(groupId => pageId('group', groupId)), ...SINGLE_PAGES])) refuse('目录里页的次序不是规定的次序')
  if (supplied) {
    for (const digest of supplied) if (!used.has(digest)) refuse(`多了一页，目录没有列 ${digest}`)
    for (const digest of used) if (!supplied.has(digest)) refuse(`少了一页 ${digest}`)
  }
  return pages
}

// Puts one JSON file together. Every fragment on every page has to be used exactly once.
export class Assembler {
  constructor(catalog, pages, follows) {
    this.catalog = catalog
    this.follows = follows
    this.pages = pages
    const order = pages.get('cover').groupOrder
    this.sequence = [...order.map(groupId => pageId('group', groupId)), ...SINGLE_PAGES]
    this.unused = new Set()
    const note = (id, fields) => { for (const [file, parts] of Object.entries(fields)) for (const where of Object.keys(parts)) this.unused.add(`${id}\n${file}\n${where}`) }
    note('catalog', catalog.fields)
    for (const [id, page] of pages) note(id, page.fields)
    const groupElement = (groupId, field) => pages.get(pageId('group', groupId)).fields[MATERIALIZATION]?.[field]
    const groups = order.map(groupId => {
      const own = groupElement(groupId, '/groups')
      if (!Array.isArray(own) || own.length !== 1 || own[0].groupId !== groupId) refuse(`${pageName(pageId('group', groupId))} 的正文不是这个题组的`)
      return own[0]
    })
    this.model = makeModel(catalog.paperId, groups, new Map(order.map(groupId => [groupId, groupElement(groupId, '/answers') ?? []])))
    this.model.references = order.flatMap(groupId => pages.get(pageId('group', groupId)).fields[REFERENCES]?.['/groups'] ?? [])
    this.model.visuals = order.flatMap(groupId => groupElement(groupId, '/sourceCoverage/visuals') ?? [])
    this.model.listOrder = pages.get('cover').listOrder ?? {}
    this.made = {}
    this.uncounted = new Set(Object.keys(catalog.counts))
  }

  // No other rule would notice a record that is simply gone, so the catalog says how many there are.
  checkCount(list, length) {
    if (this.catalog.counts[list] !== length) refuse(`${list} 目录说有 ${this.catalog.counts[list] ?? '（没写）'} 条，各页合起来是 ${length} 条`)
    this.uncounted.delete(list)
  }

  fragment(id, file, where) {
    const fields = id === 'catalog' ? this.catalog.fields : this.pages.get(id)?.fields
    const value = fields?.[file]?.[where]
    if (value !== undefined) this.unused.delete(`${id}\n${file}\n${where}`)
    return value
  }

  make(file, keys, compute) {
    const { root, home } = tableOf(file)
    const usedKeys = new Set()
    const homePage = () => {
      if (home === 'application' || home === 'continuation') return pageId('group', groupWithTask(this.model, home))
      const holders = this.sequence.filter(id => this.pages.get(id).fields[file])
      if (holders.length !== 1 || !holders[0].startsWith('group ')) refuse(`${file} 应当整份在一个题组页，实际在 ${holders.map(pageName).join('、') || '哪页都没有'}`)
      return holders[0]
    }
    const build = (node, where) => {
      const listed = keys[where]
      if (!Array.isArray(listed) || new Set(listed).size !== listed.length) refuse(`目录没有写明 ${file}${where} 的字段次序`)
      usedKeys.add(where)
      const out = {}
      for (const key of listed) {
        const child = node.fields.get(key) ?? refuse(`归属表没有登记字段 ${file}${where}/${key}`)
        const at = `${where}/${key}`
        if (child.recipe && !child.stored) out[key] = compute(child.recipe)
        else if (child.mixed) out[key] = build(child, at)
        else if (child.split) {
          const entries = this.sequence.flatMap(id => (this.fragment(id, file, at) ?? []).map(element => ({
            page: id, element: unseal(child.items ?? {}, absoluteElement(this.model, child.split, element, id), `${file}${at}`, compute, this.follows) })))
          out[key] = orderList(this.model, child.split, entries, `${file}${at}`)
          this.checkCount(`${file} ${at}`, entries.length)
        } else {
          const id = child.owner === 'group' || !child.owner ? homePage() : child.owner
          const value = this.fragment(id, file, at)
          if (value === undefined) refuse(`${pageName(id)} 缺 ${file} 的 ${at}`)
          out[key] = unseal(child, value, `${file}${at}`, compute, this.follows)
          if (table.COUNTED_LISTS[file]?.includes(at)) this.checkCount(`${file} ${at}`, out[key].length)
        }
      }
      return out
    }
    const value = build(root, '')
    for (const where of Object.keys(keys)) if (!usedKeys.has(where)) refuse(`目录写了 ${file} 没有的 ${where}`)
    if (home) this.checkHome(file, home, value, homePage())
    this.made[file] = value
    return value
  }

  // The PDF list is made after everything else, and the sealed manifest from the catalog directly.
  checkAllUsed() {
    const left = [...this.unused].map(entry => entry.split('\n')).find(([, file]) => file !== PRODUCTS && file !== MANIFEST)
    if (left) refuse(`${pageName(left[0])} 有没人用的内容 ${left[1]} ${left[2]}`)
    const loose = Object.keys(this.model.listOrder).find(where => !this.model.orderUsed.has(where))
    if (loose) refuse(`卷面页列了没有的清单次序 ${loose}`)
    const [extra] = this.uncounted
    if (extra) refuse(`目录数了没有的 ${extra}`)
  }

  checkHome(file, home, value, id) {
    const groupId = id.slice(6)
    if (home !== 'target-group') { if (value.taskType !== home) refuse(`${file} 写的题型是 ${value.taskType}`); return }
    if (!same(value.targetGroups, [groupId]) || !same(Object.keys(value.groups ?? {}), [groupId])) refuse(`${file} 讲的不是 ${pageName(id)}`)
  }
}

/** Older PDF lists have no digest of the lectures. */
export const printsThisText = (products, now) => products.inputDigest === now.inputDigest
  && (products.analysisDigest === undefined || products.analysisDigest === now.analysisDigest)

/**
 * Binds into `out`, which must not exist. `mint` works out the digests for a new catalog instead of
 * comparing them; the caller gets that catalog back and has to choose to use it.
 */
export function bindPaper({ catalogBytes, objects, out, supplied = null, mint = false, anyTable = false }) {
  const catalog = readCatalog(catalogBytes, { anyTable })
  if (existsSync(out)) refuse(`${out} 已经存在`)
  const authority = findAuthority(catalog.authority)
  const pages = readPages(catalog, objects, supplied)
  const listed = new Map(catalog.files.map(entry => [entry.path, entry]))
  if (listed.size !== catalog.files.length) refuse('目录里有重复的文件')

  const kept = new Map()
  for (const [id, page] of pages) {
    for (const entry of page.files) {
      onlyKeys(entry, ['path', 'sha256', 'byteLength'], ['computed', 'kept'], `${pageName(id)} 带的文件`)
      const rule = checkKeptFile(id, page.fields, entry.path)
      if (kept.has(entry.path)) refuse(`${entry.path} 有两页都带着`)
      if (!listed.has(entry.path)) refuse(`${pageName(id)} 带着目录没有列的 ${entry.path}`)
      kept.set(entry.path, { entry, rule })
    }
  }
  for (const entry of catalog.files) {
    onlyKeys(entry, ['path', 'sha256', 'byteLength'], ['indent', 'newline', 'pointZero', 'keys'], '目录里的一个文件')
    const taken = Object.hasOwn(entry, 'keys')
    if (taken === kept.has(entry.path)) refuse(taken ? `${entry.path} 既要拼又带着原件` : `没有一页带着 ${entry.path}`)
    if (!taken && (Object.hasOwn(entry, 'indent') || Object.hasOwn(entry, 'newline') || Object.hasOwn(entry, 'pointZero'))) refuse(`${entry.path} 是原件，目录却写了空白写法`)
  }

  const assembler = new Assembler(catalog, pages, file => Boolean((kept.get(file) ?? refuse(`没有一页带着 ${file}`)).entry.computed))
  for (const [id, page] of pages) if (id !== 'source') checkIds(assembler.model, id, page.fields)

  const work = `${out}.binding-${process.pid}`
  mkdirSync(work, { recursive: true })
  const write = (file, bytes) => {
    const target = path.join(work, file)
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, bytes)
  }
  try {
    const state = new Map()
    const recompute = new Recompute({ dir: work, paperId: catalog.paperId, files: [...listed.keys()], authority, ensure, beforeLoading })
    // An added sentence has to lie in a reviewed occurrence, so the loader opens the listening review; but the review names
    // the Candidate, which the sentence changes. The loader gets the parts it compares, and the whole file replaces them later.
    function beforeLoading() {
      if (!assembler.made[SPELLING]?.listeningInsertions?.length || state.get(LISTENING_REVIEW) === 'done') return
      const parts = pages.get('listening').fields[LISTENING_REVIEW] ?? refuse('补过听力原文，却没有听力复核')
      write(LISTENING_REVIEW, JSON.stringify({ subject: parts['/subject'], groups: parts['/groups'] }))
    }
    function ensure(file) {
      if (state.get(file) === 'done') return
      if (state.get(file) === 'busy') refuse(`${file} 的现算字段绕回了自己`)
      state.set(file, 'busy')
      const entry = listed.get(file)
      if (kept.has(file)) {
        const { entry: page, rule } = kept.get(file)
        write(file, unsealKeptFile(page, rule, objects.get(page, file), recipe => recompute.value(recipe)))
      } else {
        const value = assembler.make(file, entry.keys, (recipe, sibling) => recompute.value(recipe, sibling))
        const text = writeStyle(value, entry)
        const { indent, newline, pointZero } = entry, style = readStyle(file, text, value)
        // An edit may take away a number written as `78.0`; the new catalog then lists the ones that are left.
        if (mint && pointZero) { if (style.pointZero) entry.pointZero = style.pointZero; else delete entry.pointZero }
        else if (!same(style, { indent, newline, ...(pointZero ? { pointZero } : {}) })) refuse(`目录里 ${file} 的空白写法不是规定的写法`)
        write(file, text)
      }
      state.set(file, 'done')
    }
    for (const [file, { entry }] of kept) if (!entry.computed && !entry.kept) ensure(file)
    ensure(MATERIALIZATION)
    addPositions(assembler.model, assembler.made[MATERIALIZATION], () => recompute.json(CONFIRMATION))
    for (const file of listed.keys()) if (file !== PRODUCTS) ensure(file)
    assembler.checkAllUsed()
    // Before the slow projection, and before the PDF comparison can blame the PDFs for another file's fault.
    const compare = file => {
      const wanted = listed.get(file), made = recompute.sha(file)
      if (!mint && (made.sha256 !== wanted.sha256 || made.byteLength !== wanted.byteLength)) refuse(`装出来的 ${file} 和目录写的校验值不同`)
    }
    for (const file of listed.keys()) if (file !== PRODUCTS) compare(file)
    checkCorrections(assembler.made[MATERIALIZATION], assembler.made[SPELLING], assembler.made[OCR_REPORT])
    checkGroups(assembler.model, assembler.made)
    // The upload compares this with the server's receipt; nothing else that runs here looks at it.
    if (assembler.made[OCR_REPORT].ocrEvidenceDigest !== nck1OcrEvidenceDigest(recompute.json(OCR_EVIDENCE))) refuse('校对报告对的不是原卷页这份识别证据')

    const unnamed = !Object.hasOwn(assembler.made[REFERENCES], 'producerVersion')
    if (unnamed !== Object.hasOwn(catalog, 'replayReferencesAs')) refuse(unnamed ? '范文文件没写产出版本，目录也没写按哪一版算' : '范文文件写了产出版本，目录却另写了一版')
    const { projection } = recompute.projection(catalog.replayReferencesAs)
    const products = assembler.made[PRODUCTS]
    if ([...assembler.unused].some(entry => entry.split('\n')[1] === PRODUCTS)) refuse('排版页有 PDF 清单用不到的内容')
    // Behind or not, the PDFs are the very files that were typeset.
    for (const file of products.files) {
      if (!same({ sha256: file.sha256, byteLength: file.byteLength }, recompute.sha(file.path))) refuse(`${file.path} 不是排版页登记的那份 PDF`)
    }
    const now = { inputDigest: recompute.printInputDigest(), analysisDigest: projection.analysisDigest }
    const current = printsThisText(products, now)
    if (current && catalog.pdfBehind) refuse('目录说 PDF 落后，实际 PDF 就是按这份内容排的')
    if (!current && !catalog.pdfBehind) refuse('PDF 不是按这份内容排的，目录没有写明 PDF 落后')
    const problem = pdfBindingProblem(products, now)
    if (problem) refuse(`PDF 清单：${problem}`)

    const header = catalog.fields[MANIFEST] ?? refuse('目录缺封存清单的字段')
    onlyKeys(header, ['/schemaVersion', '/producerBuildId', '/resolvesIssueIds'], ['/expectedBaseRevisionId'], '目录里封存清单的字段')
    const manifest = recompute.manifest(Object.fromEntries(Object.entries(header).map(([key, value]) => [key.slice(1), value])))

    if (!same(manifest.files.map(file => file.path), [...listed.keys()])) refuse('整包的文件清单或次序和目录不同')
    compare(PRODUCTS)
    if (!mint && manifest.bundleDigest !== catalog.bundleDigest) refuse('装出来的整包和目录写的 bundleDigest 不同')
    renameSync(work, out)
    return { manifest, catalog: mint ? { ...catalog, bundleDigest: manifest.bundleDigest,
      files: manifest.files.map(file => ({ ...listed.get(file.path), sha256: file.sha256, byteLength: file.byteLength })) } : catalog }
  } catch (error) {
    if (error.code === 'LOOSE_LEAF_REFUSED') throw error
    return refuse(`导题和发布用的检查没过：${error.message}`)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

export const catalogBytes = catalog => Buffer.from(JSON.stringify(catalog))
export const catalogDigest = catalog => sha256(catalogBytes(catalog))
