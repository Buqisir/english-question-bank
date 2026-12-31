// 听写单从哪来、怎么放（BUB-483）。
//
// 生成：按当前请求能读的那一版卷子（员工能读内部卷，匿名只能读公开卷）取讲评逐句、题目选项、生效答案和连读标注，
// 交给 dict-1；复用听力题本的投影（答案更正、版本校验都在那里）。
// 播放：按保存时的句子 id + 原文在当前那一版里找回句子（卷子返修重发后时间点可能变，句子没变就照样能放），
// 找不回的句子标成不可用；一句都找不回就 409。播放接口只给句号和时间，不给原文、不给答案。
import { boundPublicationPaths } from '../paper-canonical/visibility.mjs'
import { createListeningNotebookProjection } from '../listening-notebook/projection.mjs'
import { buildDictationSheet, DICTATION_COUNT, DICTATION_MODES } from '../../shared/listening-dictation/dict1.mjs'
import { dictationMaterials } from '../../shared/listening-dictation/materials.mjs'
import { readPaperVocabulary } from '../paper-dictionary/paperVocabulary.mjs'
import { withoutPrintedMarks } from '../../shared/listening-sentences/printedQuestionMarks.mjs'
import { dictationError } from '../user-data/listeningDictationStore.mjs'
import { dictationClipIdentity, planDictationAudio } from './audio.mjs'

const playbackPath = 'listening/playback.mp3'
const maxSegments = 10
const maxWords = 200

function invalid(message) {
  return dictationError(400, 'LISTENING_DICTATION_REQUEST_INVALID', message)
}

function sourceUnavailable() {
  return dictationError(404, 'LISTENING_DICTATION_SOURCE_UNAVAILABLE', '找不到可读取的听力材料。')
}

/** 校验并规范化生成请求。 */
export function readDictationInput(input) {
  const sources = input?.sources
  if (!Array.isArray(sources) || !sources.length) throw invalid('请至少选一段听力。')
  let segmentCount = 0
  const seen = new Set()
  const normalized = sources.map(source => {
    const { paperId, segmentIds } = source || {}
    if (typeof paperId !== 'string' || !/^paper-[a-z0-9][a-z0-9._-]{0,127}$/.test(paperId)) throw invalid('试卷编号不对。')
    if (!Array.isArray(segmentIds) || !segmentIds.length) throw invalid('请至少选一段听力。')
    for (const segmentId of segmentIds) {
      if (typeof segmentId !== 'string' || !/^[A-Za-z0-9:._-]{1,80}$/.test(segmentId)) throw invalid('听力段编号不对。')
      const key = `${paperId}\u0000${segmentId}`
      if (seen.has(key)) throw invalid('同一段听力选了两次。')
      seen.add(key)
      segmentCount += 1
    }
    return { paperId, segmentIds: [...segmentIds] }
  })
  if (segmentCount > maxSegments) throw invalid(`一张听写单最多 ${maxSegments} 段听力。`)
  const mode = input.mode ?? 'key'
  if (!Object.hasOwn(DICTATION_MODES, mode)) throw invalid('档位不对。')
  const count = input.count ?? DICTATION_COUNT.default
  if (!Number.isInteger(count) || count < DICTATION_COUNT.min || count > DICTATION_COUNT.max) {
    throw invalid(`句数须在 ${DICTATION_COUNT.min} 到 ${DICTATION_COUNT.max} 之间。`)
  }
  const words = input.words ?? null
  if (words !== null && (!Array.isArray(words) || words.length > maxWords
    || words.some(word => typeof word !== 'string' || !word.trim() || word.length > 40))) throw invalid(`词表最多 ${maxWords} 个词，每个词 40 个字符以内。`)
  const exclude = input.exclude ?? []
  if (!Array.isArray(exclude) || exclude.length > 60 || exclude.some(id => typeof id !== 'string' || id.length > 120)) throw invalid('换掉的句子不对。')
  const hints = input.hints ?? {}
  if (typeof hints !== 'object' || Array.isArray(hints)) throw invalid('难度辅助不对。')
  const title = input.title ?? ''
  if (typeof title !== 'string' || [...title.trim()].length > 60) throw invalid('标题最多 60 个字。')
  return {
    sources: normalized, mode, count, words: words?.map(word => word.trim()) ?? null, exclude,
    hints: { wordCount: hints.wordCount !== false, initial: hints.initial === true }, title: title.trim(),
  }
}

