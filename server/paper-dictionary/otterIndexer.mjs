import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { INDEX_SENTENCE_RULE } from '../../shared/paper-selection/indexSentences.mjs'
import { OCCURRENCE_ABBREVIATIONS } from '../../shared/paper-dictionary/abbreviations.mjs'
import { LINE_WRAP_RULE_VERSION } from '../../shared/listening-sentences/lineWraps.mjs'
import { hashPhraseBlock } from '../../shared/paper-dictionary/phraseOccurrence.mjs'
import { spelledForms } from '../../shared/paper-dictionary/spelledForms.mjs'
import { isPartsOnlyForm, isStandardSearchForm } from './store.mjs'
import { INDEX_TIERS, blocksOf, fold, indexedWordEntry, matcherSteps, nounPluralsOf, phrasePatternsOf, phraseWinners, verbFormsOf } from './otterMatch.mjs'
import { endsInParticle, hasMiddleSlot, hasPlural, isMoveVerb, isVerbEntry, pluralFormsOf, phraseSlotForms } from './phraseSlots.mjs'
import { shortPaperTitle } from './otter.mjs'
import { PARAGRAPH_HEADING } from './otterIndex.mjs'

// 匹配规则的版本。改 otterMatch.mjs 的匹配行为时加一，服务器会按版本重建所有卷的出现位置（全量）。
// 改 otter-data 的词条形态不用动它：服务器只重建含受影响词形的卷（matchKeysFor）。
// otter-match-4：名词所有格（author's、students'）归到去尾后的词（nounPossessive.mjs）。
// 同一版还有短语的三处（BUB-509）：夹宾语的动词变形加护栏（phraseSlots.mjs）、one's 空位认名词所有格、句子边界按 splitSentences 认。
// otter-match-5（BUB-568）：并列的宾语（Saturday and Sunday）、be 后夹一个副词、词条的前后文条件 pattern.contexts。
// otter-match-6（BUB-600）：核对时认 pattern.alternatives 的全部写法（pulls over、held on）；be / had / would 的缩写和倒装（I'm able to、are we
// supposed to）；one's 后面的名词换复数、加 own；宾语后面还有动词时小品词不归前面（let it dig in）；夹着的只有一个动词（even opt out）、
// 被动后又来一个谓语（be stored flows away）、turned his back 的 back 都不算宾语。
// otter-match-7（BUB-608）：shared-forms.json 的 pointed，按写法和前后文归词条（LED、No. 5、Sun 11.00、a saw）。
// 同一版：-ing 名词的复数和重音符号按写法归词条（spelledForms.mjs，BUB-596）。
// otter-match-8（BUB-611）：连着写的「动词＋小品词 / 介词」只是碰巧挨着的不算（phraseSlots.mjs 的 nounHere、timeAfter、placeOnly）。
//   同一版（BUB-620）：10 am 的 am 归 a.m.；IT、WHO 这类和普通词同形的缩写哪个词条都不归（abbreviations.mjs 的 occurrenceWord）。
// otter-match-9（BUB-603）：卷面合成一段的几截按一块匹配（joinedPassage.mjs）；切句改用 indexSentences，Mr.、U. S.、
//   「“What?” she asked」、听力的印刷折行不再断成两句。判过的位置重建时跟着换（placeMoves.mjs）。
//   同一版（BUB-715）：be 短语的否定和倒装认全（aren't you supposed to、You're not supposed to）；「动词＋小品词」中间可以夹宾格代词
//   （check you in，词条的 noObject 除外）；带两个以上固定词的短语宾语放到 8 个词（take the size of the room into account）；括号里的中文注释
//   不算词；差多少的说法（measure 空位）；句末的宾语可以是空或带引号；整个夹在空位里的短语自己也留一行。
// otter-match-10（BUB-760）：cut、set 这类过去式和原形一样的动词，前面是单数名词时也当动词（The company cut short …，phraseSlots.mjs 的
// verbHere）；前后文条件多一个 notEarlier。
// otter-match-11（BUB-777）：of 后面的原形是名词（a rate of pay for the job，phraseSlots.mjs 的 nounHere）。
export const OTTER_MATCHER_VERSION = 'otter-match-11'
// 听力原文切句的输入版本 = 服务端合并句规则版本（BUB-478）：变了只重建有听力原文块的卷。
export const OTTER_LISTENING_INPUT_VERSION = LINE_WRAP_RULE_VERSION
// 语法填空含空句的匹配规则版本（otterMatch GRAMMAR_FILL_GAP_RULE）：变了只重建有语法填空题组的卷，不动 OTTER_MATCHER_VERSION
// （那个会全量重建，还要等 HOLD 放行）。
export { GRAMMAR_FILL_GAP_RULE as OTTER_GRAMMAR_FILL_INPUT_VERSION } from './otterMatch.mjs'
// The continuation-writing prompts' paragraph headings (「Paragraph 1: …」) are format, not text a student reads:
// not indexed (planning 12-10, restated 12-15). Rows built before the rule are dropped once by the writer
// (otterWriter, meta writing_prompt_rule), so no paper is rebuilt for it.
// paragraph-heading-2 (12-15 prod copy): two headings in paper-gaokao-2021-zhejiang-jan have no colon (「Paragraph 1 It was…」).
export const WRITING_PROMPT_RULE = 'paragraph-heading-2'
export function isWritingPromptHeading(groupType, block, row) {
  if (groupType !== 'writing' || row.start !== 0 || fold(row.surface) !== 'paragraph') return false
  return PARAGRAPH_HEADING.test([...String(block.raw ?? '')].slice(row.sentenceStart, row.sentenceStart + 24).join(''))
}

