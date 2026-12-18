// 讲义台「站内资源」（BUB-535 第 3 步）：把站内的题组、语法单空题、本卷生词拼成资源块的快照。
// 快照只在插入和「换成新版」时拼一次；块里存原题引用（ids）+ 快照 + 快照指纹，打开讲义时重新拼一份比指纹，
// 不一样就说明原题改过了。运行时不调模型。
import { HANDOUT_PAGE_DEFAULTS, handoutSnapHash, newHandoutBlockId, type HandoutBlock, type HandoutRecipe, type HandoutResBlock, type HandoutResSnap, type HandoutRun } from '../../../../shared/handout/handoutRecipe.mjs'
import { resolveFigureMarker } from '../../../../shared/figures/resolveFigureMarker.mjs'
import { shortPaperTitle } from '../../../../shared/paper-title/shortPaperTitle.mjs'
import { grammarSourceLine } from '../../../../shared/grammar-single-blank/sourceLine.mjs'
import type { QuestionGroupDetail } from '../../domain/questionBank'
import { fetchQuestionGroupDetail } from '../../services/questionGroups'
import { apiFetch, apiPath } from '../../services/httpClient'
import { fetchGrammarBlankAnswers, fetchGrammarItemsOfFacet, type GrammarBlankItem } from '../../services/grammarSingleBlank'
import { fetchPaperVocabulary, type PaperVocabularyItem } from '../../services/paperDictionary'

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

export function groupSnap(detail: QuestionGroupDetail): HandoutResSnap {
  const body: Para[] = []
  const material = (detail.passage?.materialText ?? '').trim()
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
  const questions = detail.questions ?? []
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
    title: [run(detail.passage?.title || detail.passageTitle || detail.title || detail.section || '题组')],
    source: [run(paperShortName(paperId, detail.paperName || detail.source || ''))],
    body,
    answers,
  }
}

export async function buildGroupBlock(groupId: string): Promise<HandoutResBlock> {
  const detail = await fetchQuestionGroupDetail(groupId)
  const snap = groupSnap(detail)
  return { id: '', type: 'res', kind: 'group', ref: { ids: [groupId], ...(detail.canonicalPaperId ? { paperId: detail.canonicalPaperId } : {}), hash: handoutSnapHash(snap) }, snap }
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

export async function buildWordsBlock(paperId: string, paperTitle: string, entryIds: string[], groupId: string | null, title: string): Promise<HandoutResBlock> {
  const vocabulary = await fetchPaperVocabulary(paperId, null, new AbortController().signal)
  const wanted = new Set(entryIds)
  const items = (vocabulary?.items ?? []).filter(item => wanted.has(item.entryId))
  const snap = wordsSnap(items, title, paperShortName(paperId, paperTitle))
  const ids = items.map(item => item.entryId).filter(id => /^[A-Za-z0-9._:-]{1,160}$/.test(id))
  return { id: '', type: 'res', kind: 'words', ref: { ids, paperId, ...(groupId ? { facets: [groupId] } : {}), hash: handoutSnapHash(snap) }, snap }
}

/** 原题现在的快照（查新版用）。拼不出来（下线了、断网）返回 null，不提示。 */
export async function freshSnap(block: HandoutResBlock): Promise<HandoutResBlock | null> {
  try {
    if (block.kind === 'group') return { ...await buildGroupBlock(block.ref.ids[0]), id: block.id }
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
      const made = await buildWordsBlock(block.ref.paperId, paperTitle, block.ref.ids, block.ref.facets?.[0] ?? null, title)
      // 生词块的出处是拼快照时的短名：原样保留，只比较词条本身。
      return { ...made, id: block.id, snap: { ...made.snap, source: block.snap.source }, ref: { ...made.ref, hash: handoutSnapHash({ ...made.snap, source: block.snap.source }) } }
    }
  } catch {
    return null
  }
  return null
}

// ---------- 一键成稿：讲评 ----------

type ReadingAnalysis = { questions?: Record<string, { questionFocus?: string; optionAnalysis?: { label: string; status: string; evidence?: { quote?: string }[] }[] }> }

/** 阅读、七选五的预制解析（卷子切片接口带的 analyses）。取不到就不写解析，只写答案。 */
async function readingAnalysisOf(paperId: string, groupIds: string[]): Promise<ReadingAnalysis | null> {
  try {
    const params = new URLSearchParams({ paperId })
    for (const id of groupIds) params.append('groupId', id)
    const response = await apiFetch(apiPath(`/api/paper-browse/slice?${params}`))
    if (!response.ok) return null
    const { decodePaperBrowseOpen } = await import('../../../../shared/paper-browse/mediaTransport.mjs')
    const { payload } = await decodePaperBrowseOpen(response, { paperId })
    return ((payload as { legacyAnalysis?: Record<string, unknown> }).legacyAnalysis?.['reading-choice-analysis-v1.json'] as ReadingAnalysis | undefined) ?? null
  } catch {
    return null
  }
}

async function grammarReason(paperId: string, questionId: string): Promise<{ answers: string[]; reason: string | null } | null> {
  try {
    const params = new URLSearchParams({ paperId, questionId })
    const response = await apiFetch(apiPath(`/api/grammar-single-blank/by-question?${params}`))
    if (!response.ok) return null
    const { item } = await response.json() as { item: { itemId: string } }
    const { items } = await fetchGrammarBlankAnswers([item.itemId])
    return items[0] ? { answers: items[0].answers, reason: items[0].reason } : null
  } catch {
    return null
  }
}

