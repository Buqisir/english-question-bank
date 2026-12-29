// The rules of the ownership table, applied: what belongs on which page, and in what order it goes back.
// Splitting and binding both run these checks, so a page is judged by its own content and never by
// comparing it with an old whole paper.
import path from 'node:path'
import { supportedFamilies } from '../../server/paper-import-ai/publicSearchMetadata.mjs'
import {
  CROSS_GROUP_REFERENCES, GROUP_ID_ALIASES, JSON_FILES, KEPT_FILES, MANIFEST_FIELDS, PAGE_KINDS, parseFields,
} from './ownership-table.mjs'

export const PAGE_VERSION = 'loose-leaf-page-v1'
export const CATALOG_VERSION = 'loose-leaf-catalog-v1'
export const MANIFEST = '(manifest)'
export const MATERIALIZATION = 'materialization/nck1-source-materialization-v1.json'
export const SPELLING = 'spelling-review-v1.json'
export const LISTENING_REVIEW = 'listening-review-v1.json'
export const OCR_REPORT = 'agent-ocr-correction-report-v2.json'
export const REFERENCES = 'source-references-v1.json'
export const PRODUCTS = 'products/manifest-v1.json'
export const CONFIRMATION = 'materialization/nck1-ocr-source-confirmation-v1.json'
export const OCR_EVIDENCE = 'materialization/nck1-ocr-source-evidence-v1.json'
export const DIGEST = /^(?:sha256:)?[0-9a-f]{64}$/u

export function refuse(message) {
  throw Object.assign(new Error(`活页拒绝：${message}`), { code: 'LOOSE_LEAF_REFUSED' })
}

/** Refused only because the table does not know this file or field yet: one line there may be all it needs. */
export function refuseUnregistered(what) {
  try { refuse(`归属表没有登记${what}`) } catch (error) { throw Object.assign(error, { unregistered: true }) }
}

const TABLE = new Map(Object.entries(JSON_FILES).map(([file, { home, fields }]) => [file, { home, root: parseFields(fields) }]))
TABLE.set(MANIFEST, { root: parseFields(MANIFEST_FIELDS) })

export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
export const pageId = (kind, key) => (kind === 'group' ? `group ${key}` : kind)
export const pageName = id => (id.startsWith('group ') ? `${PAGE_KINDS.group} ${id.slice(6)}` : PAGE_KINDS[id] ?? id)

export function tableOf(file) {
  return TABLE.get(file) ?? refuseUnregistered(`文件 ${file}`)
}

export function keptRule(file) {
  if (typeof file !== 'string' || path.posix.normalize(file) !== file || path.posix.isAbsolute(file) || file.startsWith('..') || file.includes('\\')) refuse(`文件路径不安全 ${file}`)
  return KEPT_FILES.find(({ pattern }) => {
    const [head, tail] = pattern.split('*')
    return tail === undefined ? file === head
      : file.startsWith(head) && file.endsWith(tail) && file.length > head.length + tail.length && !file.slice(head.length).includes('/')
  }) ?? null
}

// --- fields ------------------------------------------------------------------------------------

const MARK = '='
const isMark = value => isObject(value) && Object.keys(value).length === 1 && typeof value[MARK] === 'string'
const childOf = (node, key, where) => node.fields?.get(key) ?? node.any ?? refuseUnregistered(`字段 ${where}`)

function checkLeaf(node, value, where) {
  if (value !== null && typeof value === 'object' && (Array.isArray(value) ? value.length : Object.keys(value).length)) refuseUnregistered(`字段 ${where} 的内容`)
  if (typeof value === 'string' && DIGEST.test(value) && !node.digest && !node.recipe) refuse(`${where} 是校验值，归属表没有写明它是哪一类`)
}

