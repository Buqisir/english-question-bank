// Loose-leaf papers on invented sealed bundles (BUB-756): split, bind, edit one page, and refuse what is wrong.
// Real papers are checked with cli.mjs; they are not kept in the repository.
import { deepStrictEqual, doesNotMatch, equal, ok, throws } from 'node:assert/strict'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, before } from 'node:test'
import { capturePaper } from '../../test-fixtures/paper-import/repair-whole-v1/fixture.mjs'
import { workshop } from '../../test-fixtures/paper-import/repair-whole-v1/run.mjs'
import { sealPaperBundle } from '../../test-fixtures/loose-leaf/sealed.mjs'
import { LEGACY_OCR_SOURCE_REFERENCES_PRODUCER_VERSION, OCR_SOURCE_REFERENCES_PRODUCER_VERSION } from '../../server/paper-import/sourceReferenceSemantics.mjs'
import { reviewBundleDigest } from '../../server/import-review/importReviewStore.mjs'
import { canonicalAuthorityReferences } from '../../shared/paper-canonical/authority.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { Assembler, bindPaper, catalogBytes, printsThisText } from './bind.mjs'
import { mintCatalog, openPage, withPage } from './edit.mjs'
import { JSON_FILES, MANIFEST_FIELDS, RECIPES, SPLIT_RULES, parseFields } from './ownership-table.mjs'
import { tidyCatalog, tidyPage } from './forms.mjs'
import { checkKeptFile, sealKeptFile, unsealKeptFile } from './kept-files.mjs'
import { checkGroups, checkIds, keptRule, listOwner, makeModel, orderList, ownOrder, readStyle, seal, tableOf, unseal, writeStyle } from './pages.mjs'
import { Recompute } from './recompute.mjs'
import { splitPaper } from './split.mjs'
import { ObjectStore } from './store.mjs'

const SPELLING = 'spelling-review-v1.json', SUMMARIES = 'paragraph-summaries-v1.json', METADATA = 'public-search-metadata-v1.json'
const MATERIAL = 'materialization/nck1-source-materialization-v1.json', REFERENCES = 'source-references-v1.json'
const PRODUCTS = 'products/manifest-v1.json', REPORT = 'agent-ocr-correction-report-v2.json'
const shop = workshop()
const root = mkdtempSync(path.join(tmpdir(), 'loose-leaf-'))
const objects = new ObjectStore(path.join(root, 'objects'))
const read = file => JSON.parse(readFileSync(file))
const sealed = (...paper) => sealPaperBundle({ shop, root }, ...paper)
const group = (catalog, slug) => `group ${catalog.pages.find(({ key }) => key.endsWith(`:${slug}`)).key}`
let runs = 0
const outside = () => path.join(root, `out-${runs += 1}`)
const refused = message => error => { equal(error.code, 'LOOSE_LEAF_REFUSED', error.stack); if (message) ok(message.test(error.message), error.message); return true }

let written
before(async () => {
  const paper = await sealed('lectured', capturePaper())
  written = { ...paper, ...splitPaper({ dir: paper.directory, manifest: paper.manifest, objects }) }
})
after(() => { shop.close(); rmSync(root, { recursive: true, force: true }) })

const bind = (catalog, more = {}) => bindPaper({ catalogBytes: catalogBytes(catalog), objects, out: outside(), ...more })
// The pages are changed and every digest is worked out again, so only the content can give the fault away.
function change(paper, ids, edit) {
  const pages = ids.map(id => openPage({ catalog: paper.catalog, objects, id }))
  edit(...pages)
  return pages.reduce((catalog, page) => withPage({ catalog, objects, page: tidyPage(page) }), paper.catalog)
}
function refusesMinted(paper, ids, edit, message, counts, aboutPdf = false) {
  const draft = change(paper, ids, edit)
  // Whichever way the PDF flag is set, something other than the PDFs must give it away.
  for (const pdfBehind of [false, true]) {
    throws(() => mintCatalog({ draft, objects, out: outside(), pdfBehind, counts }), error => { if (!aboutPdf) doesNotMatch(error.message, /PDF 落后/u); return refused(message)(error) })
  }
}

