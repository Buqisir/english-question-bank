// The data rules of the import (lib-paper-qa.mjs) over papers that are already published (BUB-679).
// Reads the published version directories only: the sealed source evidence, the paper asset, the
// answer key and the lecture files. Never calls the site and never writes next to a paper.
// Products (PDF text, PDF layout) and recordings are not read; the web walk and the import check those.
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { brotliCompressSync } from 'node:zlib'
import { repeatedPageTops } from '../../shared/paper-qa/dataText.mjs'
import { unbalancedQuotesByParagraph } from '../../shared/paper-qa/goldenText.mjs'
import { effectiveParagraphJoins } from '../../server/paper-import/paragraphJoinReview.mjs'
import { absentQuoteClicks, judgeLecture, lectureItems } from '../../shared/paper-qa/lecturePanel.mjs'
import { paragraphNumberFindings } from '../../shared/paper-qa/paragraphNumbers.mjs'
import { readScopeExclusions, publishedGroups } from '../../server/paper-dictionary/otterPublications.mjs'
import { reportTexts, vocabGaps } from '../../server/paper-dictionary/vocabGaps.mjs'
import { mergeLineWrappedAnalysis } from '../../shared/listening-sentences/lineWraps.mjs'
import { passageTables } from '../../server/paper-dictionary/vocabReport.mjs'
import { lineWrapRows } from './detect-line-wrap-splits.mjs'
import { overwrittenLines } from './lib-line-restore.mjs'
import { missingEssays } from './lib-essay-absence.mjs'
import { SOURCE_REFERENCE_ANSWER_ROLES } from '../../server/paper-import/sourceReferenceWritingRules.mjs'
import { dataQaIssues, issueKey, referenceTextIssues, storedTextIssues } from './lib-paper-qa.mjs'
import { missingUnderlines } from './lib-source-marks.mjs'
import { strayUnderlines } from './lib-stray-underline.mjs'

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const optional = file => existsSync(file) ? readJson(file) : null

export function latestVersionDir(root, paperId) {
  const versions = path.join(root, paperId, 'versions')
  if (!existsSync(versions)) return null
  const latest = readdirSync(versions).filter(name => /^v\d+$/u.test(name)).sort((a, b) => b.slice(1) - a.slice(1))[0]
  return latest ? path.join(versions, latest) : null
}