// A stored value: every field registered, computed fields replaced by the name of their recipe.
// `follows(path)` says whether a kept file holds digests that are computed again.
export function seal(node, value, where, onComputed, follows) {
  if (node.recipe && !node.stored) refuse(`${where} 该现算，不该存`)
  if (Array.isArray(value)) {
    if (!node.items) { checkLeaf(node, value, where); return [] }
    return value.map((item, index) => seal(node.items, item, `${where}/${index}`, onComputed, follows))
  }
  if (isObject(value)) {
    if (!node.fields && !node.any) { checkLeaf(node, value, where); return {} }
    return Object.fromEntries(Object.entries(value).map(([key, item]) => {
      const child = childOf(node, key, `${where}/${key}`)
      if (!child.recipe || child.stored) return [key, seal(child, item, `${where}/${key}`, onComputed, follows)]
      onComputed({ where: `${where}/${key}`, recipe: child.recipe, sibling: value.path, value: item })
      return [key, child.evidence && !follows(value.path) ? item : { [MARK]: child.recipe }]
    }))
  }
  checkLeaf(node, value, where)
  return value
}

export function unseal(node, value, where, compute, follows) {
  if (Array.isArray(value)) return value.map((item, index) => unseal(node.items ?? refuse(`归属表没有登记字段 ${where} 的内容`), item, `${where}/${index}`, compute, follows))
  if (isObject(value)) {
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      const child = childOf(node, key, `${where}/${key}`)
      const computed = child.evidence ? follows(value.path) : Boolean(child.recipe) && !child.stored
      if (computed !== isMark(item)) refuse(`${where}/${key} ${computed ? '该现算，页里却写了值' : '页里写成了现算，归属表说该存'}`)
      if (computed && item[MARK] !== child.recipe) refuse(`${where}/${key} 的算法名和归属表不同`)
      if (child.evidence && !computed && item !== compute(child.recipe, value.path)) refuse(`${where}/${key} 登记的不是 ${value.path} 这份证据`)
      out[key] = computed ? compute(child.recipe, value.path) : unseal(child, item, `${where}/${key}`, compute, follows)
    }
    return out
  }
  checkLeaf(node, value, where)
  return value
}

// --- the paper as its group pages describe it ----------------------------------------------------

// A block and what stands inside it: framed columns hold blocks of their own.
const allBlocks = blocks => blocks.flatMap(block => [block, ...(block.columns ?? []).flatMap(column => allBlocks(column.blocks))])
// Every picture a group shows: in a figure block, in a table cell, under a stem, or as an option.
const shownMedia = (blocks, questions) => [...blocks.flatMap(block => [block.mediaId, ...(block.rows ?? []).flatMap(row => row.cells.flatMap(cell => cell.content.map(item => item.mediaId)))]),
  ...questions.flatMap(question => (question.options ?? []).map(option => option.figure?.mediaId))].filter(Boolean)

const TOKEN_TAIL = '[A-Za-z0-9._:-]*'

/** Ids, numbers and ownership, read from group objects in 题组 order. `answers` holds each group's answers. */
export function paperModel(paperId, groups, answers) {
  const order = groups.map(group => group.groupId)
  if (new Set(order).size !== order.length) refuse('有两个题组用了同一个 groupId')
  const questions = new Map(), targets = new Map(), media = new Map()
  const claim = (map, id, groupId) => {
    if (typeof id !== 'string') return
    if (map.has(id) && map.get(id) !== groupId) refuse(`${id} 同时在两个题组里`)
    map.set(id, groupId)
  }
  const numbers = new Map()
  for (const { groupId, blocks, questions: own } of groups) {
    numbers.set(groupId, new Set(own.map(question => question.canonicalNumber)))
    // Only within a 题组: 2020 国家卷的短文改错从 1 起编，排在 21 以后的题组后面。
    // 2020 全国Ⅱ、Ⅲ 的短文改错原卷没印题号，十处全是 null。
    const unnumbered = own.length && own.every(question => question.canonicalNumber === null)
    if (!unnumbered && own.some((question, index) => question.canonicalNumber === null || (index && question.canonicalNumber <= own[index - 1].canonicalNumber))) refuse(`${groupId} 的题号没有递增`)
    for (const question of own) { claim(questions, question.questionId, groupId); claim(targets, question.questionId, groupId) }
    const every = [...allBlocks(blocks), ...own.flatMap(question => question.stemFigures ?? [])]
    claim(targets, groupId, groupId)
    for (const block of every) claim(targets, block.blockId, groupId)
    for (const mediaId of shownMedia(every, own)) { claim(media, mediaId, groupId); claim(targets, mediaId, groupId) }
  }
  const all = [...numbers.values()].flatMap(set => [...set])
  if (new Set(all).size !== all.length) refuse('有一个题号同时在两个题组里')
  return { paperId, order, listOrder: {}, orderUsed: new Set(), slots: new Map(groups.map(({ groupId, slotId }) => [groupId, slotId])), groups, answers, questions, targets, media, numbers, rank: new Map(order.map((id, index) => [id, index])) }
}