// 只读词条里影响匹配的字段（不含释义、例句、计数），重建索引用。
export function readMatchEntries(rootDir) {
  const dir = entriesDir(rootDir)
  const entries = new Map()
  for (const name of entryFileNames(dir)) addMatchEntry(entries, readFileSync(path.join(dir, name), 'utf8'))
  const shared = readSharedForms(dir)
  entries.sharedForms = sharedFormsOf(shared)
  entries.pointedForms = pointedFormsOf(shared)
  markRedirects(entries, readOptional(path.join(dir, '..', 'entry-redirects.json')))
  return entries
}

// The same, for the server: the files are read asynchronously a batch at a time, and parsing yields the event
// loop every few milliseconds (a cold disk made the synchronous read hold it for 2 s on production).
// waited() is called when a file read comes back, so a caller timing its slices can leave the wait out.
// onEntry(parsed)：每个词条文件解析后的完整内容（同一次读、同一次 JSON.parse），给要词条里别的字段的调用方
// （词典第二档的 worker 取首义项词性和义项里的短语），不用再读一遍。pauseEachBatch：每读回一批文件也让出一次。
export async function readMatchEntriesAsync(rootDir, { pause = () => new Promise(resolve => setImmediate(resolve)), sliceMs = 5,
  waited = () => {}, onEntry = null, pauseEachBatch = false } = {}) {
  const dir = entriesDir(rootDir)
  const entries = new Map()
  const names = entryFileNames(dir)
  let sliceStart = performance.now()
  for (let at = 0; at < names.length; at += 64) {
    const texts = await Promise.all(names.slice(at, at + 64).map(name => readFile(path.join(dir, name), 'utf8')))
    waited()
    if (pauseEachBatch) await pause()
    sliceStart = performance.now()
    for (const text of texts) {
      addMatchEntry(entries, text, onEntry)
      if (performance.now() - sliceStart >= sliceMs) {
        await pause()
        sliceStart = performance.now()
      }
    }
  }
  let shared = null
  try { shared = await readFile(path.join(dir, '..', 'shared-forms.json'), 'utf8') } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  let redirects = null
  try { redirects = await readFile(path.join(dir, '..', 'entry-redirects.json'), 'utf8') } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  waited()
  entries.sharedForms = sharedFormsOf(shared)
  entries.pointedForms = pointedFormsOf(shared)
  markRedirects(entries, redirects)
  return entries
}