test('the table is data alone, and every rule it names has code', () => {
  const source = readFileSync(new URL('./ownership-table.mjs', import.meta.url), 'utf8')
  doesNotMatch(source, /^\s*import\b|\bimport\(|\brequire\(/mu)
  for (const { fields } of Object.values(JSON_FILES)) parseFields(fields)
  parseFields(MANIFEST_FIELDS)
  throws(() => parseFields('{a:nobody}'), /归属表写错了/u)
  throws(() => parseFields('{a=unknown}'), /归属表写错了/u)
  const used = JSON.stringify([JSON_FILES, MANIFEST_FIELDS])
  for (const name of [...Object.keys(SPLIT_RULES), ...Object.keys(RECIPES)]) ok(used.includes(name), `${name} 没有字段在用`)
})

test('a paper comes back byte for byte from the pages and the catalog alone', () => {
  const { catalog, directory, manifest } = written, out = outside()
  deepStrictEqual(bindPaper({ catalogBytes: catalogBytes(catalog), objects, out }).manifest, manifest)
  for (const file of manifest.files) ok(readFileSync(path.join(out, file.path)).equals(readFileSync(path.join(directory, file.path))), file.path)
})

test('joins that are not in joinId order come back as they were: the cover page lists that order, and only then', async () => {
  const JOINS = 'paragraph-join-review-v1.json', where = `${JOINS}/joins`
  const plain = await shop.seal('to-join', capturePaper())
  const inD = { ruleId: 'S1.paragraph-split', excerpt: 'tool that slowly cleans⏎river water without' }, inC = { ruleId: 'S2.line-wrap-split', excerpt: 'each spring and they⏎rest on the water' }
  // The repair writes them in the order they were found; both directions happen in real papers.
  const make = async (name, findings) => {
    const { bundle, after: { materialization } } = await shop.repair(plain, findings)
    const paper = await sealed(name, { bundle, materialization })
    return { ...paper, ids: read(path.join(paper.directory, JOINS)).joins.map(({ joinId }) => joinId), ...splitPaper({ dir: paper.directory, manifest: paper.manifest, objects }) } // binds and compares byte for byte
  }
  const cover = paper => openPage({ catalog: paper.catalog, objects, id: 'cover' })
  const byId = await make('joins-by-id', [inC, inD])
  deepStrictEqual(byId.ids, ['join:reading-c:1', 'join:reading-d:1'])
  ok(!('listOrder' in cover(byId)))
  const other = await make('joins-as-found', [inD, inC])
  deepStrictEqual(other.ids, [...byId.ids].reverse())
  deepStrictEqual(cover(other).listOrder, { [where]: other.ids })
  const [first, second] = other.ids
  const list = (paper, listOrder, message) => refusesMinted(paper, ['cover'], page => { page.listOrder = listOrder }, message)
  for (const ids of [[first], [first, second, 'join:more:1'], [first, second, second], [first, 'join:more:1']]) list(other, { [where]: ids }, /不是同一批/u)
  list(other, { [where]: [second, first] }, /不该再列一遍/u)
  list(byId, { [where]: byId.ids }, /不该再列一遍/u)
  list(byId, { 'x.json/joins': [second, first] }, /没有的清单次序/u)
  list(byId, {}, /清单次序/u)
  refusesMinted(byId, ['source'], page => { page.listOrder = { [where]: other.ids } }, /清单次序只在卷面页/u)
  // A join that is gone, or in another place on its page, does not pass because the cover page lists it.
  const id = group(other.catalog, 'reading-c')
  refusesMinted(other, [id], page => { delete page.fields[JOINS] }, /不是同一批/u, { [`${JOINS} /joins`]: 1 })
})

test('question numbers go up inside a 题组 only: a paper may start again at 1 in a later one', () => {
  const made = (...numbers) => makeModel('paper-x', numbers.map((own, index) => ({ groupId: `g${index}`, blocks: [], questions: own.map(number => ({ questionId: `question:g${index}:${number}`, canonicalNumber: number })) })), new Map())
  deepStrictEqual([...made([21, 22], [1, 2]).numbers.get('g1')], [1, 2])
  throws(() => made([21, 22], [2, 1]), refused(/题号没有递增/u))
  throws(() => made([21, 21]), refused(/题号没有递增/u))
  throws(() => made([21, 22], [22, 23]), refused(/同时在两个题组里/u))
  // 2020 全国Ⅱ、Ⅲ: the ten corrections have no printed numbers. All of them or none.
  deepStrictEqual([...made([21, 22], [null, null]).numbers.get('g1')], [null])
  for (const some of [[1, null], [null, 1], [1, null, 2]]) throws(() => made([21, 22], some), refused(/题号没有递增/u))
})

test('a picture belongs to the 题组 that shows it, wherever it stands there; one that nobody shows is refused', () => {
  const figure = (blockId, mediaId) => ({ kind: 'figure', blockId, mediaId })
  const cell = content => ({ kind: 'table', blockId: 'block:table', rows: [{ rowId: 'r', cells: [{ cellId: 'c', content }] }] })
  const model = makeModel('paper-x', [
    { groupId: 'g0', blocks: [figure('block:a', 'media:block'), cell([{ kind: 'text', text: 'x' }, { kind: 'media_ref', mediaId: 'media:cell', alt: '' }])], questions: [] },
    { groupId: 'g1', blocks: [{ kind: 'framed_columns', blockId: 'block:frame', columns: [{ columnId: 'left', blocks: [{ kind: 'table', blockId: 'block:inner', rows: [] }] }] }],
      questions: [{ questionId: 'q1', canonicalNumber: 1, options: [{ label: 'A', figure: { mediaId: 'media:option' } }], stemFigures: [figure('block:stem', 'media:stem')] }] },
  ], new Map())
  for (const [mediaId, owner] of [['media:block', 'g0'], ['media:cell', 'g0'], ['media:option', 'g1'], ['media:stem', 'g1']]) {
    equal(listOwner(model, 'by-media', { mediaId }), `group ${owner}`)
    equal(listOwner(model, 'by-visual-target', { visualId: 'v', targetId: mediaId }), `group ${owner}`)
  }
  for (const targetId of ['g1', 'block:inner', 'block:stem']) equal(listOwner(model, 'by-visual-target', { visualId: 'v', targetId }), 'group g1')
  throws(() => listOwner(model, 'by-media', { mediaId: 'media:lost' }), refused(/归哪个题组判定不了/u))
  // Kept as proof only: the answer region cut from the very same place says whose it is.
  const region = { x: 0.1, y: 0.7, width: 0.8, height: 0.15 }, proof = { mediaId: 'media:proof', usage: 'visual_proof', extraction: { page: 9, region } }
  const cut = { visualId: 'v', disposition: 'structured_answer_region', page: 9, region: { ...region }, targetId: 'g1' }, beside = visual => ({ ...model, visuals: [visual] })
  equal(listOwner(beside(cut), 'by-media', proof), 'group g1')
  for (const [visual, media] of [[{ ...cut, page: 8 }, proof], [{ ...cut, region: { ...region, x: 0.2 } }, proof], [{ ...cut, disposition: 'content_media' }, proof], [{ ...cut, targetId: 'lost' }, proof], [cut, { ...proof, usage: 'content' }]]) {
    throws(() => listOwner(beside(visual), 'by-media', media), refused(/归哪个题组判定不了/u))
  }
  // Both ways round the paper's own list of pictures is asked.
  const kinds = ['cover', 'source', 'listening', 'layout'], own = { '/groups': [{ groupId: 'g', blocks: [], questions: [] }], '/sourceCoverage/visuals': [cut] }
  const pages = new Map([['cover', { kind: 'cover', groupOrder: ['g'], fields: {} }], ['group g', { kind: 'group', key: 'g', fields: { [MATERIAL]: own } }], ...kinds.slice(1).map(kind => [kind, { kind, fields: {} }])])
  deepStrictEqual(new Assembler({ paperId: 'paper-x', fields: {}, counts: {} }, pages).model.visuals, [cut])
  // Furniture belongs to the scan; anything else has to name what it became.
  equal(listOwner(model, 'by-visual-target', { visualId: 'v', disposition: 'furniture', targetId: null }), 'source')
  for (const visual of [{ disposition: 'content_media', targetId: null }, { disposition: 'furniture', targetId: 'lost' }]) throws(() => listOwner(model, 'by-visual-target', { visualId: 'v', ...visual }), refused(/归哪个题组判定不了/u))
  // The pictures of the options may be written after all the others; the cover page then says so, and only then.
  const entries = ['media:option', 'media:stem'].map(mediaId => ({ element: { mediaId }, page: 'group g1' })), first = { element: { mediaId: 'media:block' }, page: 'group g0' }
  const all = [first, ...entries], list = [entries[0], first, entries[1]].map(({ element }) => element), where = 'x.json/media'
  equal(ownOrder(model, 'by-media', all, all.map(({ element }) => element)), null)
  const listed = ownOrder(model, 'by-media', all, list)
  deepStrictEqual(listed, list.map(({ mediaId }) => mediaId))
  deepStrictEqual(orderList({ ...model, listOrder: { [where]: listed } }, 'by-media', all, where), list)
  const bad = (ids, message) => throws(() => orderList({ ...model, listOrder: { [where]: ids } }, 'by-media', all, where), refused(message))
  bad(all.map(({ element }) => element.mediaId), /不该再列一遍/u)
  bad(listed.slice(1), /不是同一批/u)
  bad([listed[0], listed[0], listed[1]], /不是同一批/u)
  bad([listed[2], listed[1], listed[0]], /里的次序不是规定的次序/u)
  equal(ownOrder(model, 'by-group', [], []), null)
})

test('an id that names no 题组 belongs to the page that has it; one that names another 题组 does not', () => {
  const block = blockId => ({ kind: 'paragraph', blockId, content: [] })
  const model = makeModel('paper-x', [
    { groupId: 'group:paper-x:reading-a', slotId: 'reading.a', blocks: [block('block:paper-x:question-source-1:item-57')], questions: [{ questionId: 'question:paper-x:21', canonicalNumber: 21 }] },
    { groupId: 'group:paper-x:writing-short-error-correction', slotId: 'writing.error', blocks: [block('block:paper-x:reading.a:p1')], questions: [{ questionId: 'question:paper-x:error-correction:1', canonicalNumber: 1 }] },
    { groupId: 'group:paper-x:grammar-fill', slotId: 'grammar', blocks: [], questions: [] },
  ], new Map())
  const [reading, error, grammar] = model.order.map(groupId => `group ${groupId}`)
  const check = (id, value) => checkIds(model, id, { 'x.json': { '/x': value } })
  for (const [id, ...values] of [
    [reading, 'block:paper-x:reading.a:text-table-1', 'block:paper-x:question-source-1:item-57', 'question:paper-x:21'],
    [error, 'question:paper-x:error-correction:1', 'question:paper-x:1'], [grammar, 'text:paper-x:grammar:source'],
  ]) for (const value of values) check(id, value)
  for (const [id, ...values] of [
    // The last one is a block of the page itself, but its id says that it came from 阅读 A.
    [error, 'question:paper-x:21', 'block:paper-x:question-source-1:item-57', 'text:paper-x:grammar:source', 'block:paper-x:reading.a:p1'],
    [reading, 'question:paper-x:error-correction:1', 'block:paper-x:question-source-1:item-58'], ['cover', 'block:paper-x:question-source-1:item-57'],
  ]) for (const value of values) throws(() => check(id, value), refused(/不属于本页的号/u), `${id} ${value}`)
  const hears = (transcript, value) => checkIds(model, 'listening', { [MATERIAL]: { '/listening': { transcript: [{ segmentId: transcript }] } }, 'x.json': { '/x': value } })
  hears('paper-x:2', 'paper-x:2')
  throws(() => hears('paper-x:2', 'paper-x:3'), refused(/不属于本页的号/u))
  throws(() => hears('paper-x:21', 'paper-x:21'), refused(/不属于本页的号/u))
  // Written out in full it is a segment, whatever its number; `:1` after it is a sentence of that segment.
  for (const value of ['listening:paper-x:1', 'listening:paper-x:1:3']) hears('listening:paper-x:1', value)
  for (const value of ['listening:paper-x:2', 'listening:paper-x:2:1', 'listening:paper-x:1:a', 'listening:paper-x:1:3:4', 'question:paper-x:1']) throws(() => hears('listening:paper-x:1', value), refused(/不属于本页的号/u), value)
  throws(() => check(reading, 'listening:paper-x:1'), refused(/不属于本页的号/u))
  // `q21` is question 21, and `reading-a` the 题组 that calls itself `reading.a`.
  check(reading, 'source-span:paper-x:q21:A')
  throws(() => check(error, 'source-span:paper-x:q21:A'), refused(/不属于本页的号/u))
  throws(() => check(reading, 'source-span:paper-x:q22:A'), refused(/不属于本页的号/u))
  const dotted = makeModel('paper-x', ['reading.a', 'reading.b'].map((slug, index) => ({ groupId: `group:paper-x:${slug}`, blocks: [], questions: [{ questionId: `question:paper-x:${21 + index}`, canonicalNumber: 21 + index }] })), new Map())
  const says = (slug, value) => checkIds(dotted, `group group:paper-x:${slug}`, { 'x.json': { '/x': value } })
  says('reading.a', 'sentence-group:paper-x:reading-a-1')
  throws(() => says('reading.b', 'sentence-group:paper-x:reading-a-1'), refused(/不属于本页的号/u))
  // An essay may be called by its kind alone.
  const writing = makeModel('paper-x', ['application', 'continuation'].map(kind => ({ groupId: `group:paper-x:writing-${kind}`, blocks: [], questions: [] })), new Map())
  const essay = (kind, value) => checkIds(writing, `group group:paper-x:writing-${kind}`, { 'x.json': { '/x': value } })
  for (const [kind, other] of [['application', 'continuation'], ['continuation', 'application']]) {
    essay(kind, `reference:paper-x:${kind}`)
    throws(() => essay(kind, `reference:paper-x:${other}`), refused(/不属于本页的号/u))
  }
  // An essay paragraph belongs to the 题组 whose essay it is part of, whatever it is called.
  const essays = (groupId, paragraphId) => ({ groupId, essays: { entries: [{ paragraphs: [{ paragraphId }] }] } })
  const cited = { ...model, essays: undefined, references: [essays(model.order[0], 'reference:paper-x:a-1-item-19'), essays(model.order[1], 'reference:paper-x:a-2-item-04')] }
  checkIds(cited, reading, { 'x.json': { '/x': 'reference:paper-x:a-1-item-19' } })
  for (const token of ['a-2-item-04', 'a-1-item-20']) throws(() => checkIds(cited, reading, { 'x.json': { '/x': `reference:paper-x:${token}` } }), refused(/不属于本页的号/u))
  // The picture that option pictures were cut from is known by the decision on this page, unless a 题组 shows it.
  const labels = parentMediaId => ({ [MATERIAL]: { '/inImageOptionLabels': [{ parentMediaId }] } })
  checkIds(model, reading, labels('media:paper-x:ocr-1'))
  checkIds(model, reading, { [MATERIAL]: { '/inImageOptionLabels': [{}] } })
  throws(() => check(reading, 'media:paper-x:ocr-1'), refused(/不属于本页的号/u))
  throws(() => checkIds({ ...model, media: new Map([['media:paper-x:ocr-1', model.order[1]]]) }, reading, labels('media:paper-x:ocr-1')), refused(/不属于本页的号/u))
})

test('the box text that the prompt settles is there before the Candidate is compiled', () => {
  const givens = 'writing-givens-review-v1.json', files = [...written.manifest.files.map(({ path: file }) => file), givens], dir = outside()
  cpSync(written.directory, dir, { recursive: true })
  const values = new Recompute({ dir, paperId: written.manifest.paperId, files, ensure: file => { if (file === givens) writeFileSync(path.join(dir, file), '{}') } })
  throws(() => values.candidate(), { code: 'WRITING_GIVENS_REVIEW_INVALID' })
})

test('a paper with added listening sentences is loaded with its listening review beside it, or not at all', () => {
  const { catalog, manifest } = written, where = '/listeningInsertions', added = [{ segmentId: 'listening-text-1', text: 'Yes.' }]
  const inserted = edit => {
    const draft = change(written, ['listening'], page => { (page.fields[SPELLING] ??= {})[where] = added; edit?.(page.fields) })
    return { ...draft, files: draft.files.map(file => (file.path === SPELLING ? { ...file, keys: { ...file.keys, '': [...file.keys[''], where.slice(1)] } } : file)) }
  }
  ok(manifest.files.some(({ path: file }) => file === SPELLING) && catalog.files.every(({ path: file }) => file !== 'listening-review-v1.json'))
  throws(() => bind(inserted()), refused(/补过听力原文，却没有听力复核/u))
  // With a review the loader goes on, and it is the import that finds this paper without a recording.
  throws(() => bind(inserted(fields => { fields['listening-review-v1.json'] = { '/subject': {}, '/groups': [] } })), refused(/missing listening insertion evidence/u))
})

test('what a field is made of is registered too: a new one inside it is refused by name', () => {
  const at = where => where.split('/').slice(1).reduce((node, key) => (key === '*' ? node.items : node.fields.get(key)), tableOf(MATERIAL).root)
  const stack = ['a', { row: ['b', 'c'], framed: true }, { card: ['d', { fan: 'd', part: 'e' }], shape: 'rounded' }]
  const figure = at('/media/*/figureBlock/stack'), store = value => seal(figure, value, 'stack', () => {}, () => false)
  deepStrictEqual(store(stack), stack)
  equal(store('whole'), 'whole')
  throws(() => store([{ card: [{ card: ['a'] }] }]), refused(/归属表没有登记字段 stack\/0\/card\/0\/card/u))
})

test('one edit replaces one page, and the same sealed paper always gives the same pages', () => {
  const again = splitPaper({ dir: written.directory, manifest: written.manifest, objects, verify: false })
  deepStrictEqual(again.catalog, written.catalog)
  const id = group(written.catalog, 'reading-b')
  const draft = change(written, [id], page => { page.fields[SUMMARIES]['/groups'][0].paragraphs[0].summary += '改' })
  const out = outside()
  const minted = mintCatalog({ draft, objects, out })
  const split = splitPaper({ dir: out, manifest: minted.manifest, objects })
  deepStrictEqual(split.catalog, minted.catalog)
  deepStrictEqual(split.catalog.pages.filter((page, index) => page.sha256 !== written.catalog.pages[index].sha256).map(({ kind, key }) => `${kind} ${key}`), [id])
  throws(() => bind(draft), refused(/paragraph-summaries-v1\.json 和目录写的校验值不同/u))
})

test('pages that are missing, extra, doubled, broken or from another place are refused', () => {
  const { catalog } = written
  throws(() => bind({ ...catalog, pages: catalog.pages.slice(1) }), refused(/缺 题组页/u))
  throws(() => bind({ ...catalog, pages: catalog.pages.filter(({ kind }) => kind !== 'listening') }), refused(/缺 听力页/u))
  throws(() => bind({ ...catalog, pages: [...catalog.pages, catalog.pages[0]] }), refused(/有两页/u))
  throws(() => bind({ ...catalog, pages: catalog.pages.map((page, index) => (index > 1 ? page : { ...catalog.pages[1 - index], key: page.key })) }), refused(/内容却是/u))
  throws(() => bind(catalog, { supplied: new Set([`sha256:${'0'.repeat(64)}`]) }), refused(/多了一页/u))
  refusesMinted(written, ['cover'], cover => { cover.groupOrder.pop() }, /多了卷面页没有列的题组页/u)
  const broken = new ObjectStore(path.join(root, 'broken'))
  cpSync(objects.directory, broken.directory, { recursive: true })
  const file = broken.file(catalog.pages[0].sha256), bytes = readFileSync(file)
  bytes[bytes.length >> 1] ^= 1
  writeFileSync(file, bytes)
  throws(() => bind(catalog, { objects: broken }), refused(/内容坏了/u))
  broken.put(readFileSync(objects.file(catalog.pages[0].sha256)))
  equal(sha256(readFileSync(file)), catalog.pages[0].sha256)
  rmSync(file)
  throws(() => bind(catalog, { objects: broken }), refused(/缺 题组页/u))
})

test('a catalog that names another rule version, tool, table, digest or layout of a file is refused', () => {
  const { catalog } = written
  const other = canonicalAuthorityReferences.find(ref => ref.manifestVersion === '58')
  const entry = (name, more) => ({ ...catalog, files: catalog.files.map(file => (file.path === name ? { ...file, ...more } : file)) })
  const wrong = `sha256:${'1'.repeat(64)}`
  for (const [bad, message] of [
    [{ authority: { ...catalog.authority, manifestDigest: wrong } }, /规则版本/u], [{ authority: other }],
    [{ binderVersion: 'loose-leaf-binder-v0' }, /装订程序/u], [{ ownershipTable: { ...catalog.ownershipTable, sha256: wrong } }, /归属表/u],
    [{ bundleDigest: wrong }, /bundleDigest/u], [{ note: 1 }, /多了 note/u], [entry(MATERIAL, { sha256: wrong }), /校验值不同/u], [entry(PRODUCTS, { sha256: wrong }), /校验值不同/u],
    [entry('config.json', { indent: 1 }), /校验值不同/u], [entry('config.json', { keys: { '': catalog.files[0].keys[''].toReversed() } }), /校验值不同/u],
    [{ files: catalog.files.toReversed() }, /次序/u], [{ files: catalog.files.filter(file => file.path !== SUMMARIES) }],
  ]) throws(() => bind({ ...catalog, ...bad }), refused(message))
})

test('content on the wrong page is refused even when every digest has been worked out again', () => {
  const [a, b, writing, essay] = ['reading-a', 'reading-b', 'writing-application', 'writing-continuation'].map(slug => group(written.catalog, slug))
  const move = (file, where) => (from, to) => { to.fields[file][where].push(from.fields[file][where].shift()) }
  for (const [file, where, ids] of [[SPELLING, '/targets', [a, b]], [SUMMARIES, '/groups', [a, b]], [METADATA, '/groups', [a, b]], [MATERIAL, '/answers', [a, b]], [MATERIAL, '/groups', [a, b]], [REFERENCES, '/groups', [writing, essay]]]) {
    refusesMinted(written, ids, move(file, where))
  }
  refusesMinted(written, [a, b], (from, to) => { to.fields['analysis-reading-a.json'] = from.fields['analysis-reading-a.json']; delete from.fields['analysis-reading-a.json'] }, /不属于本页的号/u)
  refusesMinted(written, [a], page => { page.fields[MATERIAL]['/groups'][0].questions[0].canonicalNumber = 60 }, /题号/u)
  refusesMinted(written, [a], page => { page.fields[SPELLING]['/targets'][0].jsonPointer = '/groups/0/blocks/0/content/0/text' }, /不属于本组的位置/u)
  refusesMinted(written, [a], page => { page.fields[SPELLING]['/targets'].push(page.fields[SPELLING]['/targets'][0]) }, /重复/u)
  refusesMinted(written, [a], page => { delete page.fields[METADATA] }, /没有把该有的题组写全/u, { [`${METADATA} /groups`]: 8 })
  refusesMinted(written, [a], page => { page.fields[MATERIAL]['/groups'][0].note = 'x' }, /没有登记字段/u)
  refusesMinted(written, [a], page => { page.fields[SUMMARIES]['/groups'][0].paragraphs[0].summary = sha256(Buffer.from('x')) }, /是校验值/u)
  refusesMinted(written, [a], page => { page.fields['extra.json'] = { '/x': 1 } }, /没人用的内容/u)
  refusesMinted(written, ['source'], page => { page.files[0].path = 'source/../../x' }, /路径不安全/u)
})

// The fixture's recording is in the older format, which is refused; recordings are checked on real papers.
test('cut evidence says for each digest whether it follows the paper, and the binder never guesses', () => {
  const file = 'listening-review-evidence/asr.json', rule = keptRule(file)
  const names = Object.entries(rule.follows).filter(([name]) => name.startsWith('/input/'))
  const now = Object.fromEntries(names.map(([, recipe], index) => [recipe, sha256(Buffer.from(`now ${index}`))]))
  const evidence = values => {
    const value = {}
    for (const [index, [name]] of names.entries()) name.slice(1).split('/').reduce((at, key, depth, keys) => (at[key] = depth === keys.length - 1 ? values[index] : at[key] ?? {}), value)
    return Buffer.from(JSON.stringify(value, null, 2))
  }
  const current = evidence(names.map(([, recipe]) => now[recipe])), older = evidence(names.map((_, index) => sha256(Buffer.from(`older ${index}`))))
  const follows = sealKeptFile(file, rule, current, now), stays = sealKeptFile(file, rule, older, now)
  deepStrictEqual(follows.computed, Object.fromEntries(names))
  deepStrictEqual(stays.kept, names.map(([name]) => name))
  const open = ({ bytes, ...notes }, values = now) => unsealKeptFile({ path: file, ...notes }, rule, bytes, recipe => values[recipe])
  ok(open(follows).equals(current))
  ok(open(stays).equals(older))
  const later = Object.fromEntries(Object.keys(now).map(recipe => [recipe, sha256(Buffer.from(`later ${recipe}`))]))
  ok(open(follows, later).equals(evidence(names.map(([, recipe]) => later[recipe]))))
  throws(() => open({ ...follows, computed: undefined }), refused())
  throws(() => open({ ...follows, computed: undefined, kept: stays.kept }), refused())
  throws(() => open({ ...stays, kept: undefined, computed: follows.computed }), refused())
  throws(() => open({ bytes: older }), refused(/没有写明/u))
  throws(() => open({ bytes: current, kept: stays.kept }), refused(/就是现在的值/u))
  throws(() => open({ ...follows, kept: stays.kept }), refused(/又说现算又说原样存/u))
  throws(() => sealKeptFile(file, rule, Buffer.from(JSON.stringify({ ...JSON.parse(current), boundTo: Object.values(now)[0] })), now), refused(/\/boundTo 跟着整卷变，归属表没有登记/u))
})

// Bound again the paper would look the same either way; only a later edit would go wrong.
test('evidence that follows the paper is stored with marks, not with the digests of the day', () => {
  const dir = path.join(root, 'sealed-heard'), name = 'listening-review-evidence/heard.json', CHECK = 'listening-recording-check-v1.json'
  cpSync(written.directory, dir, { recursive: true })
  const { sourceDigest, candidateDigest } = written.manifest
  const add = (file, value) => {
    const bytes = Buffer.from(JSON.stringify(value, null, 2))
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    writeFileSync(path.join(dir, file), bytes)
    return { path: file, sha256: sha256(bytes), byteLength: bytes.length }
  }
  const evidence = add(name, { subject: { sourceDigest, candidateDigest }, note: 'x' })
  // This paper has no recording, so the smallest record of the listening page that can name the file does it.
  const check = add(CHECK, { segments: [{ segmentId: 'one', differences: [{ heard: { path: name } }] }] })
  const files = [...written.manifest.files, { ...evidence, role: 'config', mediaType: 'application/json' }, { ...check, role: 'config', mediaType: 'application/json' }]
  const stored = new Map()
  const keeping = { put: bytes => { const digest = sha256(bytes); stored.set(digest, Buffer.from(bytes)); return { sha256: digest, byteLength: bytes.length } } }
  const { pages } = splitPaper({ dir, manifest: { ...written.manifest, files }, objects: keeping, verify: false })
  const kept = pages.get('listening').files.find(entry => entry.path === name)
  deepStrictEqual(kept.computed, { '/subject/sourceDigest': 'sourceDigest', '/subject/candidateDigest': 'candidateDigest' })
  deepStrictEqual(JSON.parse(stored.get(kept.sha256)), { subject: { sourceDigest: '〔现算 sourceDigest〕', candidateDigest: '〔现算 candidateDigest〕' }, note: 'x' })
})

test('one digest written in several places of the evidence is counted, taking apart and putting back', () => {
  const file = 'listening-review-evidence/x.json'
  const rule = { follows: { '/a': 'sourceDigest', '/b/c': 'sourceDigest' }, records: { '/then': 'candidateDigest', '/also': ['materializationDigest', 'sourceDigest'] } }
  const [sourceDigest, candidateDigest, materializationDigest, later] = ['s', 'c', 'm', 'later'].map(text => sha256(Buffer.from(text)))
  const now = { sourceDigest, candidateDigest, materializationDigest }
  const evidence = value => Buffer.from(JSON.stringify(value, null, 2))
  const take = value => sealKeptFile(file, rule, evidence(value), now)
  const open = ({ bytes, ...notes }, source = sourceDigest) => unsealKeptFile({ path: file, ...notes }, rule, bytes, recipe => ({ ...now, sourceDigest: source })[recipe])
  const value = { a: sourceDigest, b: { c: sourceDigest }, then: candidateDigest }
  const taken = take(value)
  deepStrictEqual(taken.computed, rule.follows)
  ok(!taken.bytes.includes(sourceDigest), '两处都换成记号')
  ok(open(taken).equals(evidence(value)))
  ok(open(taken, later).equals(evidence({ ...value, a: later, b: { c: later } })))
  throws(() => take({ ...value, more: sourceDigest }), refused(/\/more 跟着整卷变，归属表没有登记/u))
  // Registered as a record as well: no field says whether that third place follows the paper.
  throws(() => take({ ...value, also: sourceDigest }), refused(/处数对不上/u))
  const marked = JSON.parse(taken.bytes)
  throws(() => open({ ...taken, bytes: evidence({ ...marked, b: { c: sourceDigest } }) }), refused(/存的内容却不是记号/u))
  throws(() => open({ ...taken, bytes: evidence({ ...marked, more: marked.a }) }), refused(/应当恰好 2 处/u))
  // A record may hold today's value of its own recipe, never of another.
  ok(open(take({ ...value, also: materializationDigest })).equals(evidence({ ...value, also: materializationDigest })))
  throws(() => take({ ...value, then: materializationDigest }), refused(/\/then 跟着整卷变，归属表没有登记/u))
  throws(() => take({ ...value, also: candidateDigest }), refused(/\/also 跟着整卷变，归属表没有登记/u))
})

test('a digest quoted inside a sentence follows the paper like the field beside it', () => {
  const file = 'listening-review-evidence/x.json', rule = keptRule(file), at = '/audit/limits/4'
  const [sourceDigest, candidateDigest, later, older] = ['s', 'c', 'later', 'older'].map(text => sha256(Buffer.from(text)))
  const now = { sourceDigest, candidateDigest }, bytesOf = value => Buffer.from(JSON.stringify(value, null, 2))
  const evidence = (source, candidate) => ({ subject: { sourceDigest: source }, audit: { limits: ['a', 'b', 'c', 'd', `绑定：sourceDigest=${source}；candidateDigest=${candidate}；别的`] } })
  const open = ({ bytes, ...notes }, values = now) => unsealKeptFile({ path: file, ...notes }, rule, bytes, recipe => values[recipe])
  const taken = sealKeptFile(file, rule, bytesOf(evidence(sourceDigest, candidateDigest)), now)
  deepStrictEqual(taken.computed, { '/subject/sourceDigest': 'sourceDigest', [`${at}#sourceDigest`]: 'sourceDigest', [`${at}#candidateDigest`]: 'candidateDigest' })
  ok(open(taken).equals(bytesOf(evidence(sourceDigest, candidateDigest))))
  ok(open(taken, { sourceDigest: later, candidateDigest }).equals(bytesOf(evidence(later, candidateDigest))))
  const stays = sealKeptFile(file, rule, bytesOf(evidence(older, older)), now)
  deepStrictEqual(stays.kept, ['/subject/sourceDigest', `${at}#sourceDigest`, `${at}#candidateDigest`])
  ok(open(stays).equals(bytesOf(evidence(older, older))))
  throws(() => open({ ...taken, computed: { '/subject/sourceDigest': 'sourceDigest' } }), refused(/没有写明/u))
  const spoilt = edit => { const value = evidence(sourceDigest, candidateDigest); edit(value.audit); return () => sealKeptFile(file, rule, bytesOf(value), now) }
  // What a past run read is a record: the transcript in that sentence, and any file it lists by its path.
  const then = { ...now, transcriptDigest: later, materializationSha256: older }, take = value => sealKeptFile(file, rule, bytesOf(value), then)
  equal(take({ audit: { limits: ['', '', '', '', `transcriptDigest=${later}`] } }).computed, undefined)
  equal(take({ files: { '/a/b/c.json': { sha256: older } } }).computed, undefined)
  equal(take({ inputs: { materialization: { sha256: older } } }).computed, undefined)
  for (const value of [{ files: { '/a/b/c.json': { sha256: later } } }, { files: { '/a/b/c.json': { digest: older } } }, { file: { x: { sha256: older } } }]) throws(() => take(value), refused(/跟着整卷变，归属表没有登记/u))
  // Another sentence, another name for it, or a second time in the same sentence.
  throws(spoilt(audit => audit.limits.reverse()), refused(/\/audit\/limits\/0 跟着整卷变，归属表没有登记/u))
  throws(spoilt(audit => { audit.limits[4] = `来源 ${sourceDigest}` }), refused(/\/audit\/limits\/4 跟着整卷变，归属表没有登记/u))
  throws(spoilt(audit => { audit.limits[4] += sourceDigest }), refused(/处数对不上/u))
  throws(spoilt(audit => { audit.limits[4] = `sourceDigest=${sourceDigest}；另有 ${candidateDigest}` }), refused(/\/audit\/limits\/4 跟着整卷变，归属表没有登记/u))
})

test('whole numbers written as 78.0 come back so, each in its own place', () => {
  const value = { note: 'at 78.0, "5.0"', at: [{ from: 0, to: 78 }, { from: 78, to: 104.5 }], length: 78, last: -2 }
  for (const [indent, tail] of [[0, ''], [2, '\n']]) {
    const text = JSON.stringify(value, null, indent).replace(/"to":( ?)78/u, '"to":$178.0').replace(/-2/u, '-2.0') + tail
    const style = readStyle('x.json', text, value)
    deepStrictEqual(style, { indent, newline: Boolean(tail), pointZero: ['/at/0/to', '/last'] })
    equal(writeStyle(value, style), text)
    // An edit makes one of them a fraction: it is written as it is.
    const edited = structuredClone(value)
    edited.at[0].to = 78.5
    equal(writeStyle(edited, style), text.replace('78.0', (_, at) => (at > 20 ? '78.5' : '78.0')).replace(/("to": ?)78\.0/u, '$178.5'))
  }
  for (const text of ['{"a":1.50}', '{"a":1e2}', '{"a":1.00}', '{ "a":1.0}']) throws(() => readStyle('x.json', text, JSON.parse(text)), refused(/数字写法认不出/u), text)
  deepStrictEqual(readStyle('x.json', '{"a":1}', { a: 1 }), { indent: 0, newline: false })
})

test('a catalog lists where 78.0 is written, and an edit keeps the list true', () => {
  const at = written.catalog.files.findIndex(entry => entry.path === METADATA)
  const metadata = read(path.join(written.directory, METADATA)), whole = []
  const visit = (value, pointer) => { if (Number.isInteger(value)) whole.push(pointer); else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) visit(item, `${pointer}/${key}`) }
  visit(metadata, '')
  const listing = pointZero => { const files = structuredClone(written.catalog.files); files[at].pointZero = pointZero; return tidyCatalog({ ...written.catalog, files }) }
  const out = outside(), { catalog } = mintCatalog({ draft: listing(whole.slice(0, 2)), objects, out })
  deepStrictEqual(catalog.files[at].pointZero, whole.slice(0, 2))
  equal((readFileSync(path.join(out, METADATA), 'utf8').match(/: ?\d+\.0\b/gu) ?? []).length, 2)
  bind(catalog)
  // A place that is gone: minting drops it, and a catalog that still lists it is refused.
  const gone = mintCatalog({ draft: listing([whole[0], '/nowhere']), objects, out: outside() }).catalog
  deepStrictEqual(gone.files[at].pointZero, [whole[0]])
  ok(!Object.hasOwn(mintCatalog({ draft: listing(['/nowhere']), objects, out: outside() }).catalog.files[at], 'pointZero'))
  const files = structuredClone(gone.files)
  files[at].pointZero.push('/nowhere')
  throws(() => bind({ ...gone, files }), refused(/空白写法不是规定的写法/u))
})

test('the search metadata covers the families that are searched, and only those', () => {
  const family = (slug, name) => ({ groupId: slug, family: name, blocks: [], questions: [] })
  const model = makeModel('paper-x', [family('a', 'reading'), family('b', 'error-correction'), family('c', 'cloze')], new Map())
  const wrote = (...ids) => () => checkGroups(model, { [METADATA]: { groups: ids.map(groupId => ({ groupId })) } })
  wrote('a', 'c')()
  for (const ids of [['a'], ['a', 'b', 'c'], ['c', 'a']]) throws(wrote(...ids), refused(/没有把该有的题组写全/u))
})

test('a record that is simply gone is noticed, and an edit that takes one away has to say so', () => {
  // Lists that stay whole on one page are counted too.
  for (const [file, home, field] of [['listening-recording-check-v1.json', 'listening', 'segments'], [REFERENCES, 'cover', 'writingRoleDeclarations'], [REFERENCES, 'cover', 'figureExclusions']]) {
    const pages = new Map(['listening', 'cover', 'source', 'layout'].map(kind => [kind, { kind, key: kind, files: [], groupOrder: [], fields: kind === home ? { [file]: { [`/${field}`]: [field === 'segments' ? { segmentId: 'one' } : { reason: 'only one' }] } } : {} }]))
    const make = number => new Assembler({ paperId: 'paper-x', fields: {}, counts: { [`${file} /${field}`]: number } }, pages).make(file, { '': [field] }, () => null)
    equal(make(1)[field].length, 1)
    throws(() => make(2), refused(/目录说有 2 条，各页合起来是 1 条/u))
  }
  const list = `${REPORT} /entries`, id = group(written.catalog, 'reading-b')
  const drop = page => { page.fields[REPORT]['/entries'].pop() }
  refusesMinted(written, [id], drop, /目录说有 2 条，各页合起来是 1 条/u)
  const draft = change(written, [id], drop)
  equal(mintCatalog({ draft, objects, out: outside(), counts: { [list]: 1 } }).catalog.counts[list], 1)
  throws(() => bind({ ...written.catalog, counts: { ...written.catalog.counts, 'x.json /y': 0 } }), refused(/目录数了没有的/u))
})

test('a page and a catalog have one spelling: another one for the same content is refused', () => {
  const { catalog } = written, a = group(catalog, 'reading-a')
  const spelled = (id, edit) => { const page = openPage({ catalog, objects, id }); edit(page); return withPage({ catalog, objects, page }) }
  const reversed = value => Object.fromEntries(Object.entries(value).reverse())
  for (const [name, bad, message] of [
    ['key of a single page', spelled('cover', page => { page.key = 'x' })], ['files of a page', spelled('source', page => { page.files.reverse() })],
    ['fields of a page', spelled(a, page => { page.fields = reversed(page.fields) })], ['parts of a file', spelled(a, page => { page.fields[MATERIAL] = reversed(page.fields[MATERIAL]) })],
    ['empty list', spelled(a, page => { page.fields = { [REPORT]: { '/entries': [] }, ...page.fields } })], ['empty file', spelled('source', page => { page.fields[SUMMARIES] = {} })],
    ['records of one page', spelled(group(catalog, 'cloze'), page => { page.fields[MATERIAL]['/answers'].reverse() }), /里的次序不是规定的次序/u],
    ['position', spelled(group(catalog, 'grammar-fill'), page => { const target = page.fields[SPELLING]['/targets'].find(({ jsonPointer }) => jsonPointer.startsWith('@answer/0/')); target.jsonPointer = target.jsonPointer.replace('/0/', '/00/') }), /不是规定的写法/u],
    ['pages', { ...catalog, pages: catalog.pages.toReversed() }, /页的次序/u], ['counts', { ...catalog, counts: reversed(catalog.counts) }],
    ['catalog', reversed(catalog)], ['fields', { ...catalog, fields: reversed(catalog.fields) }],
    ['whitespace', { ...catalog, files: catalog.files.map(file => (file.indent === 2 ? { ...file, indent: '  ' } : file)) }, /空白写法/u],
    ['whitespace of kept bytes', { ...catalog, files: catalog.files.map(file => (file.path.endsWith('.pdf') ? { ...file, indent: 2 } : file)) }, /是原件/u],
  ]) throws(() => bind(bad), error => { equal(error.code, 'LOOSE_LEAF_REFUSED', `${name}: ${error.stack}`); if (message) ok(message.test(error.message), `${name}: ${error.message}`); return true }, name)
})

test('each guard that stands alone refuses on its own', () => {
  const { catalog } = written, a = group(catalog, 'reading-a')
  throws(() => unseal(parseFields('{a=candidateDigest}'), { a: { '=': 'sourceDigest' } }, 'x', () => 1), refused(/算法名和归属表不同/u))
  refusesMinted(written, ['layout'], page => { page.fields[PRODUCTS]['/note'] = 1 }, /用不到的内容/u)
  equal(printsThisText({ inputDigest: 1, analysisDigest: 2 }, { inputDigest: 1, analysisDigest: 2 }), true)
  equal(printsThisText({ inputDigest: 1, analysisDigest: 2 }, { inputDigest: 1, analysisDigest: 3 }), false)
  const pages = [...catalog.pages.map(entry => (entry.kind === 'group' ? `group ${entry.key}` : entry.kind))]
  const came = new Set([...catalog.pages.map(entry => entry.sha256), ...pages.flatMap(id => openPage({ catalog, objects, id }).files.map(file => file.sha256))])
  bind(catalog, { supplied: came })
  throws(() => bind(catalog, { supplied: new Set([...came].slice(1)) }), refused(/少了一页/u))
  refusesMinted(written, [a], page => { page.paperId = 'paper-other' }, /是 paper-other 的页/u)
  refusesMinted(written, ['source'], page => { page.files.push(page.files[0]) }, /都带着|带了两次/u)
  throws(() => checkKeptFile('source', {}, 'source/unnamed.pdf'), refused(/没有一处用到它/u))
  const dir = path.join(root, 'sealed-with-more')
  cpSync(written.directory, dir, { recursive: true })
  writeFileSync(path.join(dir, 'source/more.pdf'), 'x')
  throws(() => splitPaper({ dir, manifest: written.manifest, objects }), refused(/封存清单没有列 source\/more\.pdf/u))
})

test('a review keeps the digest of the evidence it was made from, unless that evidence follows the paper', () => {
  const node = parseFields('{evidence[]{path sha256~fileSha256}}'), files = { one: sha256(Buffer.from('one')), two: sha256(Buffer.from('two')) }
  const listed = [{ path: 'one', sha256: files.one }, { path: 'two', sha256: files.two }], follows = name => name === 'two'
  const stored = seal(node, { evidence: listed }, 'x', () => {}, follows)
  deepStrictEqual(stored.evidence, [listed[0], { path: 'two', sha256: { '=': 'fileSha256' } }])
  const open = (evidence, now = files) => unseal(node, { evidence }, 'x', (_recipe, name) => now[name], follows)
  deepStrictEqual(open(stored.evidence).evidence, listed)
  throws(() => open(stored.evidence, { ...files, one: files.two }), refused(/登记的不是 one 这份证据/u))
  throws(() => open([listed[0], listed[1]]), refused(/该现算，页里却写了值/u))
  throws(() => open([{ path: 'one', sha256: { '=': 'fileSha256' } }]), refused(/归属表说该存/u))
})

test('a review of the scans names the scans it was made from', () => {
  const edit = page => { page.fields[REPORT]['/originalSourceSetDigest'] = sha256(Buffer.from('other scans')) }
  refusesMinted(written, ['source'], edit, /导题和发布用的检查没过/u)
  refusesMinted(written, ['source'], page => { page.fields[REPORT]['/ocrEvidenceDigest'] = sha256(Buffer.from('other evidence')) }, /校对报告对的不是/u)
  for (const [file, where, keys] of [[REPORT, null, ['ocrEvidenceDigest', 'originalSourceSetDigest']], [MATERIAL, 'paragraphJoins', ['sourceSetDigest', 'evidenceDigest', 'confirmationSha256']],
    [MATERIAL, 'listeningSourceDecision', ['sourceSetDigest', 'evidenceDigest', 'confirmationSha256']], ['paragraph-join-review-v1.json', null, ['evidenceDigest', 'confirmationSha256']]]) {
    const root = parseFields(JSON_FILES[file].fields), node = where ? root.fields.get(where) ?? root.fields.get('sourceCoverage')?.fields.get(where) : root
    for (const key of keys) equal((node.items ?? node).fields.get(key).digest, 'content', `${file} ${where} ${key}`)
  }
})

test('a PDF is the one the layout page registers, whether or not it lags behind the text', () => {
  refusesMinted(written, ['layout'], page => {
    const [first, second] = page.files
    page.files = [{ ...first, sha256: second.sha256, byteLength: second.byteLength }, { ...second, sha256: first.sha256, byteLength: first.byteLength }, ...page.files.slice(2)]
  }, /不是排版页登记的那份 PDF/u, undefined, true)
})

test('PDFs that lag behind the text are allowed only when the catalog says so, and only when it is true', () => {
  const { catalog } = written
  throws(() => bind({ ...catalog, pdfBehind: true }), refused(/就是按这份内容排的/u))
  const draft = change(written, ['layout'], page => { page.fields[PRODUCTS]['/inputDigest'] = sha256(Buffer.from('earlier text')) })
  throws(() => mintCatalog({ draft, objects, out: outside() }), refused(/没有写明 PDF 落后/u))
  throws(() => mintCatalog({ draft, objects, out: outside(), pdfBehind: true }), refused(/PDF 清单/u)) // 光目录说落后不算，PDF 清单要写着差在哪
  const record = { schemaVersion: 'paper-pdf-behind-v1', typesetFrom: { revisionId: 'rev-1', bundleDigest: sha256(Buffer.from('earlier')) }, inputDigest: read(path.join(written.directory, PRODUCTS)).inputDigest,
    changes: [{ path: 'paperAsset.content.groups.g.passage.paragraphs[0].text', before: 'the watre', after: 'the water' }] }
  const lagging = more => {
    const catalog = change({ ...written, catalog: draft }, ['layout'], page => { page.fields[PRODUCTS]['/behind'] = { ...record, ...more } })
    return { ...catalog, files: catalog.files.map(file => (file.path === PRODUCTS ? { ...file, keys: { ...file.keys, '': [...file.keys[''], 'behind'] } } : file)) }
  }
  throws(() => mintCatalog({ draft: lagging({ inputDigest: sha256(Buffer.from('another text')) }), objects, out: outside(), pdfBehind: true }), refused(/PDF 清单/u))
  const out = outside()
  mintCatalog({ draft: lagging(), objects, out, pdfBehind: true })
  equal(read(path.join(out, PRODUCTS)).inputDigest, sha256(Buffer.from('earlier text')))
})

test('source references that never named their producer are bound by the version the catalog records', async () => {
  const { directory, manifest } = await sealed('old', capturePaper(), { oldReferences: true })
  const { catalog } = splitPaper({ dir: directory, manifest, objects })
  equal(catalog.replayReferencesAs, LEGACY_OCR_SOURCE_REFERENCES_PRODUCER_VERSION)
  const { replayReferencesAs: _, ...silent } = catalog
  throws(() => bind(silent), refused(/没写按哪一版算/u))
  throws(() => bind(tidyCatalog({ ...written.catalog, replayReferencesAs: LEGACY_OCR_SOURCE_REFERENCES_PRODUCER_VERSION })), refused(/另写了一版/u))
  throws(() => bind({ ...catalog, replayReferencesAs: OCR_SOURCE_REFERENCES_PRODUCER_VERSION }), refused(/只会是/u))
})

test('splitting refuses an old format, an unknown file or field, and an order the rules do not give', () => {
  const reseal = (name, file, edit) => {
    const dir = path.join(root, `sealed-${name}`)
    cpSync(written.directory, dir, { recursive: true })
    const target = path.join(dir, file)
    const value = existsSync(target) ? read(target) : {}
    writeFileSync(target, JSON.stringify(edit(value) ?? value, null, 2))
    const bytes = readFileSync(target), entry = { path: file, sha256: sha256(bytes), byteLength: bytes.length }
    const files = written.manifest.files.map(known => (known.path === file ? { ...known, ...entry } : known))
    if (!files.some(known => known.path === file)) files.push({ ...entry, role: 'config', mediaType: 'application/json' })
    const manifest = { ...written.manifest, files }
    return { dir, objects, manifest: { ...manifest, bundleDigest: reviewBundleDigest(manifest) } }
  }
  throws(() => splitPaper({ dir: written.directory, objects, manifest: { ...written.manifest, schemaVersion: 'web-import-review-bundle-v2' } }), refused(/schemaVersion 是 web-import-review-bundle-v2/u))
  throws(() => splitPaper({ dir: written.directory, objects, manifest: { ...written.manifest, removedFiles: [] } }), refused(/removedFiles/u))
  // The sealed list is checked even when nothing is bound again afterwards, as when two versions are only compared.
  for (const file of ['products/economy8.pdf', SUMMARIES]) for (const wrong of [{ sha256: sha256(Buffer.from('another')) }, { byteLength: 1 }]) {
    const manifest = { ...written.manifest, files: written.manifest.files.map(known => (known.path === file ? { ...known, ...wrong } : known)) }
    throws(() => splitPaper({ dir: written.directory, objects, manifest, verify: false }), refused(/和封存清单对不上/u), file)
  }
  throws(() => splitPaper(reseal('file', 'notes.json', () => ({ x: 1 }))), refused(/没有登记文件 notes\.json/u))
  throws(() => splitPaper(reseal('unregistered', SUMMARIES, value => { value.note = 'x' })), { unregistered: true })
  throws(() => splitPaper(reseal('field', SUMMARIES, value => { value.note = 'x' })), refused(/没有登记字段 .*note/u))
  // A picture kept as proof is placed while the paper is taken apart; what stops this one comes later.
  const paper = read(path.join(written.directory, MATERIAL)), region = { x: 0.1, y: 0.7, width: 0.8, height: 0.15 }
  const proven = disposition => reseal(`proof-${disposition}`, MATERIAL, value => {
    value.media.push({ mediaId: `media:${paper.paperId}:proof`, usage: 'visual_proof', kind: 'figure', mimeType: 'image/png', sha256: sha256(Buffer.from('proof')), extraction: { page: 1, region } })
    value.sourceCoverage.visuals.push({ visualId: `visual:${paper.paperId}:proof`, page: 1, region, disposition, targetId: paper.groups[0].groupId })
  })
  const why = disposition => {
    const { adoptAuthority, candidate, loaded, sha } = Recompute.prototype
    // The picture has no file here, so the Candidate is not compiled again.
    Recompute.prototype.candidate = () => ({ source: { sha256: written.manifest.sourceDigest }, candidateDigest: written.manifest.candidateDigest })
    Recompute.prototype.sha = function (file) { return file === MATERIAL ? written.manifest.files.find(entry => entry.path === MATERIAL) : sha.call(this, file) }
    Recompute.prototype.adoptAuthority = () => canonicalAuthorityReferences.at(-1)
    Recompute.prototype.loaded = () => ({ materialization: paper })
    try { splitPaper(proven(disposition)); return '' } catch (error) { return error.message } finally { Object.assign(Recompute.prototype, { adoptAuthority, candidate, loaded, sha }) }
  }
  ok(/^活页拒绝/u.test(why('structured_answer_region')), why('structured_answer_region'))
  doesNotMatch(why('structured_answer_region'), /归哪个题组判定不了/u)
  ok(/proof 归哪个题组判定不了/u.test(why('content_media')), why('content_media'))
  throws(() => splitPaper(reseal('order', SUMMARIES, value => { value.groups.reverse() })), refused(/次序不是规则排出来的次序/u))
})