export function groupWithTask(model, taskType) {
  const found = model.groups.filter(group => group.writingTask?.taskType === taskType)
  if (found.length !== 1) refuse(`${taskType} 写作题组应当恰好一个，实际 ${found.length} 个`)
  return found[0].groupId
}

// Every id on a page that names this paper must belong to the page. An id that cannot be placed is refused too.
// Media and visual ids carry no group name; the list rules already place those by the block they belong to.
export function checkIds(model, id, fields) {
  const group = id.startsWith('group ') ? id.slice(6) : null
  const pattern = new RegExp(`(paper-[a-z0-9-]+):(${TOKEN_TAIL})`, 'gu')
  const own = [...[...model.media].filter(([, owner]) => owner === group).map(([mediaId]) => mediaId),
    ...(fields[MATERIALIZATION]?.['/sourceCoverage/visuals'] ?? []).map(visual => visual.visualId),
    // 杭州 2026-04 names its essay paragraphs after the place in the answers, not after the 题组.
    ...(group && model.references ? [...essayParagraphs(model)].filter(([, { groupId }]) => groupId === group).map(([paragraphId]) => paragraphId) : []),
    // The picture that the option pictures were cut from is shown nowhere; the decision about them names it.
    ...(fields[MATERIALIZATION]?.['/inImageOptionLabels'] ?? []).map(decision => decision.parentMediaId).filter(mediaId => mediaId && !model.media.has(mediaId))]
  // An id may also name no group at all, only a place in the scan or a recording segment. The page that has it owns it.
  const nameless = new Set([...[...model.targets].filter(([, owner]) => owner === group).map(([target]) => target),
    ...(id === 'listening' ? fields[MATERIALIZATION]?.['/listening']?.transcript ?? [] : []).map(segment => segment.segmentId)].flatMap(entry => entry.match(pattern) ?? []))
  const segments = (fields[MATERIALIZATION]?.['/listening']?.transcript ?? []).map(segment => segment.segmentId)
  // `listening:<paper>:2` is a segment and `listening:<paper>:2:1` its first sentence, not question 2 of a 题组.
  const heard = (text, at, token) => text.slice(0, at).endsWith('listening:') && segments.some(segment => { const whole = `listening:${token}`; return whole === segment || (whole.startsWith(`${segment}:`) && /^\d+$/u.test(whole.slice(segment.length + 1))) })
  const names = groupId => [groupId.split(':').at(-1), groupId.split(':').at(-1).replaceAll('.', '-'), model.slots.get(groupId), ...Object.entries(GROUP_ID_ALIASES).filter(([, slug]) => groupId.endsWith(`:${slug}`)).map(([alias]) => alias)].filter(Boolean)
  const called = (slugs, first) => slugs.some(slug => first === slug || first.startsWith(`${slug}-`))
  const slugs = group ? names(group) : []
  const others = model.order.filter(groupId => groupId !== group)
  const visit = (file, value, where) => {
    if (typeof value === 'string') {
      for (const { 0: token, 1: paper, 2: rest, index: at } of value.matchAll(pattern)) {
        if (paper !== model.paperId) refuse(`${pageName(id)} 的 ${file}${where} 是别的卷的号 ${token}`)
        if (own.some(entry => entry.endsWith(token)) || heard(value, at, token)) continue
        const first = rest.split(':')[0]
        const number = /^q?(\d+)/u.exec(first)?.[1]
        const fits = (group && (number ? model.numbers.get(group).has(Number(number)) : called(slugs, first)))
          || (nameless.has(token) && !others.some(other => (number ? model.numbers.get(other).has(Number(number)) : called(names(other), first))))
        if (!fits && !CROSS_GROUP_REFERENCES.some(entry => entry.file === file && entry.path === where.replace(/\/\d+/gu, '/*'))) refuse(`${pageName(id)} 的 ${file}${where} 有不属于本页的号 ${token}`)
      }
    } else if (Array.isArray(value)) value.forEach((item, index) => visit(file, item, `${where}/${index}`))
    else if (isObject(value)) {
      for (const [key, item] of Object.entries(value)) {
        visit(file, key, `${where} 的键`)
        if (group && (key === 'canonicalNumber' || key === 'blankNo') && !model.numbers.get(group).has(item)) refuse(`${pageName(id)} 的 ${file}${where}/${key} 是别组的题号 ${item}`)
        visit(file, item, `${where}/${key}`)
      }
    }
  }
  for (const [file, parts] of Object.entries(fields)) for (const [where, value] of Object.entries(parts)) visit(file, value, where)
}