const entriesDir = rootDir => path.join(rootDir, 'server', 'paper-dictionary', 'otter-data', 'entries')

function entryFileNames(dir) {
  try { return readdirSync(dir).filter(name => name.endsWith('.json')).sort() } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return []
  }
}

function addMatchEntry(entries, text, onEntry = null) {
  const parsed = JSON.parse(text)
  onEntry?.(parsed)
  const { entryId, kind, headword, variants = [], forms = [], lists = [], yiwuLists = [], textbookLists = [], pattern = null,
    version = 0, curriculumRoot = false, indexTier = null } = parsed
  entries.set(entryId, { entryId, kind: kind ?? 'word', headword, variants, lists, yiwuLists, textbookLists, pattern, version,
    ...curriculumRoot === true ? { curriculumRoot: true } : {},
    ...INDEX_TIERS.includes(indexTier) ? { indexTier } : {},
    forms: forms.filter(form => isStandardSearchForm(form.tags)).map(({ form, tags }) => ({ form, tags })) })
}

function readSharedForms(dir) {
  try { return readFileSync(path.join(dir, '..', 'shared-forms.json'), 'utf8') } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return null
  }
}

function readOptional(file) {
  try { return readFileSync(file, 'utf8') } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return null
  }
}

// otter-data/entry-redirects.json：并进别的词条的旧词条（源）。词条文件、查词都留着，但它不再参与匹配，
// 出处自然为空；读侧跳到保留词条由 BUB-512 做。带 match: true 的短语（BUB-716）写法照旧认，行记到保留词条名下。标在词条对象上（redirectTo），传给写入线程时跟着结构化克隆走。
export function markRedirects(entries, text) {
  if (text === null) return
  for (const [from, { to, match = false }] of Object.entries(JSON.parse(text).redirects ?? {})) {
    const entry = entries.get(from)
    if (!entry) continue
    entry.redirectTo = to
    if (match) entry.redirectMatch = true
  }
}

function sharedFormsOf(text) {
  if (text === null) return {}
  const { forms: both = {}, sole = {} } = JSON.parse(text)
  const forms = { ...both, ...sole }
  return Object.fromEntries(Object.entries(forms).map(([form, ids]) => [form.normalize('NFC').toLowerCase(), ids]))
}

const pointedFormsOf = text => text === null ? [] : JSON.parse(text).pointed ?? []

// Entry edits that change forms, patterns or lists change what matches, so they are part of the version.
export function matcherVersionFor(entries) {
  const hash = createHash('sha256')
  for (const entry of [...entries.values()].sort((a, b) => a.entryId.localeCompare(b.entryId))) {
    hash.update(JSON.stringify([entry.entryId, entry.kind, entry.headword, entry.variants, entry.lists, entry.textbookLists ?? [], entry.pattern,
      entry.forms.map(form => isPartsOnlyForm(form.tags) ? `${form.form}#parts-only` : form.form),
      ...entry.redirectTo ? [{ redirectTo: entry.redirectTo, ...entry.redirectMatch ? { match: true } : {} }] : [], ...entry.curriculumRoot ? [{ curriculumRoot: true }] : [],
      ...entry.indexTier ? [{ indexTier: entry.indexTier }] : [], ...entry.kind === 'phrase' ? [] : [{ spelled: spelledForms(entry) }]]))
  }
  hash.update(JSON.stringify(entries.sharedForms ?? {}))
  if (entries.pointedForms?.length) hash.update(JSON.stringify(entries.pointedForms))
  hash.update(JSON.stringify(OCCURRENCE_ABBREVIATIONS))
  return `${OTTER_MATCHER_VERSION}:${hash.digest('hex').slice(0, 12)}`
}

