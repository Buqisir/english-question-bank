import { createHash } from 'node:crypto'
import path from 'node:path'
import { readSelection, buildSelectionSourceFromConsumption } from '../../shared/paper-selection/sourceProjection.mjs'
import { indexRangeOf } from '../../shared/paper-selection/indexText.mjs'
import { REQUEST_SCHEMA } from '../../shared/paper-selection/constants.mjs'
import { neighbourWords } from '../../shared/paper-dictionary/sharedForms.mjs'
import { abbreviationAt, abbreviationOf } from '../../shared/paper-dictionary/abbreviations.mjs'
import { pronunciationsFor } from '../../shared/paper-dictionary/pronunciations.mjs'
import { plainSenses } from '../../shared/paper-dictionary/plainGloss.mjs'
import { classifyCompleteEnglishWord } from '../../shared/paper-dictionary/wordToken.mjs'
import { hashPhraseBlock } from '../../shared/paper-dictionary/phraseOccurrence.mjs'
import { extractNotebookOccurrence } from '../../shared/vocabulary-notebook/occurrence.mjs'
import {
  anchorFromLegacy, anchorFromSelection, blockKeyOf, blockSentences, indexSourceBlocks, pagePlaces, realign, sentenceDigest, sentenceRange, verifyAnchor,
} from '../../shared/vocabulary-notebook/anchor.mjs'
import { alignGloss } from '../../shared/vocabulary-notebook/highlight.mjs'
import {
  NOTEBOOK_ADD_SCHEMA, NOTEBOOK_ADD_V2_SCHEMA, NOTEBOOK_BATCH_LIMIT, NOTEBOOK_BATCH_SCHEMA, NOTEBOOK_CONTEXT_QUOTA,
  NOTEBOOK_PAGE_SIZE, NOTEBOOK_SCHEMA, NOTEBOOK_SENTENCE_LIMIT,
} from '../../shared/vocabulary-notebook/constants.mjs'
import { buildSenseCandidates } from '../paper-dictionary/sensePick.mjs'
import { entryRedirects } from '../paper-dictionary/entryRedirects.mjs'
import { isExtraEntryId } from '../paper-dictionary/extraEntryCards.mjs'
import { nounPossessiveTail } from '../../shared/paper-dictionary/nounPossessive.mjs'
import { enrichWithGaokao, sharedGaokaoVocabulary } from '../paper-dictionary/gaokao.mjs'
import { lookupSurface, openPaperDictionary } from '../paper-dictionary/store.mjs'
import { readPaperTranslationConfig } from '../paper-translation/config.mjs'
import { createSourceNames, groupTypeOf } from '../paper-title/sourceNames.mjs'
import { createNotebookSenseAdapter } from './flashSense.mjs'
import {
  createVocabularyNotebookStore, ensureVocabularyNotebookShape, parseParts, parseRanges, storedAnchor,
} from './store.mjs'

const V1_KEYS = new Set(['schemaVersion', 'clientMutationId', 'paperId', 'sourceRevision', 'segments'])
const V2_KEYS = new Set(['schemaVersion', 'clientMutationId', 'item'])
const BATCH_KEYS = new Set(['schemaVersion', 'clientMutationId', 'items'])
const ITEM_KEYS = new Set(['paperId', 'sourceRevision', 'anchor', 'entryId', 'senseId'])
const ANCHOR_KEYS = new Set(['source', 'groupId', 'blockKind', 'blockId', 'paragraphId', 'questionId', 'optionLabel',
  'segmentId', 'sentenceId', 'sentenceText', 'sentence', 'sentenceStart', 'start', 'end', 'parts', 'blockHash', 'audio'])
const FRAGMENT_ROLES = new Set(['option', 'option-bank', 'table-cell', 'question-stem', 'figure-caption', 'instruction'])
const SORTS = new Set(['recent', 'frequency', 'alpha'])
const GROUP_TYPES = new Set(['reading', 'cloze', 'grammarFill', 'sevenChoices', 'listening', 'writing', 'errorCorrection', 'other'])

function fail(code, message, status = 400) {
  const error = new Error(message)
  error.code = code
  error.status = status
  return error
}

const invalid = () => fail('NOTEBOOK_REQUEST_INVALID', '加入生词本的请求不正确')
const isEntryKey = key => typeof key === 'string' && !/^(?:lemma|surface):/u.test(key)
const digestOf = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
// Logs name a learner by a short hash, never the id itself.
const userTag = userId => createHash('sha256').update(`notebook-log:${userId}`).digest('hex').slice(0, 12)

// Where each group sits in the paper. Its name is made at display time (server/paper-title/sourceNames.mjs), never stored.
function groupOrders(consumption) {
  const groups = (consumption?.visibleStructure || []).filter(item => item?.kind === 'group' && typeof item.groupId === 'string')
  return new Map([...new Set(groups.map(item => item.groupId))].map((groupId, order) => [groupId, { order }]))
}

function surfaceSnapshot(surface, strategy) {
  return {
    lexicalKey: `surface:${surface.toLowerCase()}`,
    headword: surface,
    lexicalStrategy: strategy,
    dictionaryVersion: null,
    pronunciations: [],
    candidates: [],
    choices: [],
  }
}

function snapshotFromEntries(entries, dictionaryVersion) {
  const enriched = enrichWithGaokao(entries, sharedGaokaoVocabulary())
  const headword = enriched[0].headword
  const pronunciations = []
  for (const entry of enriched) {
    for (const group of entry.posGroups || []) {
      const items = []
      for (const pronunciation of group.pronunciations || []) {
        if (!pronunciation.ipa) continue
        if (items.some((item) => item.dialect === pronunciation.dialectLabel && item.ipa === pronunciation.ipa)) continue
        items.push({ dialect: pronunciation.dialectLabel, ipa: pronunciation.ipa })
      }
      if (items.length) pronunciations.push({ pos: group.posLabel, items })
    }
  }
  return {
    lexicalKey: `lemma:${headword.toLowerCase()}`,
    headword,
    lexicalStrategy: 'dictionary',
    dictionaryVersion,
    pronunciations,
    candidates: buildSenseCandidates(entries),
    choices: [],
  }
}

function groupedHeadwords(entries) {
  const groups = new Map()
  for (const entry of entries || []) {
    const list = groups.get(entry.headword) || []
    list.push(entry)
    groups.set(entry.headword, list)
  }
  return [...groups.entries()].map(([headword, groupEntries]) => ({
    headword,
    entries: groupEntries,
    glosses: buildSenseCandidates(groupEntries).slice(0, 1).map((item) => item.gloss),
    pos: [...new Set(groupEntries.flatMap((entry) => entry.posGroups.map((group) => group.posLabel)))].join('/'),
  }))
}

function lexicalSnapshot(dictionary, surface) {
  if (!dictionary?.available) return surfaceSnapshot(surface, 'surface')
  const found = lookupSurface(dictionary.db, surface)
  const choices = groupedHeadwords(found.entries)
  const version = dictionary.meta?.schema_version || null
  if (choices.length === 1) return { ...snapshotFromEntries(choices[0].entries, version), choices }
  if (choices.length === 0) return surfaceSnapshot(surface, 'missing')
  return { ...surfaceSnapshot(surface, 'ambiguous'), dictionaryVersion: version, choices }
}

// Otter entry → notebook word (pronunciation in the v1 shape the page already renders).
// A spelling read in more than one way (record): the reading of the saved senses; pos carries its label when there are several.
function readingsOf(entry, senseIds, surfaces) {
  const readings = pronunciationsFor(entry, senseIds.filter(Boolean), surfaces.filter(Boolean))
  return readings.flatMap(({ ipa, label }) => {
    const items = [['英', ipa?.uk], ['美', ipa?.us]].flatMap(([dialect, text]) => text ? [{ dialect, ipa: text }] : [])
    return items.length ? [{ pos: readings.length > 1 ? label ?? '' : '', items }] : []
  })
}

function wordFromOtterEntry(entry, senseId = null, surface = null) {
  return {
    wordKey: entry.entryId,
    entryId: entry.entryId,
    kind: entry.kind === 'phrase' ? 'phrase' : 'word',
    headword: entry.headword,
    pronunciations: readingsOf(entry, [senseId], [surface]),
  }
}

function wordFromLexical(lexical) {
  return {
    wordKey: lexical.lexicalKey,
    entryId: null,
    kind: 'word',
    headword: lexical.headword,
    pronunciations: lexical.pronunciations || [],
  }
}

export function viewerFromContext(context) {
  const session = context?.session
  return { staff: session?.role === 'owner' && session?.accountKind === 'human' && !context?.agent, answers: false }
}

function encodeCursor(offset) {
  return Buffer.from(JSON.stringify({ o: offset })).toString('base64url')
}

function decodeCursor(cursor) {
  if (!cursor) return 0
  try {
    const value = JSON.parse(Buffer.from(String(cursor), 'base64url').toString('utf8')).o
    return Number.isInteger(value) && value >= 0 ? value : 0
  } catch {
    return 0
  }
}

// 列表、复习卡一次要很多个词条，只看释义和次数：用常驻内存的小卡，不逐个读词条文件（BUB-554）。
const cardOf = (otter, entryId) => (otter?.wordCardById ?? otter?.entryById)?.(entryId) ?? null

