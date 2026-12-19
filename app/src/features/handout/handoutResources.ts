// 讲义台「站内资源」（BUB-535 第 3 步）：把站内的题组、语法单空题、本卷生词拼成资源块的快照。
// 快照只在插入和「换成新版」时拼一次；块里存原题引用（ids）+ 快照 + 快照指纹，打开讲义时重新拼一份比指纹，
// 不一样就说明原题改过了。运行时不调模型。
import { HANDOUT_LIMITS, HANDOUT_PAGE_DEFAULTS, HANDOUT_PARTS, handoutExampleFromBlank, handoutRotatePick, handoutSnapHash, newHandoutBlockId, type HandoutBlock, type HandoutContents, type HandoutExampleRef, type HandoutPartKey, type HandoutRecipe, type HandoutResBlock, type HandoutResSnap, type HandoutRun } from '../../../../shared/handout/handoutRecipe.mjs'
import { grammarFacetLabel } from '../../../../shared/grammar-single-blank/labels.mjs'
import { resolveFigureMarker } from '../../../../shared/figures/resolveFigureMarker.mjs'
import { shortPaperTitle } from '../../../../shared/paper-title/shortPaperTitle.mjs'
import { grammarSourceLine } from '../../../../shared/grammar-single-blank/sourceLine.mjs'
import type { QuestionGroupDetail } from '../../domain/questionBank'
import { fetchQuestionGroupDetail } from '../../services/questionGroups'
import { apiFetch, apiPath } from '../../services/httpClient'
import { fetchGrammarBlankAnswers, fetchGrammarItemsOfFacet, type GrammarBlankItem } from '../../services/grammarSingleBlank'
import { fetchPaperVocabulary, type PaperVocabularyItem } from '../../services/paperDictionary'
import { preloadPaperFontsQueued } from '../../shared-ui/papersurface/paperFontLoader'
import { groupSlotLabel, realGroupTitle } from './handoutPapers'

type Para = HandoutResSnap['body'][number]
const run = (t: string, m?: HandoutRun['m']): HandoutRun => (m ? { t, m } : { t })

/** 卷子的短名（「2026 深圳一模」）；样卷名用不了时用原名。 */
export function paperShortName(paperId: string | null | undefined, title: string) {
  if (!paperId) return title
  let short = title
  try { short = shortPaperTitle(paperId, title) || title } catch { /* 用原名 */ }
  // 「2026 26.3广东深圳一模」这类卷名自带年.月：去掉重复的年份。
  return short.replace(/^(20(\d\d)) \2\.\d{1,2}\s*/, '$1 ')
}

/** 语篇里的空（__56__）画成下划线带题号。 */
function passageRuns(text: string): HandoutRun[] {
  const out: HandoutRun[] = []
  const re = /_{2,}\s*(\d{1,3})\s*_{2,}/g
  let last = 0
  for (let match = re.exec(text); match; match = re.exec(text)) {
    if (match.index > last) out.push(run(text.slice(last, match.index)))
    out.push(run(`\u2002${match[1]}\u2002\u2002\u2002\u2002`, ['u']))
    last = match.index + match[0].length
  }
  if (last < text.length) out.push(run(text.slice(last)))
  return out
}

function optionParas(prefix: string, options: { label: string; content: string }[]): Para[] {
  const items = options.map(option => `${option.label}. ${option.content.trim()}`)
  const longest = Math.max(...items.map(item => item.length))
  // 选项短的一行放四个，中等两个一行，长的一个一行。
  const perLine = longest <= 18 ? 4 : longest <= 38 ? 2 : 1
  const lines: Para[] = []
  for (let i = 0; i < items.length; i += perLine) {
    const text = items.slice(i, i + perLine).join('\u2003\u2003')
    lines.push({ k: 'o', t: [run(i === 0 && prefix ? `${prefix}\u2002${text}` : text)] })
  }
  return lines
}