// What each entry gives the matcher, for incremental rebuilds: fp changes exactly when the entry's part of the
// matcher changes (kind, headword, forms, variants, pattern, whether a word is indexed at all), and keys.sets are
// the token sets a paper must contain for the entry to match there (a word form: its one folded token; a phrase
// pattern: all its literal tokens). shared-forms.json gives one row per form. Words the matcher leaves out
// (indexedWordEntry) have no row: lists that do not change that are not a matcher change.
export function matchKeysFor(entries) {
  const steps = matchKeysSteps(entries)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

// The same, yielding every 100 entries (all of them take about 110 ms).
export function* matchKeysSteps(entries) {
  const keys = new Map()
  let done = 0
  const formsOf = entry => [entry.headword, ...entry.variants,
    ...entry.forms.filter(({ tags }) => !isPartsOnlyForm(tags)).map(({ form }) => form)]
  // A parts-only form stays in the fingerprint (tagging or untagging one changes what the matcher searches),
  // marked so it differs from the same text untagged; entries without one keep their old fingerprint.
  const fingerprintForms = entry => [entry.headword, ...entry.variants,
    ...entry.forms.map(({ form, tags }) => isPartsOnlyForm(tags) ? `${form}#parts-only` : form)]
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)
  const unique = sets => [...new Map(sets.map(set => [JSON.stringify(set), set])).values()].sort((a, b) =>
    JSON.stringify(a).localeCompare(JSON.stringify(b)))
  const verbForms = verbFormsOf(entries)
  const nounPlurals = nounPluralsOf(entries)
  const { plurals, inflected } = phraseSlotForms(entries, fold, indexedWordEntry)
  const verbFormSet = new Set([...verbForms.values()].flat())
  const allVerbForms = digest([...verbFormSet].sort())
  yield
  for (const entry of entries.values()) {
    if (++done % 100 === 0) yield
    // A redirected entry has no key, like a deleted one: changedMatchKeys scans its old keys, which covers its old rows.
    // One that still matches for the kept entry keeps its key, with the kept entry in the fingerprint.
    if (entry.redirectTo && !entry.redirectMatch) continue
    if (entry.kind === 'phrase') {
      // 首词变形展开的 pattern 进指纹（没有展开的短语指纹和以前一样）和词集，见 otterMatch phrasePatternsOf。
      const { patterns, expanded, opened } = phrasePatternsOf(entry, verbForms, formsOf, nounPlurals)
      const base = patterns.slice(0, patterns.length - expanded.length)
      // pattern.followedBy（that is 只在逗号前算）也改匹配结果；没有它的短语指纹和以前一样。
      const followedBy = [...entry.pattern?.followedBy?.length ? [{ followedBy: entry.pattern.followedBy }] : [],
        ...entry.pattern?.contexts ? [{ contexts: entry.pattern.contexts, ...entry.pattern.gap ? { gap: entry.pattern.gap } : {} }] : [],
        // 首词兼名词、要过 verbHere 的写法（BUB-600）；不放开的词条带着原因。
        ...opened.length ? [{ opened }] : [], ...entry.pattern?.plain ? [{ plain: entry.pattern.plain }] : [], ...entry.pattern?.registeredOnly ? [{ registeredOnly: true }] : [],
        ...entry.pattern?.separable ? [{ separable: true }] : [], ...entry.redirectTo ? [{ rowsOf: entry.redirectTo }] : []]
      // 夹宾语的和展开变形的，护栏看首词是不是也是名词复数（hands、tears，phraseSlots.mjs）：复数标签变了，这个短语要重配。
      const pluralFirst = [...new Set(patterns.filter(pattern => hasMiddleSlot(pattern) || (entry.pattern?.inflects && expanded.includes(pattern)) || opened.includes(pattern)).map(pattern => fold(String(pattern[0]))))].filter(word => plurals.has(word)).sort()
      // have a look、have fun 的护栏还看全部动词变形（had taken a good look，modifiersFit），变形取决于标签，单词的指纹里没有。
      const haveForms = entry.pattern?.modifiers && fold(entry.pattern.tokens[0]) === 'have' ? [{ allVerbForms }] : []
      // 「动词＋小品词 / 介词」看首词兼不兼名词（the first step in，nounHere）。
      const nounFirst = [...new Set(patterns.filter(pattern => pattern.length === 2 && endsInParticle(pattern, true)).map(pattern => fold(String(pattern[0]))))].filter(word => hasPlural(word, plurals)).map(word => inflected.has(word) ? `${word}#inflected` : word).sort()
      // 这类写法还要看同词条的首词算不算动词变形（otterMatch 的 verbHead）、是不是跑走掉躺（placeOnly）。
      const headed = patterns.some(pattern => pattern.length === 2 && endsInParticle(pattern, true))
      const verbFirst = headed ? [...new Set(patterns.map(pattern => fold(String(pattern[0]))))].filter(word => verbFormSet.has(word)).sort() : []
      const moves = headed && isMoveVerb(fold(String(entry.pattern?.tokens[0]))) ? [{ moves: true }] : []
      const nouns = [...(pluralFirst.length ? [{ pluralFirst }] : []), ...(nounFirst.length ? [{ nounFirst }] : []), ...(verbFirst.length ? [{ verbFirst }] : []), ...moves, ...haveForms]
      keys.set(entry.entryId, {
        fp: digest(expanded.length ? ['phrase', entry.headword, entry.variants, fingerprintForms(entry), base, expanded, ...followedBy, ...nouns]
          : ['phrase', entry.headword, entry.variants, fingerprintForms(entry), base, ...followedBy, ...nouns]),
        keys: { kind: 'phrase', sets: unique(patterns.map(pattern => [...new Set(pattern.filter(token => typeof token === 'string').map(fold))])) },
      })
    } else if (indexedWordEntry(entry)) {
      const forms = formsOf(entry)
      const verb = isVerbEntry(entry) // 短语的宾语和前后文条件看一个词是不是动词（phraseSlots.mjs）
      const plural = pluralFormsOf(entry) // 也看一个词是不是名词复数、兼不兼名词
      const spelled = spelledForms(entry) // 看变形的标签（participle + present），词形文字没变也可能变
      keys.set(entry.entryId, { fp: digest([entry.kind, entry.headword, forms, ...verb ? ['verb'] : [], ...plural.length ? [{ plural }] : [], ...spelled.length ? [{ spelled }] : []]),
        keys: { kind: entry.kind, headword: fold(entry.headword), ...verb ? { verb } : {}, ...plural.length ? { plural } : {}, sets: unique([...forms, ...spelled].map(form => [fold(form)])) } })
    }
  }
  for (const [form, ids] of Object.entries(entries.sharedForms ?? {})) {
    // The matcher counts the listed ids that exist as entries (more than one makes the form shared).
    keys.set(`shared-form:${form}`, { fp: digest([ids, ids.map(id => entries.has(id) && !entries.get(id).redirectTo)]), keys: { kind: 'shared-form', sets: [[form]] } })
  }
  // 按写法归词条的词形（pointed）：每行一个指纹，规则变了只重配含这个写法的卷。
  for (const row of entries.pointedForms ?? []) {
    keys.set(`pointed-form:${row.entry}`, { fp: digest([row, entries.has(row.entry) && !entries.get(row.entry).redirectTo]),
      keys: { kind: 'shared-form', sets: unique(row.surfaces.map(surface => [fold(surface)])) } })
  }
  keys.set('abbreviations', { fp: digest(OCCURRENCE_ABBREVIATIONS), keys: { kind: 'shared-form', sets: OCCURRENCE_ABBREVIATIONS.words.map(word => [word]) } })
  return keys
}