/** 一份卷里「生词」档的默认词表：本卷词汇表里的课标低频词和超纲词（獭獭索引）。拿不到就空表。 */
function defaultNewWords(context, paperId) {
  const otter = context.paperDictionary?.otter
  if (!otter?.available) return []
  try {
    const result = readPaperVocabulary({ context, paperId, otter })
    return (result?.items ?? [])
      .filter(item => item.kind === 'word' && !item.functionWord
        && item.categories?.some(category => category === 'lowFrequency' || category === 'outOfSyllabus'))
      .map(item => item.headword)
  } catch {
    return []
  }
}

/** 读一份卷的听力材料（当前请求能读的那一版）。 */
function readPaper(context, projection, paperId) {
  const listing = projection.listeningSegments(paperId)
  if (!listing) throw sourceUnavailable()
  const byQuestion = new Map()
  const segments = new Map()
  for (const segment of listing.segments) {
    for (const questionId of segment.questionIds) {
      const presented = projection.presentCurrent({ paperId, groupId: segment.groupId, questionId })
      if (presented) byQuestion.set(questionId, presented)
      if (presented?.material && !segments.has(segment.segmentId)) segments.set(segment.segmentId, { segment, presented })
    }
  }
  return { listing, byQuestion, segments }
}

/** 生成（预览和保存共用）：返回听写单和来源说明。 */
export function generateDictation(context, input) {
  const projection = createListeningNotebookProjection(context)
  const materials = []
  const sources = []
  const words = new Set(input.words ?? [])
  for (const { paperId, segmentIds } of input.sources) {
    const { listing, byQuestion, segments } = readPaper(context, projection, paperId)
    const order = listing.segments.map(segment => segment.segmentId)
    const analysis = { materials: {}, questions: {} }
    const questions = {}
    const answers = {}
    for (const segmentId of segmentIds) {
      const found = segments.get(segmentId)
      if (!found) throw dictationError(400, 'LISTENING_DICTATION_SEGMENT_INVALID', '这段听力没有逐句时间，暂时做不成听写单。')
      analysis.materials[segmentId] = found.presented.material
      for (const questionId of found.segment.questionIds) {
        const presented = byQuestion.get(questionId)
        if (!presented) continue
        questions[questionId] = { questionNo: presented.question.questionNo, options: presented.question.options }
        answers[questionId] = presented.question.answer
        if (presented.analysis) analysis.questions[questionId] = presented.analysis
      }
    }
    const marks = context.connectedSpeechStore?.readForPaper?.(paperId)?.segments ?? {}
    materials.push(...dictationMaterials({
      paperId, paperTitle: listing.paperTitle, analysis, questions, answers, marks, segmentIds, segmentOrder: order,
    }))
    if (input.mode === 'words' && input.words === null) for (const word of defaultNewWords(context, paperId)) words.add(word)
    sources.push({ paperId, paperTitle: listing.paperTitle, visibility: listing.visibility, ...listing.publication,
      segments: segmentIds.map(segmentId => ({ segmentId, segmentNo: order.indexOf(segmentId) + 1 })) })
  }
  const sheet = buildDictationSheet({ materials, mode: input.mode, count: input.count, words: [...words], exclude: input.exclude, hints: input.hints })
  return {
    sheet: { ...sheet, sources },
    // 对外二维码只限公开来源（Owner 12-11 同意的方案第 4 条）：有一段是内部卷就只能课堂播放。
    publicReady: sources.every(source => source.visibility === 'public'),
  }
}

export function defaultDictationTitle(sheet) {
  const [first] = sheet.sources
  if (!first) return '听写单'
  const numbers = sheet.sources.flatMap(source => source.segments.map(segment => segment.segmentNo)).filter(Boolean)
  const range = numbers.length ? `第 ${numbers.length > 2 ? `${numbers[0]}–${numbers.at(-1)}` : numbers.join('、')} 段` : ''
  return `${first.paperTitle}${sheet.sources.length > 1 ? ' 等' : ''} ${range} 听写`.trim()
}

/**
 * 播放用的数据：按保存的句子找回当前版的第一遍朗读时间。
 * 返回 { items: [{ no, available }], plan, sources, clipIdentity }；一句都找不回抛 409。
 * publicOnly：扫码用，任何一份来源不是当前可读的公开卷就抛 404。
 */