/** only：只带这几道小题（听力一段材料的几道题；ref.facets 记题号），不带语篇。 */
export function groupSnap(detail: QuestionGroupDetail, only?: Set<number>): HandoutResSnap {
  const body: Para[] = []
  const material = only ? '' : (detail.passage?.materialText ?? '').trim()
  for (const paragraph of material.split(/\n\s*\n|\n/).map(text => text.trim()).filter(Boolean)) {
    const figure = resolveFigureMarker(paragraph, [])
    if (figure) {
      // 图表记号不原样印：和整卷页、课件一样换成占位（讲义里图片另做）。
      body.push({ k: 'h', t: [run(/^\[表/u.test(paragraph) ? '〔表格：见原卷〕' : '〔图：见原卷〕')] })
      continue
    }
    body.push({ k: 'p', t: passageRuns(paragraph) })
  }
  const answers: HandoutResSnap['answers'] = []
  const questions = (detail.questions ?? []).filter(question => !only || only.has(Number(question.questionNo)))
  const optionKey = (question: (typeof questions)[number]) => [...(question.options ?? [])].sort((x, y) => x.displayOrder - y.displayOrder).map(option => `${option.label}${option.content}`).join('|')
  // 七选五这类：每题挂的是同一组选项，只在语篇后面印一次，下面不再逐题重复。
  const shared = questions.length > 1 && questions.every(question => !(question.stem ?? '').trim() || (question.stem ?? '').trim() === String(question.questionNo ?? '').trim())
    && optionKey(questions[0]) !== '' && questions.every(question => optionKey(question) === optionKey(questions[0]))
  if (shared) {
    const options = [...(questions[0].options ?? [])].sort((x, y) => x.displayOrder - y.displayOrder)
    for (const option of options) body.push({ k: 'o', t: [run(`${option.label}. `, ['b']), run(option.content)] })
  }
  for (const question of shared ? [] : questions) {
    const no = String(question.questionNo ?? '').trim()
    const stem = (question.stem ?? '').trim()
    const hasStem = stem && stem !== no
    const options = [...(question.options ?? [])].sort((a, b) => a.displayOrder - b.displayOrder)
    if (hasStem) {
      body.push({ k: 'q', t: [run(`${no}. `, ['b']), run(stem)] })
      if (options.length) body.push(...optionParas('', options))
    } else if (options.length) {
      // 完形：题号后面直接是选项。
      body.push(...optionParas(`${no}.`, options))
    }
    if (question.answer) answers.push({ q: `${no}.`, a: String(question.answer).trim() })
  }
  if (shared) {
    for (const question of questions) if (question.answer) answers.push({ q: `${String(question.questionNo ?? '').trim()}.`, a: String(question.answer).trim() })
  }
  const paperId = detail.canonicalPaperId ?? null
  return {
    title: [run(realGroupTitle(detail) || groupSlotLabel(detail) || detail.section || '题组')],
    source: [run(paperShortName(paperId, detail.paperName || detail.source || ''))],
    body,
    answers,
  }
}

export async function buildGroupBlock(groupId: string, memo?: FreshMemo): Promise<HandoutResBlock> {
  const detail = await memoized(memo, `group:${groupId}`, () => fetchQuestionGroupDetail(groupId))
  const snap = groupSnap(detail)
  return { id: '', type: 'res', kind: 'group', ref: { ids: [groupId], ...(detail.canonicalPaperId ? { paperId: detail.canonicalPaperId } : {}), hash: handoutSnapHash(snap) }, snap }
}

/** 只带几道小题的原题块（听力按材料排时一段一块）：标题是拼的时候起的（「第 6 段材料（第 6–7 题）」），查新版时原样保留。 */
async function freshGroupPart(block: HandoutResBlock, memo?: FreshMemo): Promise<HandoutResBlock> {
  const groupId = block.ref.ids[0]
  const detail = await memoized(memo, `group:${groupId}`, () => fetchQuestionGroupDetail(groupId))
  const snap = { ...groupSnap(detail, new Set((block.ref.facets ?? []).map(Number))), title: block.snap.title }
  return { ...block, ref: { ...block.ref, hash: handoutSnapHash(snap) }, snap }
}

export function blankSnap(items: GrammarBlankItem[], answers: Map<string, string[]>): HandoutResSnap {
  const body: Para[] = []
  items.forEach((item, index) => {
    const hint = item.stem.hint ? ` (${item.stem.hint})` : ''
    body.push({
      k: 'q',
      t: [
        run(`${index + 1}. `, ['b']),
        run(item.stem.before.trimStart()),
        run('\u2002\u2002\u2002\u2002\u2002\u2002\u2002\u2002', ['u']),
        run(`${hint}${item.stem.after}`.replace(/\s+$/, '')),
        run(`\u2002（${grammarSourceLine(item.sources)}）`),
      ],
    })
  })
  return {
    title: [run('单句语法填空')],
    source: [],
    body,
    answers: items.map((item, index) => ({ q: `${index + 1}.`, a: (answers.get(item.itemId) ?? []).join(' / ') || '—' })),
  }
}

export async function buildBlankBlock(items: GrammarBlankItem[]): Promise<HandoutResBlock> {
  const { items: feedback } = await fetchGrammarBlankAnswers(items.map(item => item.itemId))
  const answers = new Map(feedback.map(entry => [entry.itemId, entry.answers]))
  const snap = blankSnap(items, answers)
  const facets = [...new Set(items.map(item => item.facetKey))]
  return { id: '', type: 'res', kind: 'blank', ref: { ids: items.map(item => item.itemId), facets, hash: handoutSnapHash(snap) }, snap }
}

function ipaText(item: PaperVocabularyItem) {
  const ipa = item.ipa as unknown
  if (!ipa) return ''
  if (typeof ipa === 'string') return ipa
  const accents = ipa as Record<string, string | null | undefined>
  return accents.us ?? accents.uk ?? Object.values(accents).find(Boolean) ?? ''
}

export function wordGloss(item: PaperVocabularyItem) {
  if (item.newSense) return `${item.newSense.pos} ${item.newSense.glossZh}`.trim()
  if (item.gloss) return `${item.gloss.pos} ${item.gloss.glossZh}`.trim()
  return item.curriculumMeanings.slice(0, 2).join('；')
}

export function wordsSnap(items: PaperVocabularyItem[], title: string, source: string): HandoutResSnap {
  return {
    title: [run(title)],
    source: source ? [run(source)] : [],
    body: items.map((item) => {
      const ipa = ipaText(item)
      const gloss = wordGloss(item)
      return { k: 'w' as const, t: [run(item.headword, ['b']), ...(ipa ? [run(`\u2002/${ipa.replace(/^\/|\/$/g, '')}/`)] : []), ...(gloss ? [run(`\u2002${gloss}`)] : [])] }
    }),
    answers: [],
  }
}

type Vocabulary = Awaited<ReturnType<typeof fetchPaperVocabulary>>
/** 一轮查新版里共用的请求（同一份卷的词表、同一组题只取一次）。 */
export type FreshMemo = Map<string, Promise<unknown>>
function memoized<T>(memo: FreshMemo | undefined, key: string, load: () => Promise<T>): Promise<T> {
  if (!memo) return load()
  if (!memo.has(key)) memo.set(key, load())
  return memo.get(key) as Promise<T>
}

export async function buildWordsBlock(paperId: string, paperTitle: string, entryIds: string[], groupId: string | null, title: string, memo?: FreshMemo): Promise<HandoutResBlock> {
  const vocabulary = await memoized<Vocabulary>(memo, `vocab:${paperId}`, () => fetchPaperVocabulary(paperId, null, new AbortController().signal))
  const wanted = new Set(entryIds)
  const items = (vocabulary?.items ?? []).filter(item => wanted.has(item.entryId))
  const snap = wordsSnap(items, title, paperShortName(paperId, paperTitle))
  const ids = items.map(item => item.entryId).filter(id => /^[A-Za-z0-9._:-]{1,160}$/.test(id))
  return { id: '', type: 'res', kind: 'words', ref: { ids, paperId, ...(groupId ? { facets: [groupId] } : {}), hash: handoutSnapHash(snap) }, snap }
}

/** 原题现在的快照（查新版用）。拼不出来（下线了、断网）返回 null，不提示。 */
export async function freshSnap(block: HandoutResBlock, memo?: FreshMemo): Promise<HandoutResBlock | null> {
  try {
    if (block.kind === 'group' && block.ref.facets?.length) return await freshGroupPart(block, memo)
    if (block.kind === 'group') return { ...await buildGroupBlock(block.ref.ids[0], memo), id: block.id }
    if (block.kind === 'blank') {
      const byId = new Map<string, GrammarBlankItem>()
      for (const facet of block.ref.facets ?? []) for (const item of await fetchGrammarItemsOfFacet(facet)) byId.set(item.itemId, item)
      const items = block.ref.ids.map(id => byId.get(id)).filter((item): item is GrammarBlankItem => !!item)
      if (items.length !== block.ref.ids.length) return null
      return { ...await buildBlankBlock(items), id: block.id }
    }
    if (block.kind === 'words' && block.ref.paperId) {
      const title = block.snap.title.map(item => item.t).join('')
      const paperTitle = block.snap.source.map(item => item.t).join('')
      const made = await buildWordsBlock(block.ref.paperId, paperTitle, block.ref.ids, block.ref.facets?.[0] ?? null, title, memo)
      // 生词块的出处是拼快照时的短名：原样保留，只比较词条本身。
      return { ...made, id: block.id, snap: { ...made.snap, source: block.snap.source }, ref: { ...made.ref, hash: handoutSnapHash({ ...made.snap, source: block.snap.source }) } }
    }
  } catch {
    return null
  }
  return null
}

// ---------- 一键成稿：讲评（第二批 A：初稿给满 + 内容清单） ----------

type LecturePara = HandoutRun[]
export type LectureGroupSource = {
  kind: string
  items: { no: number; answer: string; paras: LecturePara[]; facet?: string | null }[]
  guide: LecturePara[]
  sentences: LecturePara[]
  translation: LecturePara[]
  listening: LecturePara[]
  writing: LecturePara[]
  /** 听力：一段材料一项（原文带段标题、整段译文、这段几道题的题号）。 */
  materials?: { label: string; nos: number[]; transcript: LecturePara[]; translation: LecturePara[] }[]
  facets: string[]
}
export type LectureSource = { paperId: string; groups: Record<string, LectureGroupSource> }

/** 一份卷的讲评内容（GET /api/workshop/lecture-source，一次一份卷）。取不到返回 null，初稿就只有原题和答案。 */
// 选卷时预取的讲评内容（做初稿时直接用，用过就丢）。
const prefetched = new Map<string, Promise<LectureSource | null>>()

/**
 * 一键成稿对话框里选卷时先把这份卷的讲评内容取上、把纸面要用的字体分片下好：
 * 全新浏览器第一次做初稿时，大头是一百多个中文字体分片（实测 8089 上约 13 MB），藏在选卷的时间里。
 * 一次只下 3 个分片：网慢时一百多个并发会把接口请求挤到后面（12 Mbps 实测接口 8 秒才回）。
 */
export function prefetchLecture(paperId: string) {
  if (!paperId || prefetched.has(paperId)) return
  const source = loadLectureSource(paperId)
  prefetched.set(paperId, source)
  void source.then((value) => {
    if (!value) { prefetched.delete(paperId); return }
    return preloadPaperFontsQueued(value.groups, 3)
  }).catch(() => {})
}

export async function fetchLectureSource(paperId: string): Promise<LectureSource | null> {
  const early = prefetched.get(paperId)
  if (early) {
    prefetched.delete(paperId)
    const value = await early
    if (value) return value
  }
  return loadLectureSource(paperId)
}

async function loadLectureSource(paperId: string): Promise<LectureSource | null> {
  try {
    const response = await apiFetch(apiPath(`/api/workshop/lecture-source?${new URLSearchParams({ paperId })}`))
    if (!response.ok) return null
    return await response.json() as LectureSource
  } catch {
    return null
  }
}

const textBlock = (text: LecturePara, part?: HandoutPartKey): HandoutBlock => ({
  id: newHandoutBlockId(), type: 'text', text: text.length ? text : [], ...(part ? { part } : {}),
})

/** 一个内容框（知识框做法：标题 + 一段一段能改的字）。teacher：只印老师版。 */
function partBox(part: HandoutPartKey, title: string, body: LecturePara[], teacher = false): HandoutBlock {
  return {
    id: newHandoutBlockId(), type: 'box', variant: 'kbox', title: [run(title)], body: body.length ? body : [[]],
    // 解析默认描边不铺底（连着好几页，黑白复印不糊，也和浅底的导读分得开）。
    style: part === 'analysis' ? 'line' : 'soft', color: 'mint', width: 'full', space: 'normal', part, ...(teacher ? { teacher: true } : {}),
  }
}

// 一组题一个框（知识框能跨页）；只有超过配方每栏段数、字数上限时才拆，第二个起标题写「（续）」。
function partBoxes(part: HandoutPartKey, title: string, body: LecturePara[], teacher = false): HandoutBlock[] {
  return unitBoxes(part, title, body.map(para => [para]), teacher)
}

/**
 * 按单位拆框：一个单位（一道题的解析、一段听力材料）不拆开，只在单位之间拆（规划 12-19 第二轮 3）。
 * 单个单位本身就超上限时才在它的段落之间拆。
 */
function unitBoxes(part: HandoutPartKey, title: string, units: LecturePara[][], teacher = false): HandoutBlock[] {
  const maxParas = HANDOUT_LIMITS.paragraphs
  const maxChars = HANDOUT_LIMITS.blockText - 200
  const size = (para: LecturePara) => [...para.map(item => item.t).join('')].length
  const chunks: LecturePara[][] = [[]]
  let chars = 0
  const push = (paras: LecturePara[], chunkChars: number) => {
    const last = chunks[chunks.length - 1]
    if (last.length && (last.length + paras.length > maxParas || chars + chunkChars > maxChars)) { chunks.push([...paras]); chars = chunkChars } else { last.push(...paras); chars += chunkChars }
  }
  for (const unit of units) {
    const total = unit.reduce((sum, para) => sum + size(para), 0)
    if (unit.length <= maxParas && total <= maxChars) { push(unit, total); continue }
    for (const para of unit) push([para], size(para))
  }
  return chunks.filter(chunk => chunk.length).map((chunk, index) => partBox(part, index ? `${title}（续）` : title, chunk, teacher))
}

/** 答案行：五个一行。 */
function answerLines(items: { no: number; answer: string }[]): LecturePara[] {
  const heads = items.map(item => `${item.no}.\u00a0${item.answer}`) // 题号和答案不断开
  return Array.from({ length: Math.ceil(heads.length / 5) }, (_, i) => [run(heads.slice(i * 5, i * 5 + 5).join('\u3000\u3000'), ['b'])])
}

function wordMarks(item: PaperVocabularyItem): HandoutRun[] {
  const marks: string[] = []
  if (item.newSense) marks.push('熟词生义')
  if (item.categories.includes('cloze') || item.categories.includes('grammar')) marks.push('考点词')
  return marks.length ? [run(`\u2002${marks.join('·')}`, ['b'])] : []
}

const PART_LABEL = Object.fromEntries(HANDOUT_PARTS.map(part => [part.key, part.label])) as Record<HandoutPartKey, string>

/** 答案行 + 解析框。解析每题一个单位（题号答案加重起头），拆框只在题与题之间；没有预制解析时退回题目自带的解析。 */
function answerBlocks(items: LectureGroupSource['items'], detail: QuestionGroupDetail, source: LectureGroupSource | null): HandoutBlock[] {
  if (!items.length) return []
  const units: LecturePara[][] = items.map((item) => {
    if (item.paras.length > 1) return item.paras
    const question = (detail.questions ?? []).find(entry => Number(entry.questionNo) === item.no)
    const fallback = String(question?.explanation ?? '').trim()
    return [item.paras[0] ?? [run(`${item.no}. ${item.answer}`, ['b'])], ...(fallback ? [[run(fallback)]] : [])]
  })
  // 没有解析（多数旧卷）就不出只有答案的解析框；答案行标 solo，老师版也印。
  const analysed = !!source?.items.some(item => item.paras.length > 1) || units.some(unit => unit.length > 1)
  const blocks: HandoutBlock[] = [{ ...textBlock([run('答案：', ['b']), ...answerLines(items).flatMap((line, i) => (i ? [run('\u3000\u3000'), ...line] : line))], 'answers'), ...(analysed ? {} : { solo: true }) }]
  if (analysed) blocks.push(...unitBoxes('analysis', PART_LABEL.analysis, units, true))
  return blocks
}

/** 一组题在讲评里的全部块（按清单的项打标记；默认关的两项不在这里生成）。 */
function lectureGroupBlocks(card: { id: string; groupType: string; section: string }, detail: QuestionGroupDetail, paperId: string, source: LectureGroupSource | null, words: PaperVocabularyItem[], short: string): HandoutBlock[] {
  const snap = groupSnap(detail)
  const sectionName = SECTION_NAMES[card.groupType] ?? card.section
  const groupTitle = snap.title.map(item => item.t).join('')
  // 小标题：认得卷面位置就用站内显示名（「阅读 A」「听力第二节」），后面带真的篇章标题；认不得退到题型名。
  const slotLabel = groupSlotLabel(detail)
  const heading = slotLabel ? (realGroupTitle(detail) ? `${slotLabel} · ${groupTitle}` : slotLabel) : groupTitle === sectionName ? sectionName : `${sectionName} · ${groupTitle}`
  const blocks: HandoutBlock[] = [
    { id: newHandoutBlockId(), type: 'heading', level: 2, text: [run(heading)] },
    { id: newHandoutBlockId(), type: 'res', kind: 'group', ref: { ids: [card.id], paperId, hash: handoutSnapHash(snap) }, snap, part: 'original' },
  ]
  if (source?.guide.length) blocks.push(...partBoxes('guide', PART_LABEL.guide, source.guide))
  if (source?.sentences.length) blocks.push(...partBoxes('sentences', PART_LABEL.sentences, source.sentences))
  const materials = source?.materials ?? []
  // 长对话和独白（每段材料两道题以上）按材料排：原题（只带这段的几道）→ 听力原文 → 译文 → 答案 → 解析，老师讲一段不用来回翻。
  // 短对话一段一题，照旧整组排（规划 12-19 第二轮 4）。
  if (materials.length && materials.every(material => material.nos.length >= 2)) {
    blocks.splice(1, 1)
    const items = source?.items ?? []
    for (const material of materials) {
      const nos = new Set(material.nos)
      const part = groupSnap(detail, nos)
      const snapPart = { ...part, title: [run(material.label)] }
      blocks.push({ id: newHandoutBlockId(), type: 'res', kind: 'group', ref: { ids: [card.id], paperId, facets: material.nos.map(String), hash: handoutSnapHash(snapPart) }, snap: snapPart, part: 'original' })
      // 段标题已经在紧挨着的原题块标题上，框里不再印一遍（第一节一个框装几段的才要）。
      blocks.push(...unitBoxes('listening', PART_LABEL.listening, [material.transcript.slice(1)], true))
      if (material.translation.length) blocks.push(...partBoxes('translation', '译文', material.translation, true))
      blocks.push(...answerBlocks(items.filter(item => nos.has(item.no)), detail, source))
    }
  } else {
    if (materials.length) {
      blocks.push(...unitBoxes('listening', PART_LABEL.listening, materials.map(material => material.transcript), true))
      const zh = materials.filter(material => material.translation.length)
      if (zh.length) blocks.push(...unitBoxes('translation', '译文', zh.map(material => material.translation), true))
    } else if (source?.listening.length) blocks.push(...partBoxes('listening', PART_LABEL.listening, source.listening, true))
    if (source?.writing.length) blocks.push(...partBoxes('writing', PART_LABEL.writing, source.writing))
    // 答案：讲评里有的用讲评的（和答案页同一份），没有就用题目自带的。
    const items = source?.items.length
      ? source.items
      : (detail.questions ?? []).map(question => ({ no: Number(question.questionNo) || 0, answer: String(question.answer ?? '').trim(), paras: [] as LecturePara[] }))
          .filter(item => item.answer)
    if (card.groupType !== 'writing') blocks.push(...answerBlocks(items, detail, source))
  }
  const own = words.filter(item => item.example?.groupId === card.id).slice(0, 30)
  if (own.length) {
    const plain = wordsSnap(own, PART_LABEL.words, short)
    // 指纹按不带「熟词生义 / 考点词」标的快照算：和「换成新版」重拼的生词块同一口径，不会一打开就显示有新版。
    const hash = handoutSnapHash(plain)
    const wordSnap = { ...plain, body: plain.body.map((para, index) => ({ ...para, t: [...para.t, ...wordMarks(own[index])] })) }
    blocks.push({ id: newHandoutBlockId(), type: 'res', kind: 'words', ref: { ids: own.map(item => item.entryId).filter(id => /^[A-Za-z0-9._:-]{1,160}$/.test(id)), paperId, hash }, snap: wordSnap, part: 'words' })
  }
  return blocks
}

/**
 * 讲评初稿：每组题 小标题 + 原题 + 导读 + 长难句 + 听力原文 / 写作范文 + 答案 + 解析 + 本篇生词，
 * 每块打上清单的项。默认关的同考点补练、全文翻译第一次打开时才生成（lectureExtraBlocks）。
 * 讲评内容一次请求整卷拿到；题组按卷面顺序几组一起取，onProgress 报进度。
 */
export async function lectureRecipe(paper: { paperId: string; title: string; groups: { id: string; groupType: string; section: string; passageTitle?: string; title?: string }[] }, onProgress?: (done: number, total: number) => void): Promise<HandoutRecipe> {
  const short = paperShortName(paper.paperId, paper.title)
  const total = paper.groups.length + 1
  const [source, vocabulary] = await Promise.all([
    fetchLectureSource(paper.paperId),
    fetchPaperVocabulary(paper.paperId, null, new AbortController().signal).catch(() => null),
  ])
  const words = (vocabulary?.items ?? []).filter(item => item.defaultSelected && !item.functionWord && !item.stray && wordGloss(item))
  let done = 1
  onProgress?.(done, total)
  const details = await Promise.all(paper.groups.map(card => fetchQuestionGroupDetail(card.id).then((detail) => {
    done += 1
    onProgress?.(done, total)
    return detail
  })))
  const blocks: HandoutBlock[] = [
    { id: newHandoutBlockId(), type: 'heading', level: 1, text: [run(`${short} 讲评`)] },
    textBlock([]),
  ]
  // 按卷面题号排（听力最前、写作最后）：题组列表的顺序不可靠（规划 12-19 第二轮 1）；没有题号的放最后，同号保持原顺序。
  const firstNo = (detail: QuestionGroupDetail) => Math.min(...(detail.questions ?? []).map(question => Number(question.questionNo)).filter(no => Number.isFinite(no) && no > 0))
  const order = paper.groups.map((card, index) => ({ card, detail: details[index], index, no: firstNo(details[index]) }))
    .sort((x, y) => (x.no - y.no) || (x.index - y.index))
  for (const { card, detail } of order) {
    blocks.push(...lectureGroupBlocks(card, detail, paper.paperId, source?.groups[card.id] ?? null, words, short))
  }
  const has = new Set<HandoutPartKey>(blocks.map(block => block.part).filter((part): part is HandoutPartKey => !!part))
  const groups = Object.values(source?.groups ?? {})
  if (groups.some(group => group.translation.length)) has.add('translation')
  if (groups.some(group => group.facets.length)) has.add('drill')
  const pending = HANDOUT_PARTS.filter(part => !part.on && has.has(part.key)).map(part => part.key)
  return {
    schemaVersion: 1, tool: 'handout', title: `${short} 讲评`.slice(0, 80), theme: 'mist',
    page: {
      ...HANDOUT_PAGE_DEFAULTS, answers: false,
      contents: { paperId: paper.paperId, has: [...has], off: HANDOUT_PARTS.filter(part => !part.on).map(part => part.key), answersAt: 'inline', ...(pending.length ? { pending } : {}) },
    },
    blocks, floats: [],
  }
}

/**
 * 加一道站内的题（资源面板插题组）带一串：按清单当前的开关，把这道题的答案、解析、导读、生词等一起带进来
 * （和讲评初稿同一套块；关着的项照样生成、收起）。讲义还没有清单时，带进来的项就成了它的清单。
 */
export async function buildGroupBundle(groupId: string, contents: HandoutContents | undefined): Promise<{ blocks: HandoutBlock[]; has: HandoutPartKey[] }> {
  const detail = await fetchQuestionGroupDetail(groupId)
  const paperId = detail.canonicalPaperId
  if (!paperId) {
    const snap = groupSnap(detail)
    return { blocks: [{ id: '', type: 'res', kind: 'group', ref: { ids: [groupId], hash: handoutSnapHash(snap) }, snap, part: 'original' }], has: ['original'] }
  }
  const [source, vocabulary] = await Promise.all([
    fetchLectureSource(paperId),
    fetchPaperVocabulary(paperId, null, new AbortController().signal).catch(() => null),
  ])
  const words = (vocabulary?.items ?? []).filter(item => item.defaultSelected && !item.functionWord && !item.stray && wordGloss(item))
  const group = source?.groups[groupId] ?? null
  const blocks = lectureGroupBlocks({ id: groupId, groupType: detail.groupType, section: detail.section }, detail, paperId, group, words, paperShortName(paperId, detail.paperName || '')).slice(1)
  const translationOn = !!group?.translation.length && !!contents && !contents.off.includes('translation') && !contents.pending?.includes('translation')
  if (translationOn) blocks.splice(1, 0, ...partBoxes('translation', PART_LABEL.translation, group!.translation, true))
  const has = [...new Set(blocks.map(block => block.part).filter((part): part is HandoutPartKey => !!part))]
  return { blocks, has }
}

// ---------- 换（真题块操作带上的「换」） ----------

/**
 * 单句语法填空块：同考点换一批，题数不变；候选不够就少出。换不出来返回 null。
 * exclude：这份讲义里已有的卷（原题出自这些卷的空不要）和已有的空（别的块里用过的也不要）。
 */
export async function swapBlankBlock(block: HandoutResBlock, exclude: { papers: Iterable<string>; ids: Iterable<string> } = { papers: [], ids: [] }): Promise<HandoutResBlock | null> {
  const facets = block.ref.facets?.length ? block.ref.facets : []
  if (!facets.length) return null
  const mine = new Set(block.ref.ids)
  const blocked = new Set([...exclude.ids].filter(id => !mine.has(id)))
  const papers = new Set(exclude.papers)
  const pool = new Map<string, GrammarBlankItem>()
  for (const facet of facets) {
    const params = new URLSearchParams({ facet, limit: '50' })
    const response = await apiFetch(apiPath(`/api/grammar-single-blank/items?${params}`))
    if (!response.ok) continue
    const { items } = await response.json() as { items: GrammarBlankItem[] }
    for (const item of items) if (mine.has(item.itemId) || (!blocked.has(item.itemId) && !item.sources.some(source => papers.has(source.paperId)))) pool.set(item.itemId, item)
  }
  // 按固定顺序轮着走：从现在这批最后一道的下一道起取，换几次能把这个考点的题都轮一遍再回头（规划验收 12-19）。
  const order = [...pool.keys()]
  const ids = handoutRotatePick(order, block.ref.ids, Math.max(1, block.ref.ids.length))
  if (!ids.length) return null
  const chosen = ids.map(id => pool.get(id)!).filter(Boolean)
  if (!chosen.length) return null
  const made = await buildBlankBlock(chosen)
  return { ...made, id: block.id, snap: { ...made.snap, title: block.snap.title } }
}

// ---------- 例题卡从题库选题（Owner 12-18，第一步：单句语法填空） ----------

/** 例题卡里能改的那几栏：题面（句子加提示词）、解析（答案、考点、理由，同讲评写法）、出处，和引用。 */
export type ExampleFill = { stem: HandoutRun[][]; analysis: HandoutRun[][]; source: HandoutRun[]; ref: HandoutExampleRef }

export async function exampleFromBlank(item: GrammarBlankItem): Promise<ExampleFill> {
  const { items } = await fetchGrammarBlankAnswers([item.itemId])
  const feedback = items.find(entry => entry.itemId === item.itemId)
  return handoutExampleFromBlank({
    itemId: item.itemId, stem: item.stem, facetKey: item.facetKey,
    answers: feedback?.answers ?? [], reason: feedback?.reason ?? '',
    facetLabel: grammarFacetLabel(item.facetKey) ?? '', sourceLine: grammarSourceLine(item.sources),
  })
}

/** 例题卡「换」：同考点换另一道，排除讲义里已有的题（单空块和别的例题卡里的）。没有可换的返回 null。 */
export async function swapExampleItem(ref: HandoutExampleRef, exclude: Iterable<string>): Promise<GrammarBlankItem | null> {
  const blocked = new Set(exclude)
  for (const facet of ref.facets ?? []) {
    const items = await fetchGrammarItemsOfFacet(facet)
    // 固定顺序轮转：当前这道留在顺序里当位置，别处已有的题去掉。
    const order = items.map(item => item.itemId).filter(id => ref.ids.includes(id) || !blocked.has(id))
    const [next] = handoutRotatePick(order, ref.ids, 1)
    if (next) return items.find(item => item.itemId === next) ?? null
  }
  return null
}

// ---------- 例题卡第二步：题组里的小题（阅读、完形；规划 12-19 定） ----------

export type ExampleQuestion = {
  questionId: string; no: number; kind: string; kindLabel: string; preview: string
  stem: HandoutRun[][]; analysis: HandoutRun[][]; source: HandoutRun[]
}
export type ExampleQuestionGroup = { groupId: string; groupType: 'reading' | 'cloze'; title: string; items: ExampleQuestion[] }
type ExampleItemsResponse = { paperId: string; paperName: string; groups: ExampleQuestionGroup[] }

// 一份卷一次（同一页里选题、换题反复用）。
const exampleItemsCache = new Map<string, Promise<ExampleItemsResponse | null>>()
export function fetchExampleItems(paperId: string): Promise<ExampleItemsResponse | null> {
  let hit = exampleItemsCache.get(paperId)
  if (!hit) {
    hit = apiFetch(apiPath(`/api/workshop/example-items?${new URLSearchParams({ paperId })}`))
      .then(response => (response.ok ? response.json() as Promise<ExampleItemsResponse> : null))
      .catch(() => null)
    hit.then((value) => { if (!value) exampleItemsCache.delete(paperId) })
    exampleItemsCache.set(paperId, hit)
  }
  return hit
}

export function exampleFromQuestion(paperId: string, group: ExampleQuestionGroup, item: ExampleQuestion, from?: { anchor?: string; origin?: string }): ExampleFill {
  return {
    stem: item.stem, analysis: item.analysis, source: item.source,
    ref: {
      kind: 'question', ids: [item.questionId], paperId, groupId: group.groupId, groupType: group.groupType, facets: [item.kind],
      anchor: from?.anchor ?? group.groupId, origin: from?.origin ?? item.questionId,
    },
  }
}

/**
 * 题组小题例题卡的「换」：同题型、同考查类型、别的篇章里的题。候选篇章是第一次选的那组（anchor）的相似篇章（同题型），
 * 顺序固定，按 handoutRotatePick 轮着走。exclude 是讲义里别处已有的小题。没有可换的返回 null。
 */
export async function swapQuestionExample(
  ref: Extract<HandoutExampleRef, { kind: 'question' }>,
  exclude: { ids: Iterable<string>; groups: Iterable<string> },
): Promise<ExampleFill | null> {
  const anchor = ref.anchor ?? ref.groupId
  const origin = ref.origin ?? ref.ids[0]
  const kind = ref.facets?.[0]
  const { fetchSimilarPassages } = await import('../../services/similarQuestions')
  const similar = await fetchSimilarPassages(anchor, 6).then(response => response.results).catch(() => [])
  // 第一次选的那道打头，后面是相似篇章（同题型）里同考查类型的题，再后面是同一份卷里同题型的别的篇章；
  // 讲义里别处已有的题和篇章不出。
  const places: { paperId: string; groupId: string }[] = [{ paperId: ref.paperId, groupId: anchor }]
  for (const result of similar) if (result.paperId && result.groupId !== anchor) places.push({ paperId: result.paperId, groupId: result.groupId })
  const home = await fetchExampleItems(ref.paperId)
  for (const group of home?.groups ?? []) if (group.groupType === ref.groupType && !places.some(place => place.groupId === group.groupId)) places.push({ paperId: ref.paperId, groupId: group.groupId })
  // 相似篇章取不到时（没有相似索引的库），退到题库列表里别的卷同题型的篇章，最多再看 4 份卷。
  if (!similar.length) {
    const { fetchQuestionGroups } = await import('../../services/questionGroups')
    const cards = await fetchQuestionGroups().catch(() => [])
    const others: string[] = []
    for (const card of cards) {
      const paperId = card.canonicalPaperId
      if (!paperId || paperId === ref.paperId || card.groupType !== ref.groupType) continue
      if (!others.includes(paperId)) { if (others.length >= 4) continue; others.push(paperId) }
      if (!places.some(place => place.groupId === card.id)) places.push({ paperId, groupId: card.id })
    }
  }
  const blockedIds = new Set(exclude.ids)
  const blockedGroups = new Set(exclude.groups)
  const pool = new Map<string, { paperId: string; group: ExampleQuestionGroup; item: ExampleQuestion }>()
  for (const place of places) {
    if (place.groupId !== anchor && blockedGroups.has(place.groupId)) continue
    const got = await fetchExampleItems(place.paperId)
    const group = got?.groups.find(entry => entry.groupId === place.groupId)
    if (!group || group.groupType !== ref.groupType) continue
    for (const item of group.items) {
      const mine = ref.ids.includes(item.questionId) || item.questionId === origin
      if (!mine && (group.groupId === anchor || (kind && item.kind !== kind) || blockedIds.has(item.questionId))) continue
      pool.set(item.questionId, { paperId: place.paperId, group, item })
    }
  }
  const order = [...new Set([...ref.ids.filter(id => !pool.has(id)), ...pool.keys()])]
  const [next] = handoutRotatePick(order, ref.ids, 1)
  const hit = next ? pool.get(next) : null
  return hit ? exampleFromQuestion(hit.paperId, hit.group, hit.item, { anchor, origin }) : null
}

/** 单句语法填空块「做成例题卡」：块里的每道题按原顺序取回来。取不全返回 null。 */
export async function blankItemsOf(block: HandoutResBlock): Promise<GrammarBlankItem[] | null> {
  const byId = new Map<string, GrammarBlankItem>()
  for (const facet of block.ref.facets ?? []) for (const item of await fetchGrammarItemsOfFacet(facet)) byId.set(item.itemId, item)
  const items = block.ref.ids.map(id => byId.get(id)).filter((item): item is GrammarBlankItem => !!item)
  return items.length === block.ref.ids.length ? items : null
}

/** 题组块「换」的候选：相似篇章接口给的同题型候选（硬池就是同题型）。exclude 是已经看过的，换一批用。 */
export async function swapGroupCandidates(groupId: string, exclude: string[] = []) {
  const { fetchSimilarPassages } = await import('../../services/similarQuestions')
  const response = await fetchSimilarPassages(groupId, 6, undefined, exclude)
  return { results: response.results, notice: response.notice, engine: response.engine ?? 'rules' }
}

/** 同考点补练这一页取几道：每个考点三道，不取本卷自己的空。 */
const DRILL_PER_FACET = 3

async function drillItems(facet: string, paperId: string): Promise<GrammarBlankItem[]> {
  const params = new URLSearchParams({ facet, limit: '50' })
  const response = await apiFetch(apiPath(`/api/grammar-single-blank/items?${params}`))
  if (!response.ok) return []
  const { items } = await response.json() as { items: GrammarBlankItem[] }
  return items.filter(item => !item.sources.some(source => source.paperId === paperId)).slice(0, DRILL_PER_FACET)
}

/**
 * 默认关的两项第一次打开时生成的块，和「放在哪块后面」：
 * 全文翻译放在这组原题后面（只印老师版）；同考点补练放在语法填空那组的解析后面（每个考点一块，答案进答案页）。
 */
export async function lectureExtraBlocks(part: 'translation' | 'drill', paperId: string, blocks: { id: string; part?: HandoutPartKey; ref?: { ids: string[] } }[]): Promise<{ afterId: string | null; blocks: HandoutBlock[] }[]> {
  const source = await fetchLectureSource(paperId)
  if (!source) return []
  const out: { afterId: string | null; blocks: HandoutBlock[] }[] = []
  blocks.forEach((block, index) => {
    if (block.part !== 'original' || !block.ref) return
    const group = source.groups[block.ref.ids[0]]
    if (!group) return
    if (part === 'translation' && group.translation.length) {
      out.push({ afterId: block.id, blocks: partBoxes('translation', PART_LABEL.translation, group.translation, true) })
    }
    if (part === 'drill' && group.facets.length) {
      // 这组的解析块（没有就答案行，再没有就原题）后面。
      let after = block.id
      for (let i = index + 1; i < blocks.length && blocks[i].part !== 'original'; i += 1) {
        if (blocks[i].part === 'analysis' || blocks[i].part === 'answers') after = blocks[i].id
      }
      out.push({ afterId: after, blocks: group.facets.map(facet => ({ id: '', facet }) as unknown as HandoutBlock) })
    }
  })
  if (part === 'drill') {
    for (const entry of out) {
      const made: HandoutBlock[] = []
      for (const placeholder of entry.blocks as unknown as { facet: string }[]) {
        const items = await drillItems(placeholder.facet, paperId).catch(() => [])
        if (!items.length) continue
        const block = await buildBlankBlock(items)
        const label = grammarFacetLabel(placeholder.facet) || '同考点'
        made.push({ ...block, id: newHandoutBlockId(), snap: { ...block.snap, title: [run(`同考点补练 · ${label}`)] }, part: 'drill' })
      }
      entry.blocks = made
    }
  }
  return out.filter(entry => entry.blocks.length)
}

const SECTION_NAMES: Record<string, string> = {
  reading: '阅读理解', seven_choices: '七选五', cloze: '完形填空', grammar_cloze: '语法填空', writing: '写作', listening: '听力',
}