// --- pointers into the materialization -----------------------------------------------------------

export function readPointer(root, pointer) {
  return pointer.split('/').slice(1).reduce((value, key) => (value !== null && typeof value === 'object' && Object.hasOwn(value, key) ? value[key] : undefined), root)
}

// The page that owns the text at a pointer, read from the table itself.
function pointerOwner(model, pointer) {
  const [, first, index] = pointer.split('/')
  if (first === 'groups') return `group ${model.order[index] ?? refuse(`指到了没有的题组 ${pointer}`)}`
  if (first === 'answers') return `group ${model.answerAt(Number(index)).groupId}`
  let node = tableOf(MATERIALIZATION).root
  for (const key of pointer.split('/').slice(1)) {
    node = childOf(node, key, `${MATERIALIZATION}${pointer}`)
    if (node.owner) return node.owner
    if (!node.mixed) break
  }
  return refuse(`${pointer} 指的地方归谁，归属表没写`)
}

// Pointers of a group are kept relative to it, so another group's order never touches this page.
function toRelative(model, pointer) {
  const [, first, index, ...rest] = pointer.split('/')
  if (first === 'groups') return ['@group', ...rest].join('/')
  if (first === 'answers') return ['@answer', model.answerAt(Number(index)).position, ...rest].join('/')
  return pointer
}

function toAbsolute(model, pointer, id) {
  const [first, ...rest] = pointer.split('/')
  const group = id.startsWith('group ') ? id.slice(6) : null
  const back = absolute => (toRelative(model, absolute) === pointer ? absolute : refuse(`${pageName(id)} 的位置 ${pointer} 不是规定的写法`))
  if (!group) return pointer.startsWith('/') && !/^\/(?:groups|answers)\//u.test(pointer) ? pointer : refuse(`${pageName(id)} 里有指向题组的位置 ${pointer}`)
  if (first === '@group') return back(['/groups', model.rank.get(group), ...rest].join('/'))
  if (first === '@answer') return back(['/answers', model.answerIndex(group, Number(rest[0])), ...rest.slice(1)].join('/'))
  return refuse(`${pageName(id)} 里有不属于本组的位置 ${pointer}`)
}

function withAnswers(model) {
  const flat = model.order.flatMap(groupId => (model.answers.get(groupId) ?? []).map((answer, position) => ({ groupId, position })))
  model.answerAt = index => flat[index] ?? refuse(`指到了没有的答案 /answers/${index}`)
  model.answerIndex = (groupId, position) => {
    const index = flat.findIndex(entry => entry.groupId === groupId && entry.position === position)
    return index < 0 ? refuse(`指到了没有的答案 ${groupId} 第 ${position + 1} 个`) : index
  }
  return model
}