// The token sets an entry change reaches, between two matchKeysFor results. A word that keeps its kind and
// headword only changes what its added or dropped forms match (the matcher keys words by form, and the headword
// decides among a form's candidates); any other change (a new or deleted entry, a phrase, a new headword)
// reaches its old and new sets together.
export function changedMatchKeys(before, after) {
  const changed = []
  const sets = []
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(id)
    const next = after.get(id)
    if (old?.fp === next?.fp) continue
    changed.push(id)
    if (old && next && old.keys.kind === next.keys.kind && old.keys.kind !== 'phrase' && old.keys.headword === next.keys.headword) {
      const keyOf = set => JSON.stringify(set)
      const was = new Set(old.keys.sets.map(keyOf))
      const now = new Set(next.keys.sets.map(keyOf))
      if (Boolean(old.keys.verb) !== Boolean(next.keys.verb) || String(old.keys.plural ?? '') !== String(next.keys.plural ?? '')) sets.push([next.keys.headword], ...next.keys.sets)
      sets.push(...old.keys.sets.filter(set => !now.has(keyOf(set))), ...next.keys.sets.filter(set => !was.has(keyOf(set))))
    } else {
      sets.push(...old?.keys.sets ?? [], ...next?.keys.sets ?? [])
    }
  }
  return { changed, sets }
}