export function resolveDictationPlayback(context, sheet, { publicOnly = false } = {}) {
  const projection = createListeningNotebookProjection(context)
  const papers = new Map()
  const sentences = []
  const items = []
  for (const item of sheet.items) {
    const { paperId, segmentId, sentenceId } = item.ref
    if (!papers.has(paperId)) {
      let paper = null
      try { paper = readPaper(context, projection, paperId) } catch (error) { if (error.code !== 'LISTENING_DICTATION_SOURCE_UNAVAILABLE') throw error }
      papers.set(paperId, paper)
    }
    const paper = papers.get(paperId)
    // 扫码（匿名）：有一份来源读不到或不是公开卷，整份都不给，不露出其余几句和标题（和不存在同一个 404）。
    if (publicOnly && paper?.listing.visibility !== 'public') throw dictationError(404, 'LISTENING_DICTATION_NOT_FOUND', '找不到这份听写单。')
    const material = paper?.segments.get(segmentId)?.presented.material
    const list = material?.sentences ?? []
    // 以前存的句子可能还带着原文印的题号「[6] …」「… (6)」（BUB-638、BUB-665 起读出时已去掉）。
    let index = list.findIndex(sentence => sentence.id === sentenceId && withoutPrintedMarks(sentence.en) === withoutPrintedMarks(item.text))
    if (index < 0) index = list.findIndex(sentence => sentence.en === item.text)
    if (index < 0) {
      const same = list.filter(sentence => withoutPrintedMarks(sentence.en) === withoutPrintedMarks(item.text))
      if (same.length === 1) index = list.indexOf(same[0])
    }
    const sentence = list[index]
    const pass = sentence?.passes?.[0]
    if (!pass) {
      items.push({ no: item.no, available: false })
      continue
    }
    sentences.push({
      sourceKey: paperId, start: pass.start, end: pass.end,
      previousEnd: list[index - 1]?.passes?.[0]?.end, nextStart: list[index + 1]?.passes?.[0]?.start,
      fitted: sentence.fitted === true,
    })
    items.push({ no: item.no, available: true })
  }
  if (!sentences.length) throw dictationError(409, 'LISTENING_DICTATION_SOURCE_CHANGED', '原卷已更新，这份听写单的句子对不上了，请重新生成。')
  const plan = planDictationAudio(sentences)
  if (!plan) throw dictationError(409, 'LISTENING_DICTATION_SOURCE_CHANGED', '这份听写单的音频暂时剪不出来，请重新生成。')
  const sources = []
  for (const [paperId, paper] of papers) {
    if (!paper || !sentences.some(sentence => sentence.sourceKey === paperId)) continue
    const descriptor = projection.listeningAudio(paperId)
    const { publication } = paper.listing
    if (descriptor?.relativePath !== playbackPath || !/^sha256:[a-f0-9]{64}$/.test(descriptor.sha256)
      || !Number.isSafeInteger(descriptor.byteLength)) throw dictationError(409, 'LISTENING_DICTATION_SOURCE_CHANGED', '这份卷的录音暂时不可用。')
    sources.push({ key: paperId, sha256: descriptor.sha256, byteLength: descriptor.byteLength,
      source: { paperId, ...publication } })
  }
  let timingIndex = 0
  const timed = items.map(item => item.available ? { ...item, ...plan.timings[timingIndex++] } : item)
  return { items: timed, plan, sources, clipIdentity: dictationClipIdentity(plan, sources) }
}

/** 剪音频前把每份录音落到它已封存的那一版文件上（和听力题本分享一样）。 */
export function boundAudioSources(context, sources) {
  return sources.map(({ key, sha256, byteLength, source }) => {
    const { sealed } = boundPublicationPaths(context.paperAssetsDir, source)
    return { key, sha256, byteLength, root: context.paperAssetsDir, path: `${sealed.baseDir}/${playbackPath}` }
  })
}

/** 这份听写单现在能不能给学生扫码：每份来源卷当前都是公开的（卷子后来公开了也算）。 */
export function dictationPublicReady(context, sheet) {
  const projection = createListeningNotebookProjection(context)
  const paperIds = [...new Set(sheet.items.map(item => item.ref.paperId))]
  return paperIds.length > 0 && paperIds.every(paperId => {
    try { return projection.listeningSegments(paperId)?.visibility === 'public' }
    catch { return false }
  })
}