export const makeModel = (...args) => withAnswers(paperModel(...args))

const MAPPED_POINTERS = {
  'by-spelling-pointer': (element, map) => ({ ...element, jsonPointer: map(element.jsonPointer) }),
  'by-ocr-pointer': (element, map) => ({
    ...element, materializationTarget: { ...element.materializationTarget, jsonPointer: map(element.materializationTarget.jsonPointer) },
    ...(element.standardizationProjection ? { standardizationProjection: { ...element.standardizationProjection, targetPointer: map(element.standardizationProjection.targetPointer) } } : {}),
  }),
}
export const relativeElement = (model, split, element) => MAPPED_POINTERS[split]?.(element, pointer => toRelative(model, pointer)) ?? element
export const absoluteElement = (model, split, element, id) => MAPPED_POINTERS[split]?.(element, pointer => toAbsolute(model, pointer, id)) ?? element

// --- shared lists --------------------------------------------------------------------------------

const groupPage = (model, groupId, what) => (model.rank.has(groupId) ? `group ${groupId}` : refuse(`${what} 归哪个题组判定不了`))
// A picture kept only as proof is shown nowhere: the answer region cut from the very same place names its 题组.
const proofOwner = (model, { usage, extraction }) => (usage !== 'visual_proof' ? undefined : model.targets.get((model.visuals ?? []).find(visual =>
  visual.disposition === 'structured_answer_region' && visual.page === extraction?.page && same(visual.region, extraction?.region))?.targetId))
const pageRank = (model, id) => (id.startsWith('group ') ? model.rank.get(id.slice(6)) : model.order.length)
const essayParagraphs = model => (model.essays ??= new Map(model.references.flatMap(group => [...group.essays.entries].flatMap(entry =>
  entry.paragraphs.map(paragraph => [paragraph.paragraphId, group.groupId]))).map(([id, groupId], index) => [id, { groupId, index }])))
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const SPELLING_SECTIONS = ['groups', 'answers', 'listening/questions', 'listening/transcript']

function spellingRank(pointer) {
  const [, first, second] = pointer.split('/')
  const section = SPELLING_SECTIONS.indexOf(first === 'groups' || first === 'answers' ? first : `${first}/${second}`)
  if (section < 0) refuse(`拼写复核的 ${pointer} 排在哪里，规则没写`)
  return [section, section < 2 ? Number(second) : 0]
}

// owner(element) names the page, id(element) must be unique, rank(element, page) orders the list. The tools that write a
// `listable` list may use another order; the cover page then lists the ids of that file.
// Elements of one page keep the order they have on that page.
const LISTS = {
  'by-group': { owner: (m, e) => groupPage(m, e.groupId, e.groupId), id: e => e.groupId, rank: (m, e, page) => [pageRank(m, page)] },
  'by-question': { owner: (m, e) => (m.questions.has(e.questionId) ? `group ${m.questions.get(e.questionId)}`
    : /^question:listening:/u.test(e.questionId) ? 'listening' : refuse(`${e.questionId} 归哪个题组判定不了`)),
  id: e => e.questionId, rank: (m, e, page) => [pageRank(m, page), page === 'listening' ? 0 : [...m.questions.keys()].indexOf(e.questionId)] },
  'by-media': { owner: (m, e) => groupPage(m, m.media.get(e.mediaId) ?? proofOwner(m, e), e.mediaId), id: e => e.mediaId, rank: (m, e, page) => [pageRank(m, page)], listable: true },
  // Furniture (a frame, a page ornament) is part of the scan and of no 题组.
  'by-visual-target': { owner: (m, e) => (e.disposition === 'furniture' && e.targetId === null ? 'source' : groupPage(m, m.targets.get(e.targetId), e.visualId)), id: e => e.visualId, rank: (m, e, page) => [pageRank(m, page)], listable: true },
  'by-spelling-pointer': { owner: (m, e) => pointerOwner(m, e.jsonPointer), id: e => e.jsonPointer, rank: (m, e) => spellingRank(e.jsonPointer) },
  'by-ocr-pointer': { owner: (m, e) => pointerOwner(m, e.materializationTarget.jsonPointer), id: e => `${e.ocrItemId} ${e.materializationTarget.jsonPointer}`,
    rank: (m, e) => [m.ocrItems().get(e.ocrItemId) ?? refuse(`原卷确认表里没有 ${e.ocrItemId}`), m.pointers().get(e.materializationTarget.jsonPointer) ?? refuse(`指到了没有的文字 ${e.materializationTarget.jsonPointer}`)], listable: true },
  'by-join': { owner: (m, e) => groupPage(m, e.groupId, e.joinId), id: e => e.joinId, rank: (m, e) => [e.joinId], listable: true },
  'by-essay-paragraph': { owner: (m, e) => groupPage(m, essayParagraphs(m).get(e.paragraphId)?.groupId, e.paragraphId), id: e => JSON.stringify(e),
    rank: (m, e) => [essayParagraphs(m).get(e.paragraphId).index] },
}

