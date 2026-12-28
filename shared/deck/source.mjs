// 课件的题库数据整理：卷子资产 + 讲评数据 → DeckSource。类型和说明见 source.d.mts。纯函数，不发请求。
import { sha256 } from '../paper-canonical/stable.mjs'
import { normalizeContentText, questionFingerprint } from '../content-fingerprint/fingerprint.mjs'
import { resolveFigureMarker } from '../figures/resolveFigureMarker.mjs'
import { displaysBold } from '../papersurface/sourceMarks.mjs'
// 讲评文字里的段落记号 [[paragraphId]]、[[paragraphId|原文词]]：和讲评册（server/exports/companion-analysis）同一套规则和分句。
import { PARAGRAPH_TOKEN, isTableCell, passagePlace, passageSentences, sentenceOfWords } from '../analysis/readingProse.mjs'
import { figureEvidenceTexts, isFigureEvidence } from '../analysis/figureEvidence.mjs'
import { withJoinedPassage } from '../analysis/joinedPassage.mjs'
import { findQuoteRange, findQuoteRanges } from '../paper-selection/indexText.mjs'
import { isAdverbAnswer } from '../grammar-single-blank/labels.mjs'
import { GRAMMAR_POINT_LABELS, SKILL_LABELS, TRAP_LABELS } from './labels.mjs'
import { deckGroupKind } from './groupKind.mjs'

// 页面请从 ./groupKind.mjs 引 deckGroupKind；这里转出只为兼容。
export { deckGroupKind }

// 讲评文件：阅读 analyses/reading-choice-analysis-v1.json；语法 analyses/grammar-fill-analysis-v1.json，
// 文件名是 v1，内容的 schemaVersion 已是 v2（两版字段相同的部分才用）。
const READING_ANALYSIS_VERSIONS = new Set(['reading-choice-analysis-v1'])
const GRAMMAR_ANALYSIS_VERSIONS = new Set(['grammar-fill-analysis-v1', 'grammar-fill-analysis-v2'])

const hex16 = text => sha256(text).slice('sha256:'.length, 'sha256:'.length + 16)
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = value => (typeof value === 'string' ? value : '')
const clean = value => text(value).replace(/\s+/gu, ' ').trim()

/** 段落 id → 段落。合过的段（ADR-0031）用哪一半的 id 都找得到：讲评可能写在合段之前。 */
function paragraphIndex(paragraphs) {
  return new Map(paragraphs.flatMap(paragraph => [...(paragraph.parts ?? []).map(part => [part.id, paragraph]), [paragraph.id, paragraph]]))
}

/** 依据句在段落里的位置 [start, end)；讲评写的是后半段的 id 时先从后半段找起。找不到是 null。 */
function quoteRange(paragraph, paragraphId, quote) {
  const from = paragraph.parts?.find(part => part.id === paragraphId)?.start ?? 0
  const hit = from > 0 ? findQuoteRange(paragraph.text.slice(from), quote) : null
  return hit ? hit.map(at => at + from) : findQuoteRange(paragraph.text, quote)
}

const isWordChar = char => char !== undefined && /[\p{L}\p{N}]/u.test(char)
/** 引文在原文里的位置 { paragraphId, place, text, start, end }；给了段落 id 只在那一段找，否则取第一处（要整词）。找不到是 null。 */
function placeQuote(paragraphs, byId, paragraphId, value) {
  const quote = clean(value)
  if (!quote) return null
  const given = byId.get(paragraphId)
  for (const paragraph of given ? [given] : paragraphs) {
    const range = given ? quoteRange(paragraph, paragraphId, quote)
      : findQuoteRanges(paragraph.text, quote).find(([start, end]) => !(isWordChar(quote[0]) && isWordChar(paragraph.text[start - 1])) && !(isWordChar(quote.at(-1)) && isWordChar(paragraph.text[end])))
    if (range) return { paragraphId: paragraph.id, place: paragraph.place, text: paragraph.text.slice(...range), start: range[0], end: range[1] }
  }
  return null
}