export function createVocabularyNotebookRuntime({
  rootDir,
  openUserDatabase,
  loadCanonicalConsumption,
  translate,
  pickSense,
  pickHeadword,
  lookupWord,
  loadPaper: loadPaperOverride,
  // BUB-554: (paperIds) => Promise; validates cold papers off the main thread before
  // the synchronous loadPaper below opens them. Optional; failures are ignored.
  preparePapers = null,
  getOtterIndex = () => null,
  getOtterDictionary = () => null,
  // BUB-646: saved words keep only paper and group ids; their names are made when shown.
  sourceNames = createSourceNames(),
  masteryReader = null,
  frequencyReader = null,
  // BUB-497: (paperIds) => Map paperId -> 'open' | 'closed' | 'gone' for the current reader, from the
  // publication rows only; null when no request reader is available.
  paperAccess = null,
  // BUB-512: merged dictionary entries (old entry/sense id → kept), from otter-data.
  redirects = entryRedirects(),
  env = process.env,
  fetchImpl = fetch,
} = {}) {
  const config = readPaperTranslationConfig(env)
  const dictionaryPath = env.QUESTION_BANK_PAPER_DICTIONARY_PATH
    || path.join(rootDir, 'data', 'paper-dictionary', 'eqb-dictionary.sqlite')
  let dictionary
  function lexicon() {
    if (!dictionary) dictionary = openPaperDictionary(dictionaryPath)
    return dictionary
  }
  // Health check S9: the sense picker is a model call too, so it obeys the same
  // translation switch and needs a configured monthly budget, like translate does.
  const senseModelAllowed = config.enabled && config.monthlyBudgetCny != null
  const generatedAdapter = pickSense ? null : createNotebookSenseAdapter({
    endpoint: config.endpoint,
    apiKey: senseModelAllowed ? config.apiKey : '',
    model: 'qwen-flash',
    fetchImpl,
  })
  const sensePicker = pickSense || generatedAdapter.pickSense
  const headPicker = pickHeadword || generatedAdapter?.pickHeadword
  const inflight = new Map()
  let shaped = false

  function writableStore() {
    const db = openUserDatabase({ readOnly: false })
    ensureVocabularyNotebookShape(db)
    shaped = true
    return { db, store: createVocabularyNotebookStore(db) }
  }
  function readableStore() {
    if (!shaped) {
      const opened = writableStore()
      opened.db.close()
    }
    const db = openUserDatabase({ readOnly: true })
    return { db, store: createVocabularyNotebookStore(db) }
  }
  // Read endpoints write re-alignment / upgrades back. A failed write-back (busy or read-only DB) must not
  // fail the read: the computed result is still served and the write is retried on the next read. Every
  // write-back is idempotent (same anchor, same word), so two concurrent reads doing it is harmless.
  function writeBack(label, action) {
    try {
      withStore(true, action)
      return true
    } catch (error) {
      console.warn(`[vocabulary-notebook] ${label} write-back skipped: ${error?.code ?? ''} ${error?.message ?? error}`)
      return false
    }
  }

  function withStore(write, action) {
    const { db, store } = write ? writableStore() : readableStore()
    try {
      return action(store, db)
    } finally {
      db.close()
    }
  }

  function loadPaper(paperId) {
    if (loadPaperOverride) return loadPaperOverride(paperId)
    const consumption = loadCanonicalConsumption({ paperId, consumerId: 'screen' })
    const source = buildSelectionSourceFromConsumption(consumption)
    return {
      source,
      publicationDigest: consumption.publicationDigest || null,
      versionName: consumption.versionName || consumption.publicationVersionName || null,
      groups: groupOrders(consumption),
    }
  }
  async function warmPapers(paperIds) {
    if (!preparePapers || loadPaperOverride) return
    const ids = [...new Set(paperIds.filter(paperId => typeof paperId === 'string' && paperId))]
    if (!ids.length) return
    try {
      await preparePapers(ids)
    } catch {
      // Preparing is only a head start: loadPaper validates as before.
    }
  }

  function tryLoadPaper(paperId) {
    try {
      return loadPaper(paperId)
    } catch {
      return null
    }
  }

  // ---- dictionary identity -------------------------------------------------------------------

  const otterIndex = () => {
    const index = getOtterIndex()
    return index && index.ready !== false && typeof index.listPaperBlocks === 'function' ? index : null
  }
  const unmovedSenses = new Set()
  const otterDictionary = () => {
    const otter = getOtterDictionary()
    return otter?.available ? otter : null
  }
  const indexCache = new Map()
  // The paper's blocks, and a block's rows once a place in it is asked for: never the whole paper's rows, which
  // hold the event loop 200–300 ms on the first read and time out the word lookup sent beside it (BUB-587).
  function indexedPaper(paperId, viewer) {
    const index = otterIndex()
    if (!index) return null
    const key = JSON.stringify([paperId, Boolean(viewer?.staff), index.generation ?? null])
    if (!indexCache.has(key)) {
      if (indexCache.size > 20) indexCache.clear()
      const as = { viewer: { staff: Boolean(viewer?.staff), answers: false } }
      let blocks = null
      try { blocks = index.listPaperBlocks(paperId, as) } catch { blocks = null }
      const read = new Map()
      const rowsOf = blockKey => {
        if (!read.has(blockKey)) {
          // A failed read is not kept: the next look at this block tries again.
          try { read.set(blockKey, index.listBlockOccurrences(paperId, blockKey, as) ?? []) } catch { return [] }
        }
        return read.get(blockKey)
      }
      indexCache.set(key, blocks && { blocks, rowsOf })
    }
    return indexCache.get(key)
  }

  // Index rows at an anchor: the block is matched by group + paragraph/question/option, as the index stores it.
  // surface: the selected word; a row of a possessive (author's) covers the noun only, so its end may be before the anchor's.
  // stream: the page stream the anchor sits on. A paragraph with blanks is written differently in the index, and one joined
  // from print lines is one block or several (indexText.mjs), so the anchor's page range is converted before looking for rows.
  // Sentence numbers are never compared: the index cuts sentences its own way.
  function indexRowsAt(paperId, anchor, viewer, surface = null, stream = null) {
    const paper = indexedPaper(paperId, viewer)
    if (!paper) return null
    const tail = surface === null ? 0 : nounPossessiveTail(surface)
    const blockAt = paragraphId => paper.blocks.find(item => item.groupId === anchor.groupId && (
      anchor.source === 'listening'
        ? item.blockKind === 'transcript' && item.paragraphId === anchor.segmentId && String(item.locator ?? '').endsWith(`:${anchor.sentenceId}`)
        : (anchor.blockKind === 'paragraph' && item.blockKind === 'paragraph' && item.paragraphId === paragraphId)
          || (anchor.blockKind === 'stem' && item.blockKind === 'stem' && item.questionId === anchor.questionId)
          || (anchor.blockKind === 'option' && item.blockKind === 'option' && item.questionId === anchor.questionId && item.optionLabel === anchor.optionLabel)
          || (anchor.blockKind === 'bank' && item.blockKind === 'bank' && item.optionLabel === anchor.optionLabel)))
    const rowsAt = (block, from, to) => paper.rowsOf(block.blockKey).filter(row => row.sentenceStart + row.start === from
      && (row.sentenceStart + row.end === to || row.sentenceStart + row.end === to - tail))
    const places = anchor.source !== 'listening' && stream ? pagePlaces(stream, anchor) : []
    for (const { piece, from, to } of places) {
      const block = blockAt(anchor.blockKind === 'paragraph' ? piece.id : anchor.paragraphId)
      const at = block && indexRangeOf(piece, block.text, from, to)
      if (at) return { block, rows: rowsAt(block, ...at) }
    }
    if (places.length) return { block: null, rows: [] }
    const block = blockAt(anchor.paragraphId)
    if (!block) return { block: null, rows: [] }
    const origin = blockSentences(block.text)[anchor.sentence - 1]?.sentenceStart
    return { block, rows: origin === undefined ? [] : rowsAt(block, origin + anchor.start, origin + anchor.end) }
  }

  // Decide the word of one occurrence: otter index row → git otter occurrence → otter form → old dictionary.
  async function resolveWord({ paperId, anchor, surface, sentenceText, stream, streamRange, entryIdHint, senseIdHint, viewer, refineHeadword = false }) {
    const otter = otterDictionary()
    const indexed = indexRowsAt(paperId, anchor, viewer, surface, stream)
    if (entryIdHint !== undefined && entryIdHint !== null) {
      const entry = typeof entryIdHint === 'string' ? otter?.entryById(entryIdHint) : null
      if (!entry) throw fail('NOTEBOOK_ENTRY_MISMATCH', '这个词条在词典里找不到', 400)
      // 被并的旧词条 id（BUB-512）按保留词条认。
      const entryId = entry.entryId
      if (indexed?.rows.length && !indexed.rows.some(row => row.entryId === entryId)) {
        throw fail('NOTEBOOK_ENTRY_MISMATCH', '这个词条和卷面上的词对不上', 409)
      }
      const row = indexed?.rows.find(item => item.entryId === entryId && !item.ambiguous)
      const senseId = typeof senseIdHint === 'string' && entry.senses.some(sense => sense.senseId === senseIdHint)
        ? senseIdHint : row?.senseId ?? null
      return { word: wordFromOtterEntry(entry, senseId, surface), senseId, senseSource: senseId ? (senseIdHint === senseId ? 'client' : row?.senseSource ?? 'index') : null }
    }
    if (anchor.parts?.length) throw fail('NOTEBOOK_NOT_A_WORD', '短语要带词条编号', 400)
    // 缩写（10 am、LED、U. S.）和词卡同一张表：这一处的出现行挂在别的词条上（be、lead）时不用（BUB-595 收尾）。
    const heard = anchor.source === 'listening' && !stream ? sentenceRange(sentenceText ?? '', anchor.start, anchor.end) : null
    const short = stream && streamRange ? abbreviationAt(stream.text, streamRange.start, streamRange.end)
      : heard ? abbreviationAt(sentenceText, heard.start, heard.end) : abbreviationOf(surface)
    const fromIndex = indexed?.rows.filter(row => !row.ambiguous && (!short || row.entryId === short.entryId)) ?? []
    if (otter && fromIndex.length === 1) {
      const entry = otter.entryById(fromIndex[0].entryId)
      if (entry) return { word: wordFromOtterEntry(entry, fromIndex[0].senseId, surface), senseId: fromIndex[0].senseId ?? null, senseSource: fromIndex[0].senseSource ?? null }
    }
    if (otter && short) {
      const entry = short.entryId ? otter.entryById(short.entryId) : null
      return entry ? { word: wordFromOtterEntry(entry, null, surface), senseId: null, senseSource: null }
        : { word: wordFromLexical(surfaceSnapshot(surface.replace(/['’]s$/u, ''), 'surface')), senseId: null, senseSource: null }
    }
    if (otter && stream && streamRange) {
      const match = otter.findOccurrence(paperId, stream, { start: streamRange.start, end: streamRange.end, surface })
      if (match?.entry) return { word: wordFromOtterEntry(match.entry, match.senseId, surface), senseId: match.senseId ?? null, senseSource: 'legacy' }
    }
    if (otter) {
      // 两个词条共用的词形（lives）按前后的词定，没有词条的词退到超纲词条（x:）：和词卡同一条（BUB-595）。
      const around = stream && streamRange ? neighbourWords(stream.text, streamRange.start, streamRange.end) : {}
      const id = otter.findId(surface) ?? otter.sharedForm?.(surface, around)?.entryId ?? otter.findFallbackId?.(surface)
      const entry = id ? otter.entryById(id) : null
      if (entry) return { word: wordFromOtterEntry(entry, null, surface), senseId: null, senseSource: null }
    }
    const lexical = refineHeadword ? await resolveLexical(surface, sentenceText) : lookupLexical(surface)
    return { word: wordFromLexical(lexical), senseId: null, senseSource: null, lexical }
  }

  function lookupLexical(surface) {
    // 旧词典不分大小写，LED 会查成 lead。
    if (plainSenses(surface)) return surfaceSnapshot(surface, 'surface')
    return lookupWord ? lookupWord(surface) : lexicalSnapshot(lexicon(), surface)
  }

  async function resolveLexical(surface, sentence, signal) {
    const looked = lookupLexical(surface)
    if (!looked.choices || looked.choices.length < 2) return looked
    if (!headPicker || !sentence) return looked
    try {
      const picked = await headPicker({
        word: surface,
        sentence,
        heads: looked.choices.map((choice) => ({
          headword: choice.headword,
          pos: choice.pos,
          gloss: choice.glosses.join('；'),
        })),
      }, signal)
      const chosen = looked.choices.find((choice) => choice.headword === picked?.headword)
      if (!chosen) return looked
      return snapshotFromEntries(chosen.entries, looked.dictionaryVersion)
    } catch {
      return looked
    }
  }

  // The sense now judged at a saved occurrence's place on the page ({ entry, sense } or null): what a saved sense
  // that was withdrawn without a target is read from.
  function senseAtPlace(row, viewer) {
    const otter = otterDictionary()
    const anchor = viewer ? storedAnchor(row) : null
    if (!anchor || !otter) return null
    const found = indexRowsAt(row.paper_id, anchor, viewer, row.surface)
    if (!found?.block || (row.block_hash && found.block.blockHash !== row.block_hash)) return null
    const judged = found.rows.filter(item => item.senseId && !item.ambiguous)
    if (judged.length !== 1) return null
    const { entry, sense } = otter.judgedSense(judged[0].entryId, judged[0].senseId, row.surface ?? null)
    return sense ? { entry, sense } : null
  }

  // gloss: this occurrence's judged sense; else the entry's first sense, pending; else the old model gloss.
  // One reader for the notebook, the review cards and what is printed from them: only ids are saved, so a gloss
  // changed in the dictionary reaches words already saved.
  // The saved sense id is never rewritten: a sense that moved (merged entry, or a homograph's sense that went back to
  // its base entry: found "找到" → find) is read where it is now, and the word stays the one the learner saved.
  function glossFor(word, row, viewer = null) {
    const otter = otterDictionary()
    const entry = word?.entry_id && otter ? cardOf(otter, word.entry_id) : null
    if (entry?.senses?.length) {
      const resolved = row?.sense_id ? redirects.sense(row.sense_id, row.surface) : null
      const senseId = resolved?.senseId ?? null
      if (resolved?.moved && !senseId) {
        if (!unmovedSenses.has(row.sense_id)) {
          unmovedSenses.add(row.sense_id)
          console.info(`[vocabulary-notebook] entry-redirect sense without target ${JSON.stringify({ senseId: row.sense_id })}`)
        }
        // Moved without a target: the entry's first sense would be a wrong gloss (found: 创立), so the sense judged at
        // this place since, or none yet.
        const placed = senseAtPlace(row, viewer)
        return placed ? { pos: placed.sense.pos || null, text: placed.sense.glossZh || null, senseId: placed.sense.senseId, pending: false }
          : { pos: null, text: null, senseId: null, pending: true, unread: !otterIndex() }
      }
      const home = resolved?.moved && resolved.entryId !== entry.entryId ? cardOf(otter, resolved.entryId) : entry
      const sense = senseId ? home?.senses.find(item => item.senseId === senseId) : null
      if (sense) return { pos: sense.pos || null, text: sense.glossZh || null, senseId: sense.senseId, pending: false }
      // 超纲词条没有判义：早先存过释义的词改挂到它以后，仍显示存的那条，不换成 ECDICT 的第一义。
      if (isExtraEntryId(entry.entryId) && !row?.sense_id && row?.gloss_zh) return { pos: null, text: row.gloss_zh, senseId: null, pending: false }
      return { pos: entry.senses[0].pos || null, text: entry.senses[0].glossZh || null, senseId: entry.senses[0].senseId, pending: true }
    }
    if (row?.gloss_zh) return { pos: null, text: row.gloss_zh, senseId: null, pending: false }
    const plain = plainSenses(row?.surface)
    if (plain) return { pos: plain[0].pos || null, text: plain.map(sense => sense.zh).join('；'), senseId: null, pending: false }
    // 獭獭没有词条的词：旧词典的第一义，等以后判准。
    const first = row?.surface ? lookupLexical(row.surface).candidates?.[0] : null
    if (first?.gloss) return { pos: first.pos || null, text: first.gloss, senseId: null, pending: true }
    // unread: the word has an entry but the dictionary is not loaded (yet), so an empty gloss says nothing about the word.
    return { pos: null, text: null, senseId: null, pending: true, unread: Boolean(word?.entry_id && !otter) }
  }

  // Read from the dictionary now, like the gloss: the pronunciation_json saved with the word is what it was that day,
  // and one word may be saved from places whose senses are read differently.
  function pronunciationsOf(word, rows) {
    const otter = otterDictionary()
    const entry = word?.entry_id && otter ? cardOf(otter, word.entry_id) : null
    const readings = entry ? readingsOf(entry, rows.map(row => row.sense_id ? redirects.sense(row.sense_id, row.surface).senseId : null), rows.map(row => row.surface)) : []
    return readings.length ? readings : JSON.parse(word?.pronunciation_json || '[]')
  }

  // ---- adding ----------------------------------------------------------------------------------

  function prepareV1(body) {
    if (!body || body.schemaVersion !== NOTEBOOK_ADD_SCHEMA) throw invalid()
    for (const key of Object.keys(body)) if (!V1_KEYS.has(key)) throw invalid()
    if (typeof body.clientMutationId !== 'string' || body.clientMutationId.length < 8 || body.clientMutationId.length > 80) throw invalid()
    if (!Array.isArray(body.segments) || body.segments.length !== 1) throw fail('NOTEBOOK_REQUEST_INVALID', '一次只能加入一个单词')
    const paper = loadPaper(body.paperId)
    if (paper.source.sourceRevision !== body.sourceRevision) throw fail('NOTEBOOK_SOURCE_MISMATCH', '卷子已经更新，请刷新后再加入', 409)
    const segment = body.segments[0]
    const slice = readSelection(paper.source, segment)
    const streamOrder = Math.max(0, paper.source.streams.findIndex((item) => item.streamId === segment.streamId))
    const occurrence = extractNotebookOccurrence(slice.stream, segment.start, segment.end)
    const located = anchorFromSelection(slice.stream, occurrence.wordStart, occurrence.wordEnd)
    if (located.sentenceText.length > NOTEBOOK_SENTENCE_LIMIT) throw fail('NOTEBOOK_SENTENCE_TOO_LONG', '这句话太长，不能加入生词本', 413)
    return {
      paper,
      paperId: body.paperId,
      stream: slice.stream,
      streamRange: { streamId: slice.stream.streamId, start: occurrence.wordStart, end: occurrence.wordEnd },
      streamOrder,
      role: occurrence.role,
      ...located,
      clientMutationId: body.clientMutationId,
      digest: digestOf({ paperId: body.paperId, sourceRevision: body.sourceRevision, streamId: segment.streamId,
        start: segment.start, end: segment.end, selectedText: segment.selectedText }),
    }
  }

  function readAnchorInput(anchor) {
    if (!anchor || typeof anchor !== 'object' || Array.isArray(anchor)) throw invalid()
    for (const key of Object.keys(anchor)) if (!ANCHOR_KEYS.has(key)) throw invalid()
    const source = anchor.source ?? 'paper'
    if (!['paper', 'listening'].includes(source)) throw invalid()
    if (typeof anchor.groupId !== 'string' || !anchor.groupId) throw invalid()
    if (!Number.isInteger(anchor.start) || !Number.isInteger(anchor.end) || anchor.start < 0 || anchor.end <= anchor.start) throw invalid()
    if (anchor.parts !== undefined && anchor.parts !== null && !Array.isArray(anchor.parts)) throw invalid()
    if (anchor.audio !== undefined && anchor.audio !== null) {
      const { startMs, endMs } = anchor.audio
      if (!Number.isInteger(startMs) || !Number.isInteger(endMs) || startMs < 0 || endMs < startMs) throw invalid()
    }
    return { ...anchor, source }
  }

  function blockIdFor(anchor) {
    if (typeof anchor.blockId === 'string' && anchor.blockId) return anchor.blockId
    if (anchor.blockKind === 'paragraph' || (!anchor.blockKind && anchor.paragraphId)) return anchor.paragraphId
    if (anchor.blockKind === 'stem') return anchor.questionId
    if (anchor.blockKind === 'option' && anchor.questionId && anchor.optionLabel) return `${anchor.questionId}:${anchor.optionLabel}`
    if (anchor.blockKind === 'bank') return anchor.optionLabel
    return null
  }

  // A v2 item: { paperId, sourceRevision?, anchor, entryId?, senseId? }.
  function prepareItem(item, viewer, papers = new Map()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw invalid()
    for (const key of Object.keys(item)) if (!ITEM_KEYS.has(key)) throw invalid()
    if (typeof item.paperId !== 'string' || !item.paperId) throw invalid()
    const anchor = readAnchorInput(item.anchor)
    if (!papers.has(item.paperId)) papers.set(item.paperId, loadPaper(item.paperId))
    const paper = papers.get(item.paperId)
    if (item.sourceRevision !== undefined && item.sourceRevision !== paper.source.sourceRevision) {
      throw fail('NOTEBOOK_SOURCE_MISMATCH', '卷子已经更新，请刷新后再加入', 409)
    }
    if (anchor.source === 'listening') return prepareListening(item, anchor, paper, viewer)
    const blockId = blockIdFor(anchor)
    if (!blockId) throw invalid()
    const blocks = indexSourceBlocks(paper.source)
    const block = blocks.get(blockKeyOf(anchor.groupId, blockId))
    if (!block) throw fail('NOTEBOOK_ANCHOR_INVALID', '这一处在卷面上找不到，请刷新后再加入', 409)
    if (!Number.isInteger(anchor.sentence) || anchor.sentence < 1) throw invalid()
    const located = verifyAnchor(block, { ...anchor, blockId })
    if (located.sentenceText.length > NOTEBOOK_SENTENCE_LIMIT) throw fail('NOTEBOOK_SENTENCE_TOO_LONG', '这句话太长，不能加入生词本', 413)
    if (!located.anchor.parts) {
      const word = classifyCompleteEnglishWord(block.stream.text, located.streamRange.start, located.streamRange.end)
      if (!word || word.start !== located.streamRange.start || word.end !== located.streamRange.end) {
        if (!item.entryId) throw fail('NOTEBOOK_NOT_A_WORD', '请选择一个完整的英文单词')
      }
    }
    return {
      paper,
      paperId: item.paperId,
      stream: block.stream,
      streamRange: located.anchor.parts ? null : located.streamRange,
      streamOrder: block.streamOrder,
      role: block.role || 'passage-body',
      ...located,
      entryIdHint: item.entryId,
      senseIdHint: item.senseId,
    }
  }

  // Listening transcript sentence: checked against the index's transcript block when the index is ready;
  // otherwise the client's sentence is kept as is (it only ever reaches this learner's own notebook).
  function prepareListening(item, anchor, paper, viewer) {
    if (typeof anchor.segmentId !== 'string' || !anchor.segmentId || anchor.sentenceId === undefined || anchor.sentenceId === null) throw invalid()
    if (typeof anchor.sentenceText !== 'string' || !anchor.sentenceText.trim()) throw invalid()
    const text = anchor.sentenceText.trim()
    if (text.length > NOTEBOOK_SENTENCE_LIMIT) throw fail('NOTEBOOK_SENTENCE_TOO_LONG', '这句话太长，不能加入生词本', 413)
    const sentenceId = String(anchor.sentenceId)
    const probe = { ...anchor, sentenceId, sentence: 1 }
    const indexed = indexRowsAt(item.paperId, probe, viewer)
    if (indexed?.block && indexed.block.text.trim() !== text) throw fail('NOTEBOOK_SOURCE_MISMATCH', '听力原文已经更新，请刷新后再加入', 409)
    const range = sentenceRange(text, anchor.start, anchor.end)
    if (!range) throw fail('NOTEBOOK_ANCHOR_INVALID', '这一处在原文里找不到', 400)
    const parts = Array.isArray(anchor.parts) && anchor.parts.length ? anchor.parts : null
    if (!parts) {
      const word = classifyCompleteEnglishWord(text, range.start, range.end)
      if (!word || word.start !== range.start || word.end !== range.end) {
        if (!item.entryId) throw fail('NOTEBOOK_NOT_A_WORD', '请选择一个完整的英文单词')
      }
    }
    const surface = parts
      ? parts.map(([s, e]) => { const r = sentenceRange(text, s, e); if (!r) throw invalid(); return text.slice(r.start, r.end) }).join(' ')
      : text.slice(range.start, range.end)
    const blockId = `listening:${anchor.segmentId}:${sentenceId}`
    return {
      paper,
      paperId: item.paperId,
      stream: null,
      streamRange: null,
      streamOrder: 0,
      role: 'listening-transcript',
      anchor: {
        source: 'listening',
        groupId: anchor.groupId,
        blockKind: 'transcript',
        blockId,
        segmentId: anchor.segmentId,
        sentenceId,
        sentence: 1,
        sentenceStart: 0,
        start: anchor.start,
        end: anchor.end,
        parts,
        blockHash: hashPhraseBlock(text),
        ...(anchor.audio ? { audio: { startMs: anchor.audio.startMs, endMs: anchor.audio.endMs } } : {}),
      },
      sentenceText: text,
      surface,
      entryIdHint: item.entryId,
      senseIdHint: item.senseId,
    }
  }

  async function save(userId, prepared, { viewer, clientMutationId, digest }) {
    const resolved = await resolveWord({
      paperId: prepared.paperId,
      anchor: prepared.anchor,
      surface: prepared.surface,
      sentenceText: prepared.sentenceText,
      stream: prepared.stream,
      streamRange: prepared.streamRange,
      entryIdHint: prepared.entryIdHint,
      senseIdHint: prepared.senseIdHint,
      viewer,
      refineHeadword: true,
    })
    return withStore(true, store => store.addOccurrence(userId, {
      clientMutationId,
      digest,
      paperId: prepared.paperId,
      versionName: prepared.paper.versionName ?? null,
      sourceRevision: prepared.paper.source.sourceRevision,
      publicationDigest: prepared.paper.publicationDigest,
      groupOrder: prepared.paper.groups.get(prepared.anchor.groupId)?.order ?? 0,
      anchor: prepared.anchor,
      sentenceText: prepared.sentenceText,
      sentenceDigest: sentenceDigest(prepared.sentenceText),
      surface: prepared.surface,
      role: prepared.role,
      streamOrder: prepared.streamOrder,
      word: resolved.word,
      senseId: resolved.senseId,
      senseSource: resolved.senseSource,
    }))
  }

  function readClientMutationId(value, max = 80) {
    if (typeof value !== 'string' || value.length < 8 || value.length > max) throw invalid()
    return value
  }

  // 小海湾的碰巧（BUB-574）：收词成功以后，这一篇写了什么、有哪些词。都用手上已经读好的卷子，要用时才算。
  function placeOf(prepared, viewer) {
    const groupId = prepared.anchor.groupId
    return {
      paperId: prepared.paperId,
      paperTitle: sourceNames.paperName(prepared.paperId),
      groupId,
      text: () => [...indexSourceBlocks(prepared.paper.source).values()].filter(block => block.groupId === groupId).map(block => block.text).join('\n'),
      entryIds() {
        const paper = indexedPaper(prepared.paperId, viewer)
        if (!paper) return new Set()
        // 只读这一篇的几段，不读整份卷（BUB-587）。
        return new Set(paper.blocks.filter(block => block.groupId === groupId)
          .flatMap(block => paper.rowsOf(block.blockKey)).filter(row => !row.ambiguous).map(row => row.entryId))
      },
      inSyllabus(entryId) {
        const entry = cardOf(otterDictionary(), entryId)
        return Boolean(entry && (entry.curriculumRoot || entry.lists?.length))
      },
    }
  }

  async function add(userId, body, { viewer, onSaved } = {}) {
    await warmPapers([body?.item?.paperId, body?.paperId])
    if (body?.schemaVersion === NOTEBOOK_ADD_V2_SCHEMA) {
      for (const key of Object.keys(body)) if (!V2_KEYS.has(key)) throw invalid()
      const clientMutationId = readClientMutationId(body.clientMutationId)
      const prepared = prepareItem(body.item, viewer)
      const saved = await save(userId, prepared, { viewer, clientMutationId, digest: digestOf(body.item) })
      onSaved?.(placeOf(prepared, viewer))
      return { schemaVersion: NOTEBOOK_SCHEMA, created: saved.created, contextId: saved.contextId, entryId: saved.entryId, occurrenceId: saved.contextId, wordId: saved.entryId, state: 'occurrence-exists' }
    }
    const prepared = prepareV1(body)
    const saved = await save(userId, prepared, { viewer, clientMutationId: prepared.clientMutationId, digest: prepared.digest })
    onSaved?.(placeOf(prepared, viewer))
    return { schemaVersion: NOTEBOOK_SCHEMA, created: saved.created, contextId: saved.contextId, entryId: saved.entryId, occurrenceId: saved.contextId, wordId: saved.entryId, state: 'occurrence-exists' }
  }

  async function addBatch(userId, body, { viewer, onSaved } = {}) {
    if (!body || body.schemaVersion !== NOTEBOOK_BATCH_SCHEMA) throw invalid()
    for (const key of Object.keys(body)) if (!BATCH_KEYS.has(key)) throw invalid()
    const clientMutationId = readClientMutationId(body.clientMutationId, 72)
    if (!Array.isArray(body.items) || body.items.length === 0) throw invalid()
    if (body.items.length > NOTEBOOK_BATCH_LIMIT) throw fail('NOTEBOOK_LIMIT', `一次最多加入 ${NOTEBOOK_BATCH_LIMIT} 个`, 413)
    await warmPapers(body.items.map(item => item?.paperId))
    const papers = new Map()
    const results = []
    let place = null
    for (const [index, item] of body.items.entries()) {
      try {
        const prepared = prepareItem(item, viewer, papers)
        const saved = await save(userId, prepared, { viewer, clientMutationId: `${clientMutationId}#${index}`, digest: digestOf(item) })
        place = placeOf(prepared, viewer)
        results.push({ index, created: saved.created, occurrenceId: saved.contextId, wordId: saved.entryId })
      } catch (error) {
        if (!error.status || error.status >= 500) throw error
        results.push({ index, error: { code: error.code || 'NOTEBOOK_REQUEST_INVALID', message: error.message } })
        if (error.code === 'NOTEBOOK_QUOTA') {
          for (let rest = index + 1; rest < body.items.length; rest += 1) results.push({ index: rest, error: { code: 'NOTEBOOK_QUOTA', message: error.message } })
          break
        }
      }
    }
    if (place) onSaved?.(place)
    return { schemaVersion: NOTEBOOK_SCHEMA, results }
  }

  async function selectionState(userId, body, { viewer } = {}) {
    await warmPapers([body?.paperId])
    const prepared = prepareV1(body)
    const key = {
      sourceKind: 'paper', paperId: prepared.paperId, blockId: prepared.anchor.blockId,
      sentenceDigest: sentenceDigest(prepared.sentenceText), start: prepared.anchor.start, end: prepared.anchor.end,
      surface: prepared.surface,
    }
    const found = withStore(false, store => store.findOccurrence(userId, key))
    if (found) return { schemaVersion: NOTEBOOK_SCHEMA, state: 'occurrence-exists', contextId: found.contextId, entryId: found.entryId }
    const resolved = await resolveWord({ ...prepared, viewer })
    const word = withStore(false, store => store.findWordByKey(userId, resolved.word.wordKey))
    return { schemaVersion: NOTEBOOK_SCHEMA, state: word ? 'entry-exists' : 'not-added', contextId: null, entryId: word?.id ?? null }
  }

  // ---- reading ---------------------------------------------------------------------------------

  // Bring one paper's occurrences in line with its current version: convert v1 rows, re-align, write moves
  // back, and give lemma:/surface: words their otter entry once the dictionary knows them.
  async function syncPaper(userId, paperId, viewer) {
    await warmPapers([paperId])
    const paper = tryLoadPaper(paperId)
    const rows = withStore(false, store => store.occurrencesOfPaper(userId, paperId))
    if (!paper) return { paper: null, items: rows.map(row => ({ row, alignment: row.source_kind === 'listening' ? 'stored' : 'missing', anchor: storedAnchor(row) })) }
    const blocks = indexSourceBlocks(paper.source)
    const items = []
    const writes = []
    for (const row of rows) {
      if (row.anchor_status === 'legacy') {
        const located = anchorFromLegacy(paper.source, row)
        if (!located) {
          items.push({ row, alignment: 'missing', anchor: null })
          continue
        }
        const block = blocks.get(blockKeyOf(located.anchor.groupId, located.anchor.blockId))
        writes.push({ row, located, streamOrder: block?.streamOrder, role: block?.role })
        const anchor = { ...located.anchor, paperId, sentenceText: located.sentenceText }
        const aligned = realign(blocks, anchor)
        items.push({ row, ...aligned, anchor: { ...aligned.anchor, sentenceText: located.sentenceText }, stream: block?.stream, legacyConverted: true })
        continue
      }
      const stored = storedAnchor(row)
      if (row.source_kind === 'listening') {
        items.push({ row, alignment: listeningAlignment(paperId, stored, row, viewer), anchor: stored })
        continue
      }
      const aligned = realign(blocks, stored)
      if (aligned.alignment === 'moved' || (aligned.alignment === 'exact' && aligned.anchor.sentenceStart !== stored.sentenceStart)) {
        writes.push({ row, located: { anchor: aligned.anchor, sentenceText: row.sentence_text, surface: row.surface } })
      }
      const block = stored.blockId ? blocks.get(blockKeyOf(stored.groupId, stored.blockId)) : null
      items.push({ row, ...aligned, stream: block?.stream })
    }
    const wrote = writes.length ? writeBack('realign', store => {
        for (const { row, located, streamOrder, role } of writes) {
          store.updateAnchor(userId, row.id, {
            anchor: located.anchor,
            sentenceText: located.sentenceText,
            sentenceDigest: sentenceDigest(located.sentenceText),
            surface: located.surface ?? row.surface,
            streamOrder,
            role,
            versionName: paper.versionName,
            sourceRevision: paper.source.sourceRevision,
            publicationDigest: paper.publicationDigest,
          })
        }
      }) : false
    await upgradeWords(userId, paperId, items, viewer)
    const fresh = wrote ? withStore(false, store => store.occurrencesOfPaper(userId, paperId)) : rows
    const byId = new Map(fresh.map(row => [row.id, row]))
    return { paper, blocks, items: items.filter(item => byId.has(item.row.id)).map(item => ({ ...item, row: byId.get(item.row.id) })) }
  }

  // A listening sentence saved before the index was ready (or since edited) is re-checked against the
  // index's transcript block on read: same hash → exact, different → paragraph (segment-level jump),
  // index not ready or no such block → stored (kept as the learner saved it).
  function listeningAlignment(paperId, stored, row, viewer) {
    const indexed = indexRowsAt(paperId, { ...stored, source: 'listening' }, viewer)
    if (!indexed?.block) return 'stored'
    return hashPhraseBlock(indexed.block.text.trim()) === row.block_hash ? 'exact' : 'paragraph'
  }

  // lemma:/surface: words: re-check them against the otter dictionary at their current anchor (or by form).
  async function upgradeWords(userId, paperId, items, viewer) {
    if (!otterDictionary()) return
    const words = withStore(false, store => store.wordsByIds(userId, items.map(item => item.row.word_id)))
    const moves = []
    for (const item of items) {
      const word = words.get(item.row.word_id)
      if (!word || isEntryKey(word.word_key)) continue
      if (!item.anchor || !['exact', 'moved'].includes(item.alignment)) continue
      const resolved = await resolveWord({
        paperId, anchor: item.anchor, surface: item.row.surface, sentenceText: item.row.sentence_text,
        stream: item.stream, streamRange: item.streamRange, viewer,
      })
      if (resolved.word.entryId) moves.push({ item, resolved })
    }
    if (!moves.length) return
    writeBack('word-upgrade', store => {
      for (const { item, resolved } of moves) {
        store.moveOccurrence(userId, item.row.id, resolved.word)
        // Only the sense columns: item.row can be the pre-conversion v1 row, whose sentence fields are stale.
        if (resolved.senseId) store.updateSense(userId, item.row.id, resolved.senseId, resolved.senseSource)
      }
    })
  }

  // Words list fallback upgrade: a lemma:/surface: word whose form the otter dictionary now knows; and a word
  // keyed by an entry that was merged into another (otter-data/entry-redirects.json, BUB-512) moves to the kept
  // entry, joining the learner's word of that entry if there is one. Occurrences, their review cards and
  // schedules stay; running it again finds nothing to do.
  function upgradeByForm(userId, rows) {
    const otter = otterDictionary()
    if (!otter) return false
    const targets = []
    for (const row of rows) {
      if (isEntryKey(row.word_key)) {
        // 超纲词条升成了正式词条（x:foo → w:foo）和被并的词条一样，改挂到现在的词条。
        const entry = row.entry_id && (redirects.isRedirected(row.entry_id) || isExtraEntryId(row.entry_id)) ? otter.entryById(row.entry_id) : null
        if (entry?.redirectedFrom) targets.push({ row, word: wordFromOtterEntry(entry), redirect: true })
        continue
      }
      // 存着的 LED 是缩写，不改挂到 lead。
      const short = abbreviationOf(row.headword)
      if (short && !short.entryId) continue
      const id = short?.entryId ?? otter.findId(row.headword) ?? otter.findId(row.word_key.replace(/^(?:lemma|surface):/u, ''))
        ?? otter.findFallbackId?.(row.headword)
      const entry = id ? otter.entryById(id) : null
      if (entry) targets.push({ row, word: wordFromOtterEntry(entry) })
    }
    if (!targets.length) return false
    return writeBack('word-relink', store => {
      for (const { row, word, redirect } of targets) {
        const occurrences = redirect ? store.occurrencesOfWord(userId, row.id).length : 0
        const merged = redirect && Boolean(store.findWordByKey(userId, word.wordKey))
        store.relinkWord(userId, row.id, word)
        if (redirect) {
          console.info(`[vocabulary-notebook] entry-redirect relink ${JSON.stringify({ user: userTag(userId),
            from: row.word_key, to: word.wordKey, occurrences, merged })}`)
        }
      }
    })
  }

  // A sense that left the base word for the entry of its own form (paint 画作 → painting, BUB-596): the saved places of
  // that sense move to the word of that form, their review cards and schedules follow. found 找到 → find stays found:
  // the learner saved that form, and find is not a form of it.
  // A place that writes the base form itself (lead role, once judged 主要的) stays too: redirects.sense looks at the surface.
  function followMovedSenses(userId, words, occurrences) {
    const otter = otterDictionary()
    if (!otter) return false
    const byId = new Map(words.map(word => [word.id, word]))
    const moves = []
    for (const row of occurrences) {
      const { senseId, entryId, moved } = redirects.sense(row.sense_id, row.surface)
      const word = byId.get(row.word_id)
      if (!moved || !senseId || !word?.entry_id || word.entry_id === entryId) continue
      const own = otter.entryById(entryId)
      if (own && otter.entryById(word.entry_id)?.forms?.some(({ form }) => form === own.headword)) moves.push({ row, word: wordFromOtterEntry(own) })
    }
    if (!moves.length) return false
    return writeBack('sense-follow', store => {
      for (const { row, word } of moves) store.moveOccurrence(userId, row.id, word)
    })
  }

  function focusFor(row, anchor, alignment) {
    if (!anchor || alignment === 'missing') return null
    if (anchor.source === 'listening') {
      return { kind: 'listening', paperId: row.paper_id, groupId: anchor.groupId, segmentId: anchor.segmentId,
        sentenceId: anchor.sentenceId, start: anchor.start, end: anchor.end, word: row.surface, audio: anchor.audio ?? null }
    }
    return {
      kind: 'paper',
      paperId: row.paper_id,
      groupId: anchor.groupId,
      ...(anchor.paragraphId ? { paragraphId: anchor.paragraphId } : {}),
      ...(anchor.questionId ? { questionId: anchor.questionId } : {}),
      ...(anchor.optionLabel ? { optionLabel: anchor.optionLabel } : {}),
      ...(alignment === 'paragraph' ? {} : { sentence: anchor.sentence, start: anchor.start, end: anchor.end }),
      word: row.surface,
    }
  }

  function publicAnchor(anchor) {
    if (!anchor) return null
    const { sentenceText, ...rest } = anchor
    return rest
  }

  function selectionInSentence(row) {
    if (row.anchor_status !== 'legacy' && row.start_cp != null) {
      const range = sentenceRange(row.sentence_text, row.start_cp, row.end_cp)
      if (range) return range
    }
    const at = Number(row.legacy_selection_start)
    return Number.isInteger(at) && at >= 0 ? { start: at, end: at + row.surface.length } : { start: 0, end: 0 }
  }

  function contextDto(row, word, aligned = {}, viewer = null) {
    const gloss = glossFor(word, row, viewer)
    const translation = row.translation_zh
    const targetRanges = translation && gloss.text
      ? (row.gloss_zh === gloss.text ? parseRanges(row) : alignGloss(translation, gloss.text).ranges)
      : []
    const anchor = aligned.anchor ?? storedAnchor(row)
    const alignment = aligned.alignment ?? (row.source_kind === 'listening' ? 'stored' : row.anchor_status === 'legacy' ? 'missing' : 'stored')
    return {
      id: row.id,
      occurrenceId: row.id,
      entryId: row.word_id,
      wordId: row.word_id,
      source: {
        kind: row.source_kind,
        paperId: row.paper_id,
        sourceRevision: row.source_revision,
        versionName: row.version_name,
        groupId: row.group_id,
        selectedText: row.surface,
        sentenceText: row.sentence_text,
        // UTF-16 offsets in sentenceText (String.slice); the same span in code points is anchor.start/end and spanCodePoints.
        selectionInSentence: selectionInSentence(row),
        spanCodePoints: anchor?.start != null ? { start: anchor.start, end: anchor.end } : null,
        groupTitle: sourceNames.groupName(row.group_id),
        sourceKind: FRAGMENT_ROLES.has(row.role) ? 'fragment' : 'sentence',
        role: row.role,
        groupOrder: row.group_order,
        streamOrder: row.stream_order,
      },
      anchor: publicAnchor(anchor),
      parts: parseParts(row),
      alignment,
      focus: focusFor(row, anchor, alignment),
      sense: { senseId: (row.sense_id ? redirects.sense(row.sense_id, row.surface).senseId : null) ?? gloss.senseId, pending: gloss.pending, source: row.sense_source },
      glossZh: gloss.text,
      translationZh: translation,
      targetRanges,
      enrichment: {
        glossStatus: gloss.text ? 'ready' : row.gloss_status,
        translationStatus: row.translation_status,
        alignmentStatus: row.alignment_status,
        alignmentMethod: row.alignment_method,
        policyVersion: row.policy_version,
        errorCode: row.error_code,
        retryable: Boolean(row.retryable),
      },
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      recordVersion: row.record_version,
    }
  }

  // { gaokao, mock, papers, realPapers, byYear, years, source }. papers/realPapers ("n/37 卷真题", the FrequencyBadge
  // figures) only come from frequencyReader (the word-frequency module); the index and the dictionary give counts only.
  function frequencyOf(entryIds, viewer) {
    const result = new Map()
    const ids = entryIds.filter(Boolean)
    if (!ids.length) return result
    if (frequencyReader) {
      try {
        const read = frequencyReader(ids, { viewer: { staff: Boolean(viewer?.staff), answers: false } })
        for (const id of ids) {
          const value = read?.get ? read.get(id) : read?.[id]
          if (value) result.set(id, { gaokao: value.gaokao ?? 0, mock: value.mock ?? 0, papers: value.papers ?? null,
            realPapers: value.realPapers ?? null, byYear: value.byYear ?? null, years: value.years ?? null, source: 'frequency' })
        }
        if (result.size) return result
      } catch { /* fall back below */ }
    }
    const index = otterIndex()
    if (index && typeof index.entryStats === 'function') {
      try {
        const stats = index.entryStats(ids, { viewer: { staff: Boolean(viewer?.staff), answers: false } }) || {}
        for (const id of ids) if (stats[id]) result.set(id, { gaokao: stats[id].gaokao ?? 0, mock: stats[id].mock ?? 0, papers: null,
          realPapers: null, byYear: stats[id].byYear ?? null, years: null, source: 'index' })
        return result
      } catch { /* fall back to the dictionary counts */ }
    }
    const otter = otterDictionary()
    for (const id of ids) {
      const entry = cardOf(otter, id)
      if (entry?.counts) result.set(id, { gaokao: entry.counts.gaokao ?? 0, mock: entry.counts.mock ?? 0, papers: null,
        realPapers: null, byYear: null, years: null, source: 'dictionary' })
    }
    return result
  }

  function masteryOf(userId, entryIds) {
    if (!masteryReader) return null
    try {
      return masteryReader(userId, entryIds.filter(Boolean)) || null
    } catch {
      return null
    }
  }

  // Review cards match an otter entryId or, for words outside the dictionary, the lemma:/surface: key.
  const masteryKey = word => word.entry_id ?? word.word_key
  const masteryValue = (mastery, entryId) => entryId && mastery ? mastery.get?.(entryId) ?? mastery[entryId] ?? null : null

  function readWordsQuery(query = {}) {
    const q = typeof query.q === 'string' ? query.q.trim().toLowerCase().slice(0, 80) : ''
    const sort = SORTS.has(query.sort) ? query.sort : 'recent'
    const paperId = typeof query.paperId === 'string' && query.paperId ? query.paperId : null
    const groupType = GROUP_TYPES.has(query.groupType) ? query.groupType : null
    const mastery = ['new', 'learning', 'known', 'none'].includes(query.mastery) ? query.mastery : null
    const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || NOTEBOOK_PAGE_SIZE))
    return { q, sort, paperId, groupType, mastery, limit, offset: decodeCursor(query.cursor) }
  }

  function listWords(userId, query = {}, { viewer } = {}) {
    const options = readWordsQuery(query)
    let words = withStore(false, store => store.listWords(userId))
    if (upgradeByForm(userId, words)) words = withStore(false, store => store.listWords(userId))
    let occurrences = withStore(false, store => store.occurrencesOfUser(userId))
    if (followMovedSenses(userId, words, occurrences)) {
      words = withStore(false, store => store.listWords(userId))
      occurrences = withStore(false, store => store.occurrencesOfUser(userId))
    }
    const byWord = new Map()
    for (const row of occurrences) {
      if (!byWord.has(row.word_id)) byWord.set(row.word_id, [])
      byWord.get(row.word_id).push(row)
    }
    const frequency = frequencyOf(words.map(word => word.entry_id), viewer)
    const mastery = masteryOf(userId, words.map(masteryKey))
    let items = words.map(word => {
      const rows = byWord.get(word.id) ?? []
      const latest = rows[0]
      const gloss = glossFor(word, latest, viewer)
      return { word, rows, latest, gloss, frequency: word.entry_id ? frequency.get(word.entry_id) ?? null : null,
        mastery: masteryValue(mastery, masteryKey(word)) }
    })
    if (options.q) {
      items = items.filter(item => item.word.headword.toLowerCase().includes(options.q)
        || item.rows.some(row => row.surface.toLowerCase().includes(options.q))
        || (item.gloss.text ?? '').toLowerCase().includes(options.q))
    }
    if (options.paperId) items = items.filter(item => item.rows.some(row => row.paper_id === options.paperId))
    if (options.groupType) items = items.filter(item => item.rows.some(row => groupTypeOf(row.group_id) === options.groupType))
    if (options.mastery && mastery) items = items.filter(item => (item.mastery ?? 'none') === options.mastery)
    const byHeadword = (a, b) => a.word.headword.localeCompare(b.word.headword, 'en', { sensitivity: 'base' }) || a.word.id.localeCompare(b.word.id)
    if (options.sort === 'alpha') items.sort(byHeadword)
    else if (options.sort === 'frequency') {
      items.sort((a, b) => (b.frequency?.gaokao ?? -1) - (a.frequency?.gaokao ?? -1)
        || (b.frequency?.mock ?? -1) - (a.frequency?.mock ?? -1) || byHeadword(a, b))
    } else {
      items.sort((a, b) => String(b.word.last_added_at).localeCompare(String(a.word.last_added_at)) || a.word.id.localeCompare(b.word.id))
    }
    const total = items.length
    const page = items.slice(options.offset, options.offset + options.limit)
    return {
      schemaVersion: NOTEBOOK_SCHEMA,
      total,
      nextCursor: options.offset + options.limit < total ? encodeCursor(options.offset + options.limit) : null,
      masteryAvailable: Boolean(masteryReader),
      items: page.map(({ word, rows, latest, gloss, frequency: freq, mastery: state }) => ({
        wordId: word.id,
        wordKey: word.word_key,
        entryId: word.entry_id,
        kind: word.kind,
        headword: word.headword,
        pronunciations: pronunciationsOf(word, rows),
        gloss,
        occurrenceCount: rows.length,
        paperCount: new Set(rows.map(row => row.paper_id)).size,
        lastAddedAt: word.last_added_at,
        latest: latest ? {
          occurrenceId: latest.id,
          paperId: latest.paper_id,
          paperTitle: sourceNames.paperName(latest.paper_id),
          groupLabel: sourceNames.groupName(latest.group_id),
          sentenceText: latest.sentence_text,
          highlight: selectionInSentence(latest),
          focus: focusFor(latest, storedAnchor(latest), storedAnchor(latest) ? 'stored' : 'missing'),
        } : null,
        frequency: freq,
        mastery: state,
      })),
    }
  }

  async function getWordDetail(userId, wordId, { viewer } = {}) {
    let word = withStore(false, store => store.getWord(userId, wordId))
    if (!word) throw fail('NOTEBOOK_NOT_FOUND', '没有找到这个单词', 404)
    const paperIds = [...new Set(withStore(false, store => store.occurrencesOfWord(userId, wordId)).map(row => row.paper_id))]
    const papers = []
    for (const paperId of paperIds) {
      const synced = await syncPaper(userId, paperId, viewer)
      papers.push({ paperId, synced })
    }
    word = withStore(false, store => store.getWord(userId, wordId))
    if (!word) throw fail('NOTEBOOK_NOT_FOUND', '没有找到这个单词', 404)
    const frequency = word.entry_id ? frequencyOf([word.entry_id], viewer).get(word.entry_id) ?? null : null
    const groups = papers.map(({ paperId, synced }) => {
      const own = synced.items.filter(item => item.row.word_id === word.id)
      return {
        paperId,
        paperTitle: sourceNames.paperName(paperId),
        available: Boolean(synced.paper),
        contexts: own.map(item => contextDto(item.row, word, item, viewer)),
      }
    }).filter(group => group.contexts.length)
    return {
      schemaVersion: NOTEBOOK_SCHEMA,
      word: {
        wordId: word.id, wordKey: word.word_key, entryId: word.entry_id, kind: word.kind, headword: word.headword,
        pronunciations: pronunciationsOf(word, papers.flatMap(({ synced }) => synced.items.filter(item => item.row.word_id === word.id).map(item => item.row))), frequency, lastAddedAt: word.last_added_at,
      },
      papers: groups,
    }
  }

  // The list needs a name and whether the reader can open each paper. Loading every paper's Screen
  // consumption for that read and validated all of their publication files on the main thread, cold after
  // each deploy (1.0–1.6 s, 26 MB on prod for one list). With paperAccess it reads publication rows only:
  // the name comes from the occurrence index (BUB-646); a paper whose files are damaged still lists as
  // open and reports the error when it is opened.
  function listPapers(userId) {
    const rows = withStore(false, store => store.listPapers(userId))
    const access = paperAccess?.(rows.map(row => row.paperId)) ?? null
    return {
      schemaVersion: NOTEBOOK_SCHEMA,
      papers: rows.map(row => {
        const paper = access ? null : tryLoadPaper(row.paperId)
        return {
          paperId: row.paperId,
          paperTitle: sourceNames.paperName(row.paperId),
          available: access ? access.get(row.paperId) === 'open' : Boolean(paper),
          entryCount: row.entryCount,
          occurrenceCount: row.occurrenceCount,
          lastAddedAt: row.lastAddedAt,
        }
      }),
    }
  }

  // Per-paper view, v1 response shape (one current revision bucket) plus anchor/alignment/focus per context.
  async function listPaper(userId, paperId, { viewer } = {}) {
    const synced = await syncPaper(userId, paperId, viewer)
    const words = withStore(false, store => store.wordsByIds(userId, synced.items.map(item => item.row.word_id)))
    const groups = new Map()
    for (const item of synced.items) {
      if (item.row.source_kind !== 'paper' && item.row.source_kind !== 'listening') continue
      const word = words.get(item.row.word_id)
      if (!word) continue
      const meta = synced.paper?.groups.get(item.row.group_id)
      if (!groups.has(item.row.group_id)) {
        groups.set(item.row.group_id, {
          groupId: item.row.group_id,
          groupLabel: sourceNames.groupName(item.row.group_id),
          groupOrder: meta?.order ?? item.row.group_order,
          entries: new Map(),
        })
      }
      const group = groups.get(item.row.group_id)
      if (!group.entries.has(word.id)) {
        group.entries.set(word.id, {
          id: word.id,
          wordId: word.id,
          paperId,
          sourceRevision: synced.paper?.source.sourceRevision ?? item.row.source_revision,
          groupId: group.groupId,
          groupLabel: group.groupLabel,
          groupOrder: group.groupOrder,
          lexicalKey: word.word_key,
          entryKey: word.entry_id,
          headword: word.headword,
          kind: word.kind,
          lexicalStrategy: word.entry_id ? 'otter' : word.word_key.startsWith('lemma:') ? 'dictionary' : 'surface',
          pronunciations: pronunciationsOf(word, synced.items.filter(other => other.row.word_id === word.id).map(other => other.row)),
          meanings: [],
          contexts: [],
        })
      }
      const entry = group.entries.get(word.id)
      const context = contextDto(item.row, word, item, viewer)
      entry.contexts.push(context)
      if (context.glossZh && !entry.meanings.includes(context.glossZh)) entry.meanings.push(context.glossZh)
    }
    const ordered = [...groups.values()].sort((a, b) => a.groupOrder - b.groupOrder)
      .map(group => ({ ...group, entries: [...group.entries.values()] }))
    const entryCount = ordered.reduce((sum, group) => sum + group.entries.length, 0)
    // A paper this reader cannot open and saved nothing from: its name is not told.
    const paperTitle = synced.paper || synced.items.length ? sourceNames.paperName(paperId) : '试卷'
    return {
      schemaVersion: NOTEBOOK_SCHEMA,
      paperId,
      paperTitle,
      available: Boolean(synced.paper),
      entryCount,
      revisions: entryCount ? [{
        sourceRevision: synced.paper?.source.sourceRevision ?? null,
        paperTitle,
        entryCount,
        groups: ordered,
      }] : [],
    }
  }

  async function marks(userId, paperId, { viewer } = {}) {
    await warmPapers([paperId])
    const paper = loadPaper(paperId)
    const synced = await syncPaper(userId, paperId, viewer)
    const words = withStore(false, store => store.wordsByIds(userId, synced.items.map(item => item.row.word_id)))
    const paint = []
    const paragraphLevel = []
    const mastery = masteryOf(userId, [...words.values()].map(masteryKey))
    const groupTitles = {}
    for (const item of synced.items) {
      if (item.row.source_kind !== 'paper') continue
      const word = words.get(item.row.word_id)
      if (!word || !item.anchor) continue
      const groupTitle = sourceNames.groupName(item.row.group_id)
      groupTitles[item.row.group_id] = groupTitle
      const gloss = glossFor(word, item.row, viewer)
      const mark = {
        occurrenceId: item.row.id,
        wordId: word.id,
        entryId: word.entry_id,
        senseId: item.row.sense_id ? redirects.sense(item.row.sense_id, item.row.surface).senseId : null,
        headword: word.headword,
        surface: item.row.surface,
        gloss: { text: gloss.text, senseId: gloss.senseId, pending: gloss.pending },
        groupId: item.row.group_id,
        groupTitle,
        mastery: masteryValue(mastery, masteryKey(word)),
        anchor: publicAnchor(item.anchor),
        alignment: item.alignment,
        ...(item.streamRange ? { streamRange: item.streamRange } : {}),
      }
      if (item.alignment === 'exact' || item.alignment === 'moved') paint.push(mark)
      else if (item.alignment === 'paragraph') paragraphLevel.push(mark)
    }
    return {
      schemaVersion: NOTEBOOK_SCHEMA,
      paperId,
      sourceRevision: paper.source.sourceRevision,
      wordCount: new Set([...paint, ...paragraphLevel].map(mark => mark.wordId)).size,
      masteryAvailable: Boolean(masteryReader),
      groups: groupTitles,
      marks: paint,
      paragraphMarks: paragraphLevel,
    }
  }

  // ---- enrichment (sentence translation keeps the existing switch) ---------------------------

  async function enrich(userId, contextId, { context, signal, requestId }) {
    const key = `${userId}:${contextId}`
    const current = inflight.get(key)
    if (current) return current
    const job = enrichOnce(userId, contextId, { context, signal, requestId }).finally(() => inflight.delete(key))
    inflight.set(key, job)
    return job
  }

  async function enrichOnce(userId, contextId, { context: requestContext, signal, requestId }) {
    const row = withStore(true, store => store.getOccurrence(userId, contextId))
    if (!row) throw fail('NOTEBOOK_NOT_FOUND', '没有找到这条生词', 404)
    const word = withStore(false, store => store.getWord(userId, row.word_id))
    withStore(true, store => store.updateEnrichment(userId, contextId, row.record_version, {
      glossZh: row.gloss_zh,
      translationZh: row.translation_zh,
      targetRanges: parseRanges(row),
      glossStatus: row.gloss_zh ? 'ready' : 'processing',
      translationStatus: row.translation_zh ? 'ready' : 'processing',
      alignmentStatus: row.alignment_status,
      alignmentMethod: row.alignment_method,
      errorCode: null,
      retryable: false,
    }))
    let gloss = row.gloss_zh
    let storedGloss
    let glossStatus = gloss ? 'ready' : 'empty'
    let translation = row.translation_zh
    let translationStatus = translation ? 'ready' : 'empty'
    let errorCode = null
    let retryable = false
    const dictionaryGloss = glossFor(word, row, viewerFromContext(requestContext))
    if (word?.entry_id || plainSenses(row.surface)) {
      // The otter dictionary gives the gloss when it is shown (glossFor), so it is not stored; no model call for the sense.
      gloss = dictionaryGloss.text
      storedGloss = row.gloss_zh
      glossStatus = gloss ? 'ready' : 'unavailable'
    } else if (!gloss) {
      const lexical = await resolveLexical(row.surface, row.sentence_text, signal)
      if (lexical.lexicalStrategy === 'dictionary' && word && lexical.lexicalKey !== word.word_key) {
        withStore(true, store => store.moveOccurrence(userId, contextId, wordFromLexical(lexical)))
      }
      try {
        if (!lexical.candidates?.length) {
          glossStatus = 'unavailable'
        } else {
          const picked = await sensePicker({ word: row.surface, sentence: row.sentence_text, candidates: lexical.candidates }, signal)
          gloss = picked?.gloss || null
          glossStatus = gloss ? 'ready' : 'unavailable'
        }
      } catch (error) {
        glossStatus = 'failed'
        errorCode = error.code || 'NOTEBOOK_SENSE_FAILED'
        retryable = true
      }
    }
    if (!translation && translate && row.source_kind === 'paper') {
      const synced = await syncPaper(userId, row.paper_id, viewerFromContext(requestContext))
      const item = synced.items.find(entry => entry.row.id === contextId)
      const range = item?.sentenceRange
      if (!range || !synced.paper) {
        translationStatus = 'unavailable'
      } else {
        try {
          const result = await translate({
            body: {
              schemaVersion: REQUEST_SCHEMA,
              paperId: row.paper_id,
              sourceRevision: synced.paper.source.sourceRevision,
              segments: [{ streamId: range.streamId, start: range.start, end: range.end, selectedText: item.row.sentence_text }],
            },
            context: requestContext,
            signal,
            requestId,
            userId,
          })
          translation = result?.results?.[0]?.translation || null
          translationStatus = translation ? 'ready' : 'failed'
          if (!translation) {
            errorCode = errorCode || 'NOTEBOOK_TRANSLATION_FAILED'
            retryable = true
          }
        } catch (error) {
          translationStatus = 'failed'
          errorCode = error.code || 'NOTEBOOK_TRANSLATION_FAILED'
          retryable = error.retryable !== false
        }
      }
    } else if (!translation) {
      translationStatus = 'unavailable'
    }
    const aligned = gloss && translation ? alignGloss(translation, gloss) : { status: 'unavailable', ranges: [] }
    return withStore(true, store => {
      const latest = store.getOccurrence(userId, contextId)
      if (!latest) return { schemaVersion: NOTEBOOK_SCHEMA, discarded: true }
      store.updateEnrichment(userId, contextId, latest.record_version, {
        glossZh: storedGloss === undefined ? gloss : storedGloss,
        translationZh: translation,
        targetRanges: aligned.ranges,
        glossStatus,
        translationStatus,
        alignmentStatus: aligned.status,
        alignmentMethod: aligned.status === 'ready' ? 'unique-boundary-v1' : null,
        errorCode,
        retryable,
      })
      return { schemaVersion: NOTEBOOK_SCHEMA, saved: true }
    })
  }

  return {
    capability() {
      return {
        schemaVersion: NOTEBOOK_SCHEMA,
        enabled: true,
        storage: 'notebook-v2',
        enrichEnabled: Boolean(config.enabled && config.keyAvailable),
        contextQuota: NOTEBOOK_CONTEXT_QUOTA,
        batchLimit: NOTEBOOK_BATCH_LIMIT,
        otterIndexReady: Boolean(otterIndex()),
        masteryAvailable: Boolean(masteryReader),
      }
    },
    selectionState,
    add,
    addBatch,
    enrich,
    listWords,
    getWordDetail,
    glossFor,
    pronunciationsOf,
    // Nothing glossFor returns is unread once both are loaded.
    glossesReady: () => Boolean(otterDictionary() && otterIndex()),
    listPapers,
    listPaper,
    marks,
    deleteContext(userId, contextId) {
      const result = withStore(true, store => store.deleteOccurrence(userId, contextId))
      if (!result.deleted) throw fail('NOTEBOOK_NOT_FOUND', '没有找到这条生词', 404)
      return { schemaVersion: NOTEBOOK_SCHEMA, ...result }
    },
    deleteEntry(userId, wordId, { paperId = null } = {}) {
      const result = withStore(true, store => store.deleteWord(userId, wordId, { paperId }))
      if (!result.deleted) throw fail('NOTEBOOK_NOT_FOUND', '没有找到这个单词', 404)
      return { schemaVersion: NOTEBOOK_SCHEMA, ...result }
    },
  }
}