// Sealed files carry digests for names; the schema stands at the very start of each JSON.
function evidenceFiles(dir) {
  const files = new Map()
  if (!existsSync(dir)) return files
  const head = Buffer.alloc(200)
  for (const name of readdirSync(dir).filter(file => file.endsWith('.bin'))) {
    const fd = openSync(path.join(dir, name), 'r')
    const size = readSync(fd, head, 0, head.length, 0)
    closeSync(fd)
    const schema = /^\s*\{\s*"schemaVersion"\s*:\s*"([a-z0-9-]+?)-v\d+"/u.exec(head.toString('utf8', 0, size))?.[1]
    if (schema) files.set(schema, path.join(dir, name))
  }
  return files
}

/** The published paper in the shape the import rules read, plus what this copy cannot tell. */
export function readPublishedPaper(dir) {
  const files = evidenceFiles(path.join(dir, 'source-evidence'))
  const read = schema => files.has(schema) ? readJson(files.get(schema)) : null
  const unchecked = []
  const source = read('nck1-source-materialization')
  if (!source) return null
  const materialization = structuredClone(source)
  // The review was validated when the paper was sealed; here its corrections are only put in place.
  const review = read('source-text-review') ?? read('spelling-only')
  if (!review) unchecked.push('文字更正（没有校对记录，按原稿查）')
  for (const target of review?.targets ?? []) {
    if (!target.corrections.length) continue
    const keys = target.jsonPointer.slice(1).split('/')
    const last = keys.pop()
    keys.reduce((node, key) => node?.[key], materialization)[last] = [...target.corrections].sort((a, b) => b.start - a.start)
      .reduce((text, { start, before, after }) => text.slice(0, start) + after + text.slice(start + before.length), target.before)
  }
  // Scripts were also edited against the recording: the published one is what readers see.
  const lecture = optional(path.join(dir, 'analyses/listening-analysis-v1.json'))
  const scripts = new Map(Object.values(lecture?.materials ?? {}).map(material => [material.segmentId, material.transcript]))
  const segments = materialization.listening?.transcript ?? []
  const heard = []
  for (const [index, segment] of segments.entries()) {
    const sealed = source.listening.transcript[index].text
    if (scripts.get(segment.segmentId)) segment.text = scripts.get(segment.segmentId)
    heard.push({ segmentId: segment.segmentId, text: segment.text, ...(sealed === segment.text ? {} : { sealed }) })
  }
  if (segments.length && !scripts.size) unchecked.push('听力原文的后期更正（没有听力解析文件，按校对稿查）')
  const answers = optional(path.join(dir, 'answer-key.json'))?.answers ?? {}
  materialization.answers = (materialization.answers ?? []).map(answer => typeof answers[answer.questionId]?.answer === 'string'
    ? { ...answer, value: answers[answer.questionId].answer } : answer)
  const playback = optional(path.join(dir, 'listening/playback-ui-v1.json'))
  if (segments.length && !playback) unchecked.push('X2 听力字数（没有切分时间）')
  const evidence = read('nck1-ocr-source-evidence')
  const confirmation = read('nck1-ocr-source-confirmation')
  if (!evidence || !confirmation) unchecked.push('S2 折行拆段、O1/O2 行错位（没有识别版面）')
  if (!confirmation) unchecked.push('X4 页边标记（没有识别稿）')
  const sourceReferences = optional(path.join(dir, 'source-references-v1.json'))
  if (source.groups?.some(({ writingTask }) => writingTask) && (!sourceReferences || !confirmation)) unchecked.push(sourceReferences ? 'E5 漏收的范文（没有识别稿）' : 'E5 漏收的范文、E6 没出处的范文（没有答案资料）')
  const analysisDir = path.join(dir, 'analyses')
  const analyses = Object.fromEntries((existsSync(analysisDir) ? readdirSync(analysisDir) : []).filter(name => /-analysis-v\d+\.json$/u.test(name))
    .map(name => [name.replace(/-analysis-v\d+\.json$/u, ''), readJson(path.join(analysisDir, name))]))
  return { source, materialization, review, sourceReferences, evidence, confirmation, analyses, unchecked, heard,
    asset: optional(path.join(dir, 'paper-asset.json')),
    paragraphJoins: effectiveParagraphJoins(source, read('paragraph-join-review')?.joins ?? [], confirmation), writingGivens: read('writing-givens-review')?.groups ?? [],
    listeningSegments: playback?.segments ?? [] }
}

const letters = text => String(text ?? '').replace(/[^A-Za-z]/gu, '').toLowerCase()

// An answer book often prints the questions again; the story to be continued is no essay (2020 浙江 7 月).
// With one writing task, its section number says nothing: the old papers print 短文改错 as 第一节 and the essay as 第二节.
function essayPages(confirmation, source, tasks) {
  const answers = new Set(source.documents.filter(({ role }) => SOURCE_REFERENCE_ANSWER_ROLES.includes(role)).map(({ documentId }) => documentId))
  const items = page => page.orderedItems ?? []
  const documents = confirmation.documents ?? []
  const asked = letters(documents.filter(({ documentId }) => !answers.has(documentId)).flatMap(({ pages }) => pages.flatMap(items)).map(({ text }) => text).join(''))
  const reprint = ({ text }) => letters(text).length >= 20 && asked.includes(letters(text))
  return { ...confirmation, documents: documents.filter(({ documentId }) => answers.has(documentId)).map(document => ({ ...document,
    pages: document.pages.map(page => ({ ...page, orderedItems: items(page).filter(item => !reprint(item))
      .map(item => tasks === 1 ? { ...item, text: item.text?.replace(/第[一二]节/u, '') } : item) })) })) }
}

// E5 (BUB-679): the import has stopped on this since BUB-691; papers sealed before it are looked over here, by the same test.
// Only a stretch of English the answer book prints counts: a book that prints no essay is no fault.
// E6: the task holds an essay the source references know nothing of, so nobody can say where it was printed.
function unstoredEssayIssues({ source, sourceReferences, confirmation }) {
  if (!sourceReferences) return []
  const NAMES = { application: '应用文', continuation: '读后续写' }
  const stored = new Map((source.groups ?? []).map(group => [group.groupId, group.writingTask?.officialModelAnswer?.trim()]))
  // An essay we wrote ourselves does not make up for the printed one.
  const groups = sourceReferences.groups.map(group => ({ ...group, essays: { ...group.essays, entries: group.essays.entries.filter(({ provenance }) => provenance !== 'unofficial') } }))
  const sourceless = groups.filter(({ groupId, essays }) => stored.get(groupId) && !essays.entries.length).map(({ groupId, taskType }) => {
    const excerpt = stored.get(groupId)
    return { key: issueKey({ ruleId: 'E6.essay-without-source', excerpt: `${taskType}:${excerpt}` }), ruleId: 'E6.essay-without-source', level: 'fail', excerpt,
      message: `${NAMES[taskType] ?? '写作'}存着范文，答案资料里却没有它的出处；对原页补上出处，原页没印的不能当官方范文留着，先报指导线程` }
  })
  return !confirmation ? sourceless : [...sourceless, ...missingEssays({ groups, review: [] }, essayPages(confirmation, source, groups.length), source)
    .filter(({ taskType, page }) => page && !stored.get(groups.find(group => group.taskType === taskType).groupId))
    .map(({ taskType, page, text }) => ({ key: issueKey({ ruleId: 'E5.printed-essay-not-stored', excerpt: `${taskType}:${text}` }), ruleId: 'E5.printed-essay-not-stored', level: 'fail', excerpt: text,
      message: `${NAMES[taskType]}没有收进范文，答案卷第 ${page} 页起印着成段英文；对原页，是范文就补收` }))]
}

// The texts the vocabulary report is judged on, read as the dictionary index reads them (BUB-634).
const VOCAB_ROOT = path.resolve(import.meta.dirname, '../..')
let vocabJudged = null
function vocabGapsOf(paperId, dir) {
  vocabJudged ??= { passages: passageTables(VOCAB_ROOT), excluded: readScopeExclusions(VOCAB_ROOT) }
  const canonical = path.join(dir, 'canonical')
  const number = name => Number(/^canonical-paper-publication-v(\d+)\.json$/u.exec(name)?.[1] ?? 0)
  const manifest = (existsSync(canonical) ? readdirSync(canonical) : []).filter(number).sort((a, b) => number(b) - number(a))[0]
  const asset = optional(path.join(dir, 'paper-asset.json'))
  if (!manifest || !asset?.content?.blocks) return { unread: '没有发布记录' }
  const groups = publishedGroups({ paperId, title: '', asset, groupIds: asset.content.blocks.filter(({ type }) => type === 'group').map(({ groupId }) => groupId), baseDir: dir, publicationDigest: readJson(path.join(canonical, manifest)).publicationDigest })
  const analysis = optional(path.join(dir, 'analyses', 'listening-analysis-v1.json'))
  const texts = reportTexts({ paperId, groups, listeningAnalysis: analysis?.paperId === paperId ? mergeLineWrappedAnalysis(analysis) : null })
  return Object.keys(texts).length ? { gaps: vocabGaps({ paperId, texts, ...vocabJudged }) } : { unread: '没有要判的正文' }
}

/**
 * A finding with `doubt` waits for settleWords: the production server has no full dictionary to ask.
 * `ignoreJoins`: judge the paper as it came in, before anybody joined its paragraphs (grading S1 and S2).
 * `scripts`: give back the listening transcripts as well, with the text of the sealed source where the published one differs.
 */
export function scanPaper(dir, { words, ignoreJoins = false, scripts = false } = {}) {
  const paper = readPublishedPaper(dir)
  if (!paper) return { issues: [], unchecked: ['全部（没有封存的源稿）'] }
  const { source, materialization, evidence, confirmation, asset } = paper
  const paragraphJoins = ignoreJoins ? [] : paper.paragraphJoins
  const unchecked = [...paper.unchecked]
  const boxes = evidence && confirmation
  const issues = [
    ...dataQaIssues(materialization, { ...(words ? { words } : {}), paragraphJoins, writingGivens: paper.writingGivens, listeningSegments: paper.listeningSegments, listeningAnalysis: paper.analyses.listening,
      sourceReferences: paper.sourceReferences, materialized: source,
      lineWraps: boxes ? lineWrapRows({ materialization: source, evidence, confirmation }, paragraphJoins) : [],
      overwritten: boxes ? overwrittenLines({ evidence, confirmation }) : [], pageMarks: repeatedPageTops(confirmation), underlines: strayUnderlines(source, confirmation), unlined: missingUnderlines(source, confirmation) }),
    ...storedTextIssues(materialization),
  ]
  issues.push(...unstoredEssayIssues(paper))
  issues.push(...referenceTextIssues({ sourceReferences: paper.sourceReferences, materialization: source, spellingReview: paper.review, known: new Set(issues.map(({ key }) => key)) }))
  const content = asset?.content ?? {}
  for (const group of Object.values(content.groups ?? {})) {
    for (const finding of unbalancedQuotesByParagraph((group.passage?.paragraphs ?? []).map(({ text }) => text ?? ''))) issues.push({ ...finding, key: issueKey(finding) })
  }
  const { items, without } = lectureItems({ analyses: paper.analyses, groups: content.groups ?? {}, questions: content.questions ?? {} })
  for (const finding of judgeLecture(absentQuoteClicks(items))) {
    issues.push({ ...finding, key: issueKey(finding), message: finding.excerpt, excerpt: finding.detail.absentQuotes[0] })
  }
  // PN1 is for lectures being written: a published reading note may keep the number it was checked with.
  for (const finding of paragraphNumberFindings({ analyses: paper.analyses, groups: content.groups, questions: content.questions })) {
    if (finding.ruleId.startsWith('PN2')) issues.push({ ...finding, key: issueKey(finding), message: `${finding.no ? `第 ${finding.no} 题：` : ''}${finding.message}` })
  }
  if (without.length) unchecked.push(`D7 解析引文（${without.length} 组没有解析）`)
  return { unchecked, ...(scripts ? { heard: paper.heard } : {}), issues: issues.filter(({ level }) => level !== 'info')
    .map(({ key, ruleId, level, excerpt, message, doubt, at }) => ({ ...(doubt ? { doubt } : {}), ...(at ? { at } : {}), key, ruleId, level, excerpt: String(excerpt ?? '').replace(/\s+/gu, ' ').slice(0, 120), message })) }
}

const readVocab = (paperId, dir) => {
  try { return vocabGapsOf(paperId, dir) } catch (error) { return { unread: String(error.message).slice(0, 160) } }
}

/**
 * Papers from `from` on, until the time or the packed size is used up: one remote command may run a few
 * minutes and return about 24 KB. `next` is where the following command starts, null at the end.
 */
export function scanRange(root, { from = 0, papers = null, budgetMs = Infinity, maxPacked = Infinity, words, ignoreJoins, scripts } = {}) {
  const started = Date.now()
  const ids = papers ?? readdirSync(root).filter(name => name.startsWith('paper-')).sort()
  const reports = []
  let next = from
  for (; next < ids.length; next++) {
    if (next > from && Date.now() - started > budgetMs) break
    const paperId = ids[next]
    const dir = latestVersionDir(root, paperId)
    let report
    try {
      report = dir ? { version: path.basename(dir), ...scanPaper(dir, { words, ignoreJoins, scripts }), vocab: readVocab(paperId, dir) } : { issues: [], unchecked: ['全部（没有发布版本）'] }
    } catch (error) {
      report = { issues: [], unchecked: [`全部（读不了：${String(error.message).slice(0, 160)}）`], failed: true }
    }
    reports.push({ paperId, ...report })
    if (maxPacked === Infinity || brotliCompressSync(JSON.stringify(reports)).length <= maxPacked) continue
    if (reports.length > 1) {
      reports.pop()
      break
    }
    // One paper alone is too large: its findings matter more than its transcripts.
    delete report.heard
    reports[0] = { paperId, ...report, unchecked: [...report.unchecked, ...(scripts ? ['听力原文没取回（太大）'] : [])] }
  }
  return { reports, next: next < ids.length ? next : null, total: ids.length, ms: Date.now() - started, peakMb: Math.round(process.resourceUsage().maxRSS / 1024) }
}