export function groupTypeOf(group) {
  const id = String(group.groupId ?? '')
  const type = String(group.groupType ?? '')
  const tail = `${type} ${id.split(/[:]/u).at(-1)}`
  if (/error-correction/u.test(id)) return 'errorCorrection'
  if (/listening/u.test(tail)) return 'listening'
  if (/grammar-fill|grammar_fill|grammarFill/u.test(tail)) return 'grammarFill'
  if (/seven-choices|seven_choices|sevenChoices/u.test(tail)) return 'sevenChoices'
  if (/cloze/u.test(tail)) return 'cloze'
  if (/reading/u.test(tail)) return 'reading'
  if (/writing/u.test(tail)) return 'writing'
  return 'other'
}

export function paperYearOf(paperId, title, metaYear) {
  const year = Number(metaYear)
  if (Number.isInteger(year) && year >= 1990 && year <= 2100) return year
  const fromId = /-(20\d\d)(?=-|$)/u.exec(paperId)?.[1]
  if (fromId) return Number(fromId)
  const fromTitle = String(title ?? '').normalize('NFKC').match(/(20\d\d)\s*(?:届|年|学年)/u)?.[1]
  return fromTitle ? Number(fromTitle) : null
}

export const sentenceTextSha = text => createHash('sha256').update(String(text), 'utf8').digest('hex').slice(0, 16)