const compareRanks = (a, b) => a.reduce((result, value, index) => result || byCodeUnit(value, b[index]), 0)
const byRank = (a, b) => compareRanks(a.rank, b.rank)

const ranked = (model, split, entries) => entries.map(entry => ({ ...entry, id: LISTS[split].id(entry.element), rank: LISTS[split].rank(model, entry.element, entry.page) }))

/** The ids of a list that is not in the order of its rule, for the cover page; null when the rule gives that order. */
export function ownOrder(model, split, entries, list) {
  if (!LISTS[split].listable) return null
  const ids = list.map(element => LISTS[split].id(element))
  return same(ranked(model, split, entries).sort(byRank).map(({ id }) => id), ids) ? null : ids
}

/** Puts `{ element, page }` entries, listed page by page, in the order the rule names, or in the one the cover page lists. */
export function orderList(model, split, entries, where) {
  const rule = LISTS[split]
  const seen = new Set()
  for (const { element, page } of entries) {
    const owner = rule.owner(model, element)
    const id = rule.id(element)
    if (owner !== page) refuse(`${where} 的 ${id.slice(0, 120)} 该在 ${pageName(owner)}，却放在 ${pageName(page)}`)
    if (seen.has(id)) refuse(`${where} 的 ${id.slice(0, 120)} 重复`)
    seen.add(id)
  }
  let placed = ranked(model, split, entries)
  const listed = rule.listable && model.listOrder[where]
  if (listed) {
    model.orderUsed.add(where)
    if (listed.length !== seen.size || new Set(listed).size !== seen.size || listed.some(id => !seen.has(id))) refuse(`卷面页列的 ${where} 的次序和各页的内容不是同一批`)
    const position = new Map(listed.map((id, index) => [id, index]))
    const own = placed.map(entry => ({ ...entry, rank: [position.get(entry.id)] }))
    if (same(placed.sort(byRank).map(({ id }) => id), listed)) refuse(`${where} 就是按规则排的，卷面页不该再列一遍`)
    placed = own
  }
  // The rule sorts them anyway, so another order on the page would be the same content under another name.
  for (const [index, entry] of placed.entries()) if (index && placed[index - 1].page === entry.page && byRank(placed[index - 1], entry) > 0) refuse(`${where} 在 ${pageName(entry.page)} 里的次序不是规定的次序`)
  return placed.sort(byRank).map(entry => entry.element)
}

export const listOwner = (model, split, element) => LISTS[split].owner(model, element)