const textBlock = (text: string, bold = '') => ({
  id: newHandoutBlockId(), type: 'text' as const,
  text: [...(bold ? [{ t: bold, m: ['b' as const] }] : []), ...(text ? [{ t: text }] : [])],
})

/**
 * 讲评初稿：每组题一个小标题 + 原题资源块 + 每题一段能改的解析（预制解析有就写进去，没有只写答案），
 * 最后是本卷生词。答案页照常自动汇在最后。
 */
export async function lectureRecipe(paper: { paperId: string; title: string; groups: { id: string; groupType: string; section: string; passageTitle?: string; title?: string }[] }, onProgress?: (done: number, total: number) => void): Promise<HandoutRecipe> {
  const short = paperShortName(paper.paperId, paper.title)
  const blocks: HandoutBlock[] = [
    { id: newHandoutBlockId(), type: 'heading', level: 1, text: [{ t: `${short} 讲评` }] },
    textBlock(''),
  ]
  const groups = paper.groups.filter(card => card.groupType !== 'listening')
  const reading = await readingAnalysisOf(paper.paperId, groups.filter(card => card.groupType === 'reading').map(card => card.id))
  let done = 0
  for (const card of groups) {
    const detail = await fetchQuestionGroupDetail(card.id)
    const snap = groupSnap(detail)
    const sectionName = SECTION_NAMES[card.groupType] ?? card.section
    const groupTitle = snap.title.map(item => item.t).join('')
    blocks.push({ id: newHandoutBlockId(), type: 'heading', level: 2, text: [{ t: groupTitle === sectionName ? sectionName : `${sectionName} · ${groupTitle}` }] })
    blocks.push({ id: newHandoutBlockId(), type: 'res', kind: 'group', ref: { ids: [card.id], paperId: paper.paperId, hash: handoutSnapHash(snap) }, snap })
    const questions = detail.questions ?? []
    if (card.groupType === 'writing' || !questions.length) {
      blocks.push(textBlock('', '写作思路：'))
    } else {
      // 讲评初稿的答案与解析默认只印在老师版；讲评自己每题都有答案，所以文末答案页默认关（页面设置里能开）。
      blocks.push({ id: newHandoutBlockId(), type: 'box', variant: 'kbox', title: [{ t: '答案与解析' }], body: [[]], style: 'soft', color: 'mint', width: 'full', space: 'normal', teacher: true })
      const lines: { head: string; note: string }[] = []
      for (const question of questions) {
        const no = String(question.questionNo ?? '').trim()
        const answer = String(question.answer ?? '').trim()
        let note = ''
        if (card.groupType === 'reading') {
          const analysis = reading?.questions?.[question.id]
          const correct = analysis?.optionAnalysis?.find(option => option.status === 'correct')
          const quote = correct?.evidence?.[0]?.quote
          note = [analysis?.questionFocus, quote ? `依据：“${quote}”` : ''].filter(Boolean).join(' ')
        } else if (card.groupType === 'grammar_cloze') {
          const found = await grammarReason(paper.paperId, question.id)
          if (found?.reason) note = found.reason
        }
        if (!note) note = String(question.explanation ?? '').trim()
        lines.push({ head: `${no}. ${answer}`, note })
      }
      // 有解析一题一段；一题解析都没有时和答案页一样五个一行（完形 15 题排成 3 行）。
      const body: HandoutRun[][] = lines.some(line => line.note)
        ? lines.map(line => [run(line.head, ['b']), ...(line.note ? [run(`\u2002${line.note}`)] : [])])
        : Array.from({ length: Math.ceil(lines.length / 5) }, (_, i) => [run(lines.slice(i * 5, i * 5 + 5).map(line => line.head).join('\u3000\u3000'), ['b'])])
      const box = blocks[blocks.length - 1]
      if (box.type === 'box') box.body = body.length ? body : [[]]
    }
    done += 1
    onProgress?.(done, groups.length + 1)
  }
  const vocabulary = await fetchPaperVocabulary(paper.paperId, null, new AbortController().signal).catch(() => null)
  const words = (vocabulary?.items ?? []).filter(item => item.defaultSelected && !item.functionWord && wordGloss(item)).slice(0, 40)
  if (words.length) {
    const snap = wordsSnap(words, '本卷生词', short)
    blocks.push({ id: newHandoutBlockId(), type: 'heading', level: 2, text: [{ t: '本卷生词' }], pageBreak: true })
    blocks.push({ id: newHandoutBlockId(), type: 'res', kind: 'words', ref: { ids: words.map(item => item.entryId).filter(id => /^[A-Za-z0-9._:-]{1,160}$/.test(id)), paperId: paper.paperId, hash: handoutSnapHash(snap) }, snap })
  }
  onProgress?.(groups.length + 1, groups.length + 1)
  return { schemaVersion: 1, tool: 'handout', title: `${short} 讲评`.slice(0, 80), theme: 'mist', page: { ...HANDOUT_PAGE_DEFAULTS, answers: false }, blocks, floats: [] }
}

const SECTION_NAMES: Record<string, string> = {
  reading: '阅读理解', seven_choices: '七选五', cloze: '完形填空', grammar_cloze: '语法填空', writing: '写作', listening: '听力',
}