function blockParts(block) {
  const id = String(block.id)
  if (block.kind === 'paragraph') return { paragraphId: id }
  if (block.kind === 'bank') return { optionLabel: block.locator.optionBank }
  if (block.kind === 'option') return { questionId: id.split('#option=')[0], optionLabel: block.locator.option }
  if (block.kind === 'answer') return { questionId: id.replace(/#answer$/u, '') }
  return { questionId: id }
}

// Listening transcript sentences (listening-analysis-v1) become one block each, so the
// listening-notebook and connected-speech layers can join by sentence id and text sha.
export function transcriptBlocks(paper) {
  const materials = Object.entries(paper.listeningAnalysis?.materials ?? {})
  if (!materials.length) return []
  // Only listening groups answer to `question:listening:N`: 短文改错 numbers its ten edits 1–10 too, and took texts 1–8 (BUB-779).
  const groupOfQuestion = new Map()
  const register = (id, group) => { if (!groupOfQuestion.has(id)) groupOfQuestion.set(id, group) }
  for (const group of paper.groups) {
    const listening = groupTypeOf(group) === 'listening'
    for (const question of group.questions ?? []) {
      register(question.questionId, group)
      const number = question.number ?? question.questionNo
      if (listening && number !== undefined) register(`question:listening:${number}`, group)
    }
  }
  const blocks = []
  for (const [segmentId, material] of materials) {
    const group = (material.questionIds ?? []).map(id => groupOfQuestion.get(id)).find(Boolean)
    if (!group) continue
    for (const sentence of material.sentences ?? []) {
      if (typeof sentence?.en !== 'string' || !sentence.en.trim() || sentence.id === undefined) continue
      blocks.push({ kind: 'transcript', raw: sentence.en, hash: hashPhraseBlock(sentence.en), groupId: group.groupId,
        id: `listening:${segmentId}:${sentence.id}`, locator: { transcript: sentence.id }, segmentId,
        sourceSentenceId: String(sentence.id), sourceTextSha: sentenceTextSha(sentence.en), group })
    }
  }
  return blocks
}

// paper: { paperId, title, groups (agent paper detail groups), listeningAnalysis?, versionName,
// publicationDigest, visibility, tier, year }. Returns rows ready for index.replacePaper.
export function buildPaperIndex(paper, options) {
  const steps = buildPaperIndexSteps(paper, options)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

// The same, yielding after each block, so the service can match a paper a few milliseconds at a time.
export function* buildPaperIndexSteps(paper, { match, lemmatize = null }) {
  const groups = new Map(paper.groups.map(group => [group.groupId, group]))
  const sourceBlocks = [
    ...Object.entries(blocksOf(paper, { answers: true })).map(([blockKey, block]) => ({ ...block, blockKey })),
    ...transcriptBlocks(paper).map(block => ({ ...block, blockKey: JSON.stringify([block.groupId, 'transcript', block.id]) })),
  ]
  const blocks = []
  const rows = []
  const strays = []
  for (const [ordinal, block] of sourceBlocks.entries()) {
    const group = groups.get(block.groupId) ?? block.group ?? { groupId: block.groupId }
    blocks.push({
      blockKey: block.blockKey, ordinal, groupId: block.groupId, groupType: groupTypeOf(group), blockKind: block.kind,
      locator: String(block.id), ...blockParts(block), isCorrect: block.correct ?? null, text: block.raw,
      blockHash: block.hash, sourceSentenceId: block.sourceSentenceId ?? null, sourceTextSha: block.sourceTextSha ?? null,
      ...(block.kind === 'transcript' ? { paragraphId: block.segmentId } : {}),
      ...(block.aliases?.length ? { aliases: block.aliases.map(String) } : {}),
      ...(block.parts ? { parts: block.parts } : {}), sentenceRule: INDEX_SENTENCE_RULE,
    })
    const matched = match.steps ? yield* match.steps(paper.paperId, block) : match(paper.paperId, block)
    const words = matched.filter(row => !isPhrase(row, match))
    const phrases = phraseWinners(matched.filter(row => isPhrase(row, match)))
    for (const row of [...words, ...phrases]) {
      if (isWritingPromptHeading(groupTypeOf(group), block, row)) continue
      rows.push({ blockKey: block.blockKey, sentence: row.sentence, sentenceStart: row.sentenceStart, start: row.start,
        end: row.end, surface: row.surface, entryId: row.entryId, parts: row.parts ?? null, ambiguous: Boolean(row.ambiguous) })
    }
    for (const stray of matched.strays ?? []) {
      strays.push({ ...stray, blockKey: block.blockKey, lemma: lemmatize ? lemmatize(stray.fold) ?? null : null })
    }
    yield
  }
  return { blocks, rows, strays }
}

// Just the blocks of a paper as they were stored before otter-match-9 (one per print-line fragment, no sentence rule):
// the wording earlier judgements were saved against (reattach.mjs).
export const plainBlocks = paper => [...Object.values(blocksOf(paper, { answers: true })), ...transcriptBlocks(paper)]
  .map(block => ({ groupId: block.groupId, locator: String(block.id), aliases: (block.aliases ?? []).map(String), text: block.raw,
    blockHash: block.hash, sentenceRule: null }))

const isPhrase = (row, match) => match.phraseIds.has(row.entryId)

export function createIndexMatcher(entries) {
  const steps = createIndexMatcherSteps(entries)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

export function* createIndexMatcherSteps(entries) {
  const match = yield* matcherSteps(entries, { ambiguous: true, strays: true, sharedForms: entries.sharedForms ?? {},
    pointedForms: entries.pointedForms ?? [] })
  match.phraseIds = new Set([...entries.values()].filter(entry => entry.kind === 'phrase').map(entry => entry.entryId))
  return match
}

export function paperIndexMeta(paper, matcherVersion) {
  const year = paperYearOf(paper.paperId, paper.title, paper.year)
  return {
    paperId: paper.paperId, versionName: paper.versionName, publicationDigest: paper.publicationDigest,
    visibility: paper.visibility === 'public' ? 'public' : 'staff', tier: paper.tier === 'gaokao' ? 'gaokao' : 'mock',
    year, title: paper.title ?? paper.paperId, shortTitle: shortPaperTitle(paper.paperId, paper.title ?? paper.paperId),
    matcherVersion,
  }
}

export function indexPaper(index, paper, { match, matcherVersion, lemmatize = null, recompute = true }) {
  const meta = paperIndexMeta(paper, matcherVersion)
  try {
    const { blocks, rows, strays } = buildPaperIndex(paper, { match, lemmatize })
    return { paperId: paper.paperId, ...index.replacePaper(meta, blocks, rows, strays, { recompute }) }
  } catch (error) {
    index.markPaperFailed(meta, error)
    throw error
  }
}

// For the service: matching yields to the event loop (pause() between slices), and so does the write
// (index.replacePaperSteps: one transaction, open across those pauses, committed at its last step). If the paper
// changed while it was being matched (stillCurrent() false: new version, withdrawn, other visibility), nothing
// is written and null comes back.
export async function indexPaperSliced(index, paper, { match, matcherVersion, lemmatize = null, recompute = false,
  pause = () => new Promise(resolve => setImmediate(resolve)), sliceMs = 5,
  stillCurrent = () => true }) {
  const meta = paperIndexMeta(paper, matcherVersion)
  try {
    const steps = buildPaperIndexSteps(paper, { match, lemmatize })
    let sliceStart = performance.now()
    let step = steps.next()
    while (!step.done) {
      if (performance.now() - sliceStart >= sliceMs) {
        await pause()
        sliceStart = performance.now()
      }
      step = steps.next()
    }
    if (!stillCurrent()) return null
    const { blocks, rows, strays } = step.value
    if (!index.replacePaperSteps) return { paperId: paper.paperId, ...index.replacePaper(meta, blocks, rows, strays, { recompute }) }
    const writes = index.replacePaperSteps(meta, blocks, rows, strays, { recompute, stillCurrent })
    try {
      sliceStart = performance.now()
      let write = writes.next()
      while (!write.done) {
        // 'write-open': another write is open, so give way every time until it is done.
        if (write.value === 'write-open' || performance.now() - sliceStart >= sliceMs) {
          await pause()
          sliceStart = performance.now()
        }
        write = writes.next()
      }
      // null: the paper changed during the reads before the transaction (stillCurrent), nothing was written.
      return write.value && { paperId: paper.paperId, ...write.value }
    } finally {
      // An error between steps (or in pause) rolls the transaction back before markPaperFailed writes.
      writes.return()
    }
  } catch (error) {
    // A writer that is stopping (shutdown) did not fail the paper: the next start indexes it again.
    if (error.code !== 'OTTER_WRITER_STOPPING') index.markPaperFailed(meta, error)
    throw error
  }
}