/** OCR item positions and pointer positions, worked out when a list first needs them. */
export function addPositions(model, materialization, confirmation) {
  let items, pointers
  model.ocrItems = () => (items ??= new Map(confirmation().documents.flatMap(document => document.pages.flatMap(page => page.orderedItems.map(item => item.itemId))).map((id, index) => [id, index])))
  model.pointers = () => {
    if (pointers) return pointers
    pointers = new Map()
    const visit = (value, pointer) => {
      if (typeof value === 'string') pointers.set(pointer, pointers.size)
      else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) visit(item, `${pointer}/${key}`)
    }
    visit(materialization, '')
    return pointers
  }
  return model
}

// --- what a page must agree with -----------------------------------------------------------------

/** Corrections must still describe the text they point at. */
export function checkCorrections(materialization, spelling, report) {
  for (const target of spelling?.targets ?? []) {
    if (readPointer(materialization, target.jsonPointer) !== target.before) refuse(`拼写复核 ${target.jsonPointer} 的原文和正文不一致`)
  }
  for (const entry of report?.entries ?? []) {
    const { jsonPointer } = entry.materializationTarget
    if (readPointer(materialization, jsonPointer) !== entry.after) refuse(`校对记录 ${jsonPointer} 的改后文字和正文不一致`)
    if (entry.standardizationProjection && entry.standardizationProjection.targetPointer !== jsonPointer) refuse(`校对记录 ${jsonPointer} 的标准化位置不一致`)
  }
}

/** Every scored question has one answer, no group lacks its search metadata or captured essays, and a writing group carries only its own kind. */
export function checkGroups(model, files) {
  for (const group of model.groups) {
    const answered = (model.answers.get(group.groupId) ?? []).map(answer => answer.questionId)
    if (!same(answered, group.questions.map(question => question.questionId))) refuse(`${group.groupId} 的题目和答案对不上`)
  }
  const covers = (file, wanted) => {
    if (files[file] && !same(files[file].groups.map(entry => entry.groupId), wanted.map(group => group.groupId))) refuse(`${file} 没有把该有的题组写全`)
  }
  covers('public-search-metadata-v1.json', model.groups.filter(group => supportedFamilies.has(group.family)))
  covers(REFERENCES, model.groups.filter(group => group.writingTask))
  for (const entry of files[REFERENCES]?.groups ?? []) {
    if (entry.groupId !== groupWithTask(model, entry.taskType)) refuse(`${entry.groupId} 的范文写成了 ${entry.taskType}`)
  }
}

// --- how a file is written -----------------------------------------------------------------------

const STYLES = [0, 1, 2].flatMap(indent => [true, false].map(newline => ({ indent, newline })))

// Every number with its place, in the order it is written.
function numberPlaces(value, pointer = '') {
  if (typeof value === 'number') return [{ pointer, value }]
  return value && typeof value === 'object' ? Object.entries(value).flatMap(([key, item]) => numberPlaces(item, `${pointer}/${key}`)) : []
}
const NUMBERS = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/gu
const numbersIn = text => [...text.matchAll(NUMBERS)].filter(([token]) => token[0] !== '"')

/** `pointZero` lists the whole numbers written as `78.0`, the way Python writes them; a number that is no longer whole is written as it is. */
export function writeStyle(value, { indent, newline, pointZero }) {
  const text = `${JSON.stringify(value, null, indent)}${newline ? '\n' : ''}`
  if (!pointZero) return text
  const wanted = new Set(pointZero), places = numberPlaces(value)
  let at = -1
  return text.replace(NUMBERS, token => (token[0] === '"' || !wanted.has(places[at += 1].pointer) || !Number.isInteger(places[at].value) ? token : `${token}.0`))
}

export function readStyle(file, text, value) {
  const plain = STYLES.find(style => writeStyle(value, style) === text)
  if (plain) return plain
  const places = numberPlaces(value), written = numbersIn(text)
  const pointZero = places.filter((place, index) => written[index]?.[0] === `${place.value}.0`).map(({ pointer }) => pointer)
  return (pointZero.length ? STYLES.map(style => ({ ...style, pointZero })).find(style => writeStyle(value, style) === text) : undefined) ?? refuse(`${file} 的空白或数字写法认不出`)
}