/** 去掉大小写、标点、空白的差别后，a 里有没有 b。 */
const plainWords = value => ` ${clean(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `
const hasWords = (a, b) => plainWords(b).trim() !== '' && plainWords(a).includes(plainWords(b))

/**
 * 讲评文字（讲解、错项说明、段落大意、语法讲解）里的段落记号换成学生看得懂的位置：
 * [[paragraphId]] → 段落位置（「第 3 段」、分节文章的小标题、「标题」），[[paragraphId|原文词]] 再加「首句 / 末句 / 第 M 句」；
 * 位置和分句都和讲评册一致（shared/analysis/readingProse.mjs）。认不出的段落写「原文」，残留的 [[ ]] 去掉。
 */
export function deckProseResolver(paragraphs) {
  const byId = paragraphIndex(paragraphs)
  return value => {
    const source = clean(value)
    if (!source) return ''
    return source.replace(PARAGRAPH_TOKEN, (_token, id, words) => {
      const paragraph = byId.get(id)
      if (!paragraph?.place) return '原文'
      const place = paragraph.place
      if (words === undefined || isTableCell(id)) return place
      const count = passageSentences(paragraph.text).length
      const index = sentenceOfWords(paragraph.text, words)
      if (count < 2 || index < 0) return place
      const sentence = index === 0 ? '首句' : index === count - 1 ? '末句' : `第 ${index + 1} 句`
      return /段$/u.test(place) ? `${place}${sentence}` : `${place} ${sentence}`
    }).replace(/\[\[|\]\]/gu, '').replace(/\s+/gu, ' ').trim()
  }
}

/** 整段是图表记号（[表:…] / [图:…]）时换成占位文字，和整卷页一样不把记号原样印出来。 */
function figurePlaceholder(value) {
  const hit = resolveFigureMarker(value, [])
  if (!hit) return value
  return /^\[表/u.test(hit.kind === 'placeholder' ? hit.marker : value.trim()) ? '〔表格：见原卷〕' : '〔图：见原卷〕'
}

/**
 * 原卷的划线、加粗：只在调用方给了规范卷投影（canonicalGroup，projectCanonicalConsumerGroup 的阅读组输出）时有。
 * 用它顶层的 paragraph 块（block.nodeId 对资产段落 id），inlines 文字拼起来（空白折叠后）和资产原文完全一样才用，否则当没有标记。
 * 返回 [{ text, underline, bold }]，拼起来等于段落原文。
 */
function markedRuns(paragraph, nodesById) {
  const nodes = nodesById?.get(paragraph.id)
  if (!Array.isArray(nodes) || !nodes.length || nodes.some(node => node?.kind !== 'text' || typeof node.text !== 'string')) return null
  const marked = []
  for (const node of nodes) {
    const marks = Array.isArray(node.marks) ? node.marks : []
    // 划线词只画线不加粗（金样卷），同时带 bold 的按只有下划线算。
    const flags = { underline: marks.includes('underline'), bold: displaysBold(marks) }
    for (const char of node.text) if (!/\s/u.test(char)) marked.push({ char, ...flags })
  }
  // 两边的空白可能不一样（「auditions (试演)」和「auditions(试演)」）：只比字，印的是资产原文；空格两边都划了才划。
  if (marked.map(entry => entry.char).join('') !== paragraph.text.replace(/\s/gu, '') || !marked.some(entry => entry.underline || entry.bold)) return null
  let at = 0
  const chars = Array.from(paragraph.text, char => {
    if (!/\s/u.test(char)) return marked[at++]
    const [before, after] = [marked[at - 1], marked[at]]
    return { char, underline: Boolean(before?.underline && after?.underline), bold: Boolean(before?.bold && after?.bold) }
  })
  const runs = []
  for (const { char, underline, bold } of chars) {
    const last = runs.at(-1)
    if (last && last.underline === underline && last.bold === bold) last.text += char
    else runs.push({ text: char, underline, bold })
  }
  return runs
}

function canonicalNodes(canonicalGroup) {
  const blocks = Array.isArray(canonicalGroup?.blocks) ? canonicalGroup.blocks : []
  return new Map(blocks.filter(block => block?.kind === 'paragraph' && typeof block.nodeId === 'string').map(block => [block.nodeId, block.inlines]))
}

// 图只嵌 PowerPoint 都认的两种格式；一题四张合起来超过这个字符数（base64）就换小图，再不行写「见原卷」。
const FIGURE_TYPES = new Set(['image/png', 'image/jpeg'])
const FIGURE_SET_MAX_CHARS = 900_000

/** 选项是图的题：规范卷里四个选项的图 { id, src, width, height }；不是这种题时为 null，嵌不了图时 src 为 null。 */
function optionFigures(canonicalGroup, questionId) {
  const question = (Array.isArray(canonicalGroup?.questions) ? canonicalGroup.questions : []).find(entry => entry?.questionId === questionId)
  const figures = new Map((question?.options ?? []).filter(option => option?.figure).map(option => [option.label, option.figure]))
  if (!figures.size) return null
  const usable = artifact => FIGURE_TYPES.has(artifact?.mimeType) && text(artifact.encodedBytes) && artifact.pixelWidth > 0 && artifact.pixelHeight > 0
  const list = [...figures]
  // 和整卷页一样先用清晰版。
  const picked = [list.map(([, figure]) => figure.mediaArtifact?.displayVariant), list.map(([, figure]) => figure.mediaArtifact)]
    .find(set => set.every(usable) && set.reduce((sum, artifact) => sum + artifact.encodedBytes.length, 0) <= FIGURE_SET_MAX_CHARS)
  return new Map(list.map(([label, figure], index) => {
    const artifact = picked?.[index]
    return [label, { id: figure.mediaId, src: artifact ? `data:${artifact.mimeType};base64,${artifact.encodedBytes}` : null, width: artifact?.pixelWidth, height: artifact?.pixelHeight }]
  }))
}

const SECTION = /^reading\s+([a-d])$/iu
function groupTitleOf(group, kind) {
  if (kind === 'grammar-fill') return '语法填空'
  const match = SECTION.exec(clean(group.title))
  if (match) return `阅读理解 ${match[1].toUpperCase()} 篇`
  const title = clean(group.title)
  return title && /[一-鿿]/u.test(title) ? title : '阅读理解'
}

function wordCount(paragraphs) {
  return paragraphs.reduce((sum, paragraph) => sum + (paragraph.text.match(/[A-Za-z]+(?:[-'’][A-Za-z]+)*/gu)?.length ?? 0), 0)
}

function readingQuestions(asset, group, paragraphs, analysis, prose, canonicalGroup, unplaced) {
  const byId = paragraphIndex(paragraphs)
  const analyses = isObject(analysis?.questions) ? analysis.questions : {}
  return (group.questionIds ?? []).map(questionId => {
    const question = asset.content.questions[questionId]
    if (!question) return null
    const options = (question.options ?? []).map(option => ({ label: clean(option.label), text: clean(option.text) }))
    const hasFigureOptions = options.some(option => !option.text)
    const figureByLabel = hasFigureOptions ? optionFigures(canonicalGroup, questionId) : null
    const allFigures = options.every(option => !option.text && figureByLabel?.get(option.label)?.src)
    for (const option of options) {
      if (option.text) continue
      const figure = figureByLabel?.get(option.label)
      if (allFigures) option.figure = { src: figure.src, width: figure.width, height: figure.height }
      else option.text = '〔图：见原卷〕'
    }
    const answer = clean(asset.answerKey?.answers?.[questionId]?.answer) || null
    const raw = isObject(analyses[questionId]) ? analyses[questionId] : null
    // 讲评按另一个答案讲的、或卷子没有答案对不了的：讲解不能用，这题只出原题、译文和答案，报出来。
    const taught = clean((Array.isArray(raw?.optionAnalysis) ? raw.optionAnalysis : []).find(entry => entry?.status === 'correct')?.label)
    const usable = !raw || Boolean(answer && (!taught || taught === answer))
    if (!usable) unplaced.push(answer ? `第 ${question.questionNo} 题答案是 ${answer}，讲评按 ${taught} 讲，讲解没放进课件` : `第 ${question.questionNo} 题卷子里没有答案，讲解没放进课件`)
    const a = usable ? raw : null
    const optionAnalysis = Array.isArray(a?.optionAnalysis) ? a.optionAnalysis : []
    for (const option of options) {
      const translated = (Array.isArray(raw?.optionAnalysis) ? raw.optionAnalysis : []).find(entry => entry?.label === option.label)?.optionTranslationZh
      if (typeof translated === 'string' && translated.trim()) option.translationZh = clean(translated)
    }
    const correct = optionAnalysis.find(entry => entry?.status === 'correct')
    const evidenceList = Array.isArray(correct?.evidence) ? correct.evidence : []
    const evidence = [...evidenceList]
      .sort((x, y) => (y?.role === 'primary') - (x?.role === 'primary'))
      .flatMap(entry => {
        const quote = clean(entry?.quote)
        if (!quote || isFigureEvidence(entry)) return []
        const paragraph = byId.get(entry.paragraphId)
        const range = paragraph ? quoteRange(paragraph, entry.paragraphId, quote) : null
        if (!range) unplaced.push(`第 ${question.questionNo} 题依据在原文里找不到：${quote}`)
        return paragraph ? [{ paragraphId: paragraph.id, place: paragraph.place, quote, ...(range ? { start: range[0], end: range[1] } : {}) }] : []
      })
    const figures = figureEvidenceTexts(evidenceList).map(text => `见图：${text}`)
    const traps = optionAnalysis
      .filter(entry => entry?.status && entry.status !== 'correct' && isObject(entry.trap))
      .map(entry => {
        const { trap } = entry
        const words = options.find(option => option.label === entry.label)?.text ?? ''
        // 错因对照：选项说的 ⇄ 原文说的。两边的词要真在选项、原文里，不然连起来念不通，只留讲解。
        const optionSide = [trap.optionHighlight, trap.optionEntity, trap.optionText].map(clean).find(value => value && hasWords(words, value)) ?? null
        const sourceSide = trap.primaryType === 'unsupportedClaim' ? null
          : [trap.sourceHighlight, trap.sourceEntity, trap.sourceText].map(clean).find(value => value && paragraphs.some(paragraph => hasWords(paragraph.text, value))) ?? null
        // 这个错项在原文里的出处：讲评给的错项依据优先，没有再按对照的原文词找。
        const spots = [...(Array.isArray(entry.trapEvidence) ? entry.trapEvidence : []).map(ev => placeQuote(paragraphs, byId, ev?.paragraphId, ev?.quote)),
          placeQuote(paragraphs, byId, null, trap.sourceQuote), placeQuote(paragraphs, byId, null, sourceSide)].filter(Boolean)
        const label = clean(entry.label)
        for (const ev of Array.isArray(entry.trapEvidence) ? entry.trapEvidence : []) {
          if (clean(ev?.quote) && !isFigureEvidence(ev) && !placeQuote(paragraphs, byId, ev.paragraphId, ev.quote)) unplaced.push(`第 ${question.questionNo} 题 ${label} 项的出处在原文里找不到：${clean(ev.quote)}`)
        }
        const spot = spots.find(entry => sourceSide && hasWords(entry.text, sourceSide)) ?? spots[0] ?? null
        return {
          label,
          text: words,
          type: TRAP_LABELS[trap.primaryType] ?? null,
          note: prose(trap.relationNote || trap.explanation),
          key: typeof trap.primaryType === 'string' ? trap.primaryType : null,
          optionSide,
          sourceSide,
          spot,
        }
      })
      .filter(trap => trap.label && trap.note)
    // 正确项和原文的对应说法、题干关键词在原文里的位置（locationParaphrases）。
    const paraphrases = Array.isArray(a?.locationParaphrases) ? a.locationParaphrases.filter(isObject) : []
    const paraphrase = paraphrases.find(entry => entry.sourceRole === 'correctOption')
    const correctSpot = paraphrase ? placeQuote(paragraphs, byId, paraphrase.targetParagraphId, paraphrase.targetText) : null
    if (paraphrase && clean(paraphrase.targetText) && !correctSpot) unplaced.push(`第 ${question.questionNo} 题同义替换的原文找不到：${clean(paraphrase.targetText)}`)
    const answerText = options.find(option => option.label === answer)?.text ?? ''
    const stemEntry = paraphrases.find(entry => entry.sourceRole === 'stem' && hasWords(question.stem, entry.sourceText))
    const stemSpot = stemEntry ? placeQuote(paragraphs, byId, stemEntry.targetParagraphId, stemEntry.targetText) : null
    const skillKey = a?.skill?.primary
    return {
      id: questionId,
      no: question.questionNo,
      stem: clean(question.stem),
      stemZh: prose(raw?.stemTranslationZh) || null,
      skill: SKILL_LABELS[skillKey] ?? null,
      focus: prose(a?.questionFocus) || null,
      options,
      answer,
      evidence,
      ...(figures.length ? { figures } : {}),
      traps,
      correctNote: prose(paraphrase?.note) || null,
      correctRelation: typeof paraphrase?.relationType === 'string' ? paraphrase.relationType : null,
      correctSource: correctSpot && hasWords(answerText, paraphrase.sourceText) ? clean(paraphrase.sourceText) : null,
      correctTarget: correctSpot ? clean(paraphrase.targetText) : null,
      correctSpot,
      stemLocate: stemSpot ? { stemText: clean(stemEntry.sourceText), spot: stemSpot } : null,
      // 选项是图时没有文字可算，用图的编号（文字选项的指纹规则不动）。
      fingerprint: hasFigureOptions
        ? hex16(`deck-figure-question-v1\n${normalizeContentText(question.stem)}\n${options.map(({ label, text: words }) => figureByLabel?.get(label)?.id ?? words).join('\n')}`)
        : questionFingerprint({ family: 'reading', stem: question.stem ?? '', options }),
    }
  }).filter(Boolean)
}

const BLANK_MARK = /\s*_{2,}\s*(\d{1,3})\s*_{2,}\s*/gu

function splitSentences(paragraph) {
  return paragraph.split(/(?<=[.!?]["”’)]?)\s+(?=["“‘(]?[A-Z])/u).map(sentence => sentence.trim()).filter(Boolean)
}

function grammarBlanks(asset, group, paragraphs, analysis, prose) {
  const analysisBlanks = isObject(analysis?.blanks) ? Object.values(analysis.blanks).filter(isObject) : []
  const blankByNo = new Map()
  for (const blankId of group.blankIds ?? []) {
    const blank = asset.content.blanks?.[blankId]
    const question = blank ? asset.content.questions[blank.questionId] : null
    if (!blank || !question) continue
    const a = analysisBlanks.find(entry => entry.blankId === blankId) ?? analysisBlanks.find(entry => entry.blankNo === question.questionNo)
    const answer = clean(asset.answerKey?.answers?.[blank.questionId]?.answer) || clean(a?.answer)
    blankByNo.set(question.questionNo, {
      id: blankId,
      no: question.questionNo,
      hint: clean(blank.prompt) || clean(a?.hint) || null,
      answer,
      note: prose(a?.teachingNote) || null,
      point: isAdverbAnswer(a?.facetKey, answer) ? '副词' : GRAMMAR_POINT_LABELS[a?.facetKey] ?? null,
    })
  }
  const sentences = paragraphs.flatMap(paragraph => splitSentences(paragraph.text))
  const out = []
  for (const [no, blank] of [...blankByNo.entries()].sort((x, y) => x[0] - y[0])) {
    if (!blank.answer) continue
    const sentence = sentences.find(entry => new RegExp(`_{2,}\\s*${no}\\s*_{2,}`, 'u').test(entry))
    if (!sentence) continue
    // 句中别的空填上答案，本空切成前后两半。
    const filled = sentence.replace(BLANK_MARK, (_mark, n) => (Number(n) === no ? ' \u0000 ' : ` ${blankByNo.get(Number(n))?.answer ?? '____'} `))
    const [before, after = ''] = filled.split('\u0000')
    const entry = { ...blank, before: clean(before), after: clean(after) }
    entry.fingerprint = hex16(`deck-blank-v1\n${normalizeContentText(`${entry.before} ____ ${entry.after}`)}\n${normalizeContentText(entry.answer)}`)
    out.push(entry)
  }
  return out
}

function vocabItems(vocabulary, groupId) {
  const items = Array.isArray(vocabulary?.items) ? vocabulary.items : []
  return items
    .filter(item => isObject(item) && !item.stray && item.defaultSelected && item.example?.groupId === groupId && item.gloss?.glossZh)
    .sort((x, y) => (x.position ?? 0) - (y.position ?? 0))
    .map(item => ({
      headword: clean(item.headword),
      gloss: clean(`${item.gloss.pos ?? ''} ${item.gloss.glossZh}`),
      example: clean(item.example?.text) || null,
    }))
    .filter(item => item.headword)
}

/** 同一段的两条说明连成一条。 */
function joinNotes(first, second) {
  if (!first || !second || first === second) return first || second || null
  return /[。！？；]$/u.test(first) ? `${first}${second}` : `${first}；${second}`
}

export function deckSourceFingerprint(source) {
  const body = [
    source.kind,
    ...source.paragraphs.map(paragraph => normalizeContentText(paragraph.text)),
    ...source.questions.map(question => `${question.fingerprint}:${question.answer ?? ''}`),
    ...source.blanks.map(blank => blank.fingerprint),
  ].join('\u001f')
  return hex16(`deck-source-v1\n${body}`)
}

export function deckSourceFromPaper(input) {
  const asset = input?.asset
  const groupId = input?.groupId
  const kind = deckGroupKind(asset, groupId)
  if (!kind) return null
  // 原卷换页断开的段在规范卷里合过，资产里还是两半：和整卷页、讲评册一样先接上（ADR-0031）。
  const joined = withJoinedPassage(asset.content.groups[groupId], input.canonicalBlocks)
  const roles = new Map((input.canonicalGroup?.blocks ?? []).filter(block => block?.role === 'title' || block?.role === 'subtitle').map(block => [block.nodeId, block.role]))
  const group = !roles.size ? joined : { ...joined, passage: { ...joined.passage, paragraphs: joined.passage.paragraphs
    .map(paragraph => (roles.has(paragraph.paragraphId) ? { ...paragraph, role: roles.get(paragraph.paragraphId) } : paragraph)) } }
  const paragraphs = (group.passage?.paragraphs ?? [])
    .map(paragraph => ({
      id: paragraph.paragraphId,
      text: figurePlaceholder(clean(paragraph.text)),
      // 每一半在整理过空白的段落里从哪里开始。
      ...(paragraph.parts ? { parts: paragraph.parts.map(part => ({ id: part.paragraphId, start: clean(`${Array.from(paragraph.text).slice(0, part.start).join('')}|`).length - 1 })) } : {}),
    }))
    .filter(paragraph => paragraph.text)
    // place：和讲评册一样的段落位置（标题、小标题不算段）；算不出时写「原文」。
    .map((paragraph, index) => ({ ...paragraph, no: index + 1, place: passagePlace(group, paragraph.id) || '原文' }))
  // 版本不认识或取不到时当作没有讲评（只出原文、题目、空和答案），不抛错。
  const reading = kind === 'reading' && READING_ANALYSIS_VERSIONS.has(input.readingAnalysis?.schemaVersion) ? input.readingAnalysis : null
  const grammar = kind === 'grammar-fill' && GRAMMAR_ANALYSIS_VERSIONS.has(input.grammarFillAnalysis?.schemaVersion) ? input.grammarFillAnalysis : null
  const prose = deckProseResolver(paragraphs)
  // 讲评和原文、答案对不上的地方：不悄悄丢，交给调用方报出来。
  const unplaced = []
  const questions = kind === 'reading' ? readingQuestions(asset, group, paragraphs, reading, prose, input.canonicalGroup, unplaced) : []
  const blanks = kind === 'grammar-fill' ? grammarBlanks(asset, group, paragraphs, grammar, prose) : []
  const nodesById = kind === 'reading' ? canonicalNodes(input.canonicalGroup) : null
  const groupAnalysis = (reading ?? grammar)?.groups?.[groupId]
  const numbers = kind === 'reading' ? questions.map(question => question.no)
    : (group.questionIds ?? []).map(id => asset.content.questions[id]?.questionNo).filter(Number.isInteger)
  const byId = paragraphIndex(paragraphs)
  const structure = []
  for (const entry of Array.isArray(groupAnalysis?.discourseStructure?.paragraphs) ? groupAnalysis.discourseStructure.paragraphs : []) {
    const row = { paragraph: byId.get(entry?.paragraphId), summary: prose(entry?.summary), function: prose(entry?.function) || null }
    if (!row.summary) continue
    // 讲评里的段落对不上原文时不列这一行（按顺序数的段号可能和讲评册差一段）。
    if (!row.paragraph) { unplaced.push(`篇章结构有一行对不上段落：${row.summary}`); continue }
    const last = structure.at(-1)
    // 讲评写在合段之前时，同一段有两行：并成一行。
    if (last?.paragraph === row.paragraph) {
      last.summary = joinNotes(last.summary, row.summary)
      last.function = joinNotes(last.function, row.function)
    } else structure.push(row)
  }
  const source = {
    paperId: asset.paper.paperId,
    groupId,
    kind,
    paperTitle: clean(input.paperTitle) || clean(asset.paper.title) || '试卷',
    groupTitle: groupTitleOf(group, kind),
    questionRange: { from: Math.min(...numbers), to: Math.max(...numbers) },
    genre: null,
    wordCount: wordCount(paragraphs),
    overview: prose(groupAnalysis?.overview) || null,
    paragraphs: paragraphs.map(paragraph => {
      if (kind === 'grammar-fill') return { id: paragraph.id, no: paragraph.no, place: paragraph.place, text: paragraph.text.replace(BLANK_MARK, (_m, n) => ` ___${n}___ `).replace(/\s+/gu, ' ').trim() }
      const runs = markedRuns(paragraph, nodesById)
      return { id: paragraph.id, no: paragraph.no, place: paragraph.place, text: paragraph.text, ...(runs ? { runs } : {}) }
    }),
    structure: structure.map(({ paragraph, ...row }) => ({ paragraphId: paragraph.id, place: paragraph.place, ...row })),
    questions,
    blanks,
    sentences: Array.isArray(input.sentences) ? input.sentences : [],
    vocab: vocabItems(input.vocabulary, groupId),
    unplaced,
    qrUrl: typeof input.qrUrl === 'string' && /^https:\/\//u.test(input.qrUrl) ? input.qrUrl : null,
  }
  if (!numbers.length) source.questionRange = { from: 0, to: 0 }
  source.fingerprint = deckSourceFingerprint(source)
  return source
}
