#!/usr/bin/env node
// Online walk-through of ONE soft-published (or public) paper, read-only (合格标准文档「怎么跑」).
// Page geometry (walk-page.mjs), golden text and PDF layout on the live products, listening clip
// edges with both ASR engines, and the answer rules; everything goes into walk-findings.json, the
// repair list (shared/paper-qa/walkFindings.mjs), and summary.md.
//
//   node scripts/paper-walk/run-paper-walk.mjs <paperId> <outDir> [--no-listening] [--approved-answer-rules A1.x,...]
//   env EQB_WALK_BASE, EQB_WALK_USERNAME, EQBANK_AGENT_CLOUD_PASSWORD (walk account, owner role)
//       QUESTION_BANK_LISTENING_ASR_PYTHON (default ~/.local/share/eqbank-listening-asr/bin/python)
//
// Production safety (project rule, 2026-12-07 incident): only this paper's own page, PDFs, listening
// analysis and audio are requested, one at a time with pauses; never the review detail routes.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { checkGrammarAnswerCase } from '../../shared/paper-qa/answerKey.mjs'
import { checkGoldenText, checkParagraphSplits, checkStrayQuestionNumbers, unbalancedQuotes } from '../../shared/paper-qa/goldenText.mjs'
import { judgeListeningEdges, measureHeadSpill, transcriptSentences } from '../../shared/paper-qa/listeningEdges.mjs'
import { checkPdfLayout, parseBboxLayout } from '../../shared/paper-qa/pdfLayout.mjs'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { checkUnknownWords, formIndex } from '../../shared/paper-qa/unknownWords.mjs'
import { checkLetterForDigit, checkUnknownCapitalizedWords } from '../../shared/paper-qa/ocrConfusions.mjs'
import { lookupSearchForms, openPaperDictionary } from '../../server/paper-dictionary/store.mjs'
import { dictionaryWords } from '../import-pipeline/lib-paper-qa.mjs'
import { buildWalkFindings, hardPublishWalkReport, walkFindingsMarkdown } from '../../shared/paper-qa/walkFindings.mjs'

const here = import.meta.dirname
const repo = path.resolve(here, '../..')
const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const option = (name) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : null }
const [paperId, outArg] = args.filter((arg, i) => !arg.startsWith('--') && args[i - 1] !== '--approved-answer-rules')
if (!paperId || !outArg) {
  console.error('用法：node scripts/paper-walk/run-paper-walk.mjs <paperId> <outDir> [--no-listening] [--approved-answer-rules A1.x,...]')
  process.exit(2)
}
const out = path.resolve(outArg)
const BASE = process.env.EQB_WALK_BASE || 'https://eqbank.cc'
const PRODUCTS = ['largeComplete', 'largeNoListening', 'economy8', 'answerOnly']
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const say = (line) => process.stderr.write(`${line}\n`)
mkdirSync(path.join(out, 'pdf'), { recursive: true })

let cookie = ''
async function login() {
  // A deploy restarts the server for a minute or two (502/503); a repair round soft-publishes right
  // before the next walk, often while main is deploying. Wait it out, a few slow tries only.
  let response
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    response = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: process.env.EQB_WALK_USERNAME || 'agent-cloud', password: process.env.EQBANK_AGENT_CLOUD_PASSWORD }) })
    if (![502, 503, 504].includes(response.status) || attempt === 6) break
    say(`登录 HTTP ${response.status}，站点可能在部署，${attempt * 30} 秒后重试`)
    await sleep(attempt * 30_000)
  }
  if (response.status !== 200) throw new Error(`走查账号登录失败：HTTP ${response.status}`)
  cookie = response.headers.getSetCookie().map((entry) => entry.split(';')[0]).join('; ')
}
async function download(url, file) {
  const response = await fetch(`${BASE}${url}`, { headers: { cookie } })
  if (!response.ok) throw new Error(`下载失败 HTTP ${response.status}：${url}`)
  writeFileSync(file, Buffer.from(await response.arrayBuffer()))
  await sleep(2000)
}

const rows = []
const notes = []
const add = (source, finding) => rows.push({ ruleId: finding.ruleId || finding.rule, level: finding.level, source,
  excerpt: finding.excerpt ?? finding.text ?? finding.message ?? null,
  detail: { ...Object.fromEntries(Object.entries(finding).filter(([key]) => !['rule', 'ruleId', 'level', 'excerpt', 'text', 'message', 'detail'].includes(key))), ...finding.detail } })

function textRules(text, source) {
  for (const finding of [...unbalancedQuotes(text), ...checkStrayQuestionNumbers(text)]) add(source, finding)
  for (const paragraph of text.split(/\n\s*\n/u)) {
    if (/\S/u.test(paragraph)) for (const finding of checkGoldenText(paragraph, { rendered: true, pairQuotes: false })) add(source, finding)
  }
}

await login()

say('[1/4] 网页（桌面 + 手机）')
const page = spawnSync(process.execPath, [path.join(here, 'walk-page.mjs'), paperId, out], { stdio: ['ignore', 'pipe', 'inherit'], timeout: 15 * 60_000 })
const walk = existsSync(path.join(out, 'walk.json')) ? JSON.parse(readFileSync(path.join(out, 'walk.json'), 'utf8')) : null
const open = existsSync(path.join(out, 'open.json')) ? JSON.parse(readFileSync(path.join(out, 'open.json'), 'utf8')) : null
if (page.status !== 0 || !walk || !open) {
  add('网页', { ruleId: 'W0.page-not-loaded', level: 'fail', excerpt: '整卷页没打开或没拿到试卷数据' })
} else {
  for (const view of ['desktop', 'mobile']) {
    const source = view === 'desktop' ? '网页' : '手机'
    if (!walk[view].questions) add(source, { ruleId: 'W0.page-not-loaded', level: 'fail', excerpt: '整卷页没打开（0 道题渲染）' })
    for (const finding of walk[view].findings) add(source, { ...finding, excerpt: finding.q ? `第 ${finding.q} 题` : finding.text ?? finding.tail ?? null })
    for (const bad of walk[view].bad) add(source, { ruleId: 'W0.http-error', level: 'fail', excerpt: bad })
    for (const error of walk[view].cerr) add(source, { ruleId: 'W0.console-error', level: 'candidate', excerpt: error.slice(0, 120) })
  }
  for (const group of walk.desktop.paraGroups || []) for (const finding of checkParagraphSplits(group)) add('网页', finding)
  const pageText = readFileSync(path.join(out, 'desktop.txt'), 'utf8')
  textRules(pageText, '网页')
  for (const finding of checkLetterForDigit(pageText)) add('网页', finding)
  unknownWords(pageText, '网页')
}

// T8 misread words. Only with the full base dictionary: the site words alone flag real words
// (unknownWords.mjs), so without it the check is skipped and the summary says so.
function unknownWords(text, source) {
  const file = option('--dictionary') || process.env.QUESTION_BANK_PAPER_DICTIONARY_PATH
    || path.join(repo, 'data/paper-dictionary/eqb-dictionary.sqlite')
  const dictionary = openPaperDictionary(file)
  if (!dictionary.available) {
    notes.push(`错字检查（T8）未跑：没有底层词典（${dictionary.reason}，${path.relative(repo, file) || file}）`)
    return
  }
  try {
    const site = dictionaryWords()
    const counts = new Map()
    for (const [word] of text.toLowerCase().matchAll(/[a-z]+/gu)) counts.set(word, (counts.get(word) || 0) + 1)
    const isKnown = (word) => site.has(word) || (counts.get(word) || 0) >= 2 || lookupSearchForms(dictionary.db, word).length > 0
    const commonForms = formIndex(site)
    for (const finding of checkUnknownWords(text, { isKnown, commonForms })) add(source, finding)
    for (const finding of checkUnknownCapitalizedWords(text, { isKnown, commonForms })) add(source, finding)
  } finally {
    dictionary.db.close()
  }
}

if (open) {
  say('[2/4] 四款 PDF：文字规则、版面规则')
  const md5 = new Map()
  for (const product of PRODUCTS) {
    const file = path.join(out, 'pdf', `${product}.pdf`)
    try {
      await download(`/api/exports/papers/${encodeURIComponent(paperId)}/pdf?edition=${product}&publicationDigest=${encodeURIComponent(open.publicationDigest)}`, file)
    } catch (error) {
      add(product, { ruleId: 'W0.http-error', level: 'fail', excerpt: error.message })
      continue
    }
    const bytes = readFileSync(file)
    if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') { add(product, { ruleId: 'W0.http-error', level: 'fail', excerpt: 'PDF 不是 PDF 文件' }); continue }
    const digest = createHash('md5').update(bytes).digest('hex')
    md5.set(digest, [...(md5.get(digest) || []), product])
    if (product !== 'largeNoListening') textRules(execFileSync('pdftotext', ['-layout', file, '-'], { maxBuffer: 256 << 20 }).toString('utf8'), product)
    const pages = parseBboxLayout(execFileSync('pdftotext', ['-bbox-layout', file, '-'], { maxBuffer: 256 << 20 }).toString('utf8'))
    for (const finding of checkPdfLayout(pages, { product })) add(product, { ...finding, excerpt: finding.excerpt ?? (finding.page ? `第 ${finding.page} 页` : null) })
  }
  for (const same of md5.values()) if (same.length > 1) add('PDF', { ruleId: 'P4.identical-products', level: 'fail', excerpt: same.join('、') })

  // D1: a reading-type group card whose gist is still its slot key ("cloze", "reading.a"): the
  // import's keyword/gist step did not run (太原二模 2026-12-10). Listening and writing cards carry
  // the slot key on every paper, so they are left out.
  for (const card of open.groupCards || []) {
    const type = String(card.groupType || '')
    if (/^(listening|writing)/u.test(type)) continue
    const summary = String(card.summary ?? '').trim()
    if (!summary || summary === type || /^[a-z][a-z0-9.-]*$/u.test(summary)) {
      add('网页', { ruleId: 'D1.group-summary-placeholder', level: 'fail', excerpt: `${card.title ?? type}：大意是「${summary || '空'}」`,
        detail: { groupId: card.id, groupType: type, summary } })
    }
  }

  say('[3/4] 答案')
  const answers = new Map()
  for (const entry of Object.values(open.asset?.answerKey?.answers || {})) {
    if (Number.isInteger(entry?.questionNo) && typeof entry.answer === 'string') answers.set(entry.questionNo, entry.answer)
  }
  for (const [id, group] of Object.entries(open.asset?.content?.groups || {})) {
    if (!/grammar/u.test(id)) continue
    const paragraphs = (group?.passage?.paragraphs || []).map((paragraph) => paragraph?.text ?? '')
    for (const finding of checkGrammarAnswerCase({ paragraphs, answers })) add('答案', { ...finding, excerpt: `${finding.questionNo} ${finding.answer}` })
  }

}

if (open?.consumption?.listeningAudio?.url && !flag('--no-listening') && open.consumption.listeningAudio.segments?.length) {
  const audio = open.consumption.listeningAudio
  const dir = path.join(out, 'listen')
  const clips = path.join(dir, 'clips')
  mkdirSync(clips, { recursive: true })
  say('[4/4] 听力切段开头结尾（两个识别引擎）')
  try {
    await download(`/paper-assets/${encodeURIComponent(paperId)}/versions/${open.version}/analyses/listening-analysis-v1.json`, path.join(dir, 'listening.json'))
    await download(audio.url, path.join(dir, 'playback.mp3'))
    const materials = JSON.parse(readFileSync(path.join(dir, 'listening.json'), 'utf8')).materials || {}
    for (const segment of audio.segments) {
      for (const [kind, from, seconds] of [['head', segment.startSeconds - 1.0, 9.0], ['tail', segment.endSeconds - 4.0, 5.0]]) {
        execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', Math.max(0, from).toFixed(3), '-t', String(seconds), '-i', path.join(dir, 'playback.mp3'),
          '-ac', '1', '-ar', '16000', '-sample_fmt', 's16', path.join(clips, `${segment.segmentId}__${kind}.wav`)])
      }
    }
    const python = process.env.QUESTION_BANK_LISTENING_ASR_PYTHON || path.join(homedir(), '.local/share/eqbank-listening-asr/bin/python')
    const transcribe = path.join(repo, 'scripts/import-pipeline/transcribe-listening-clips.py')
    const engines = {}
    for (const [name, engine] of [['parakeet', 'parakeet'], ['whisper', 'whisper-turbo']]) {
      const file = path.join(dir, `${name}.json`)
      execFileSync(python, [transcribe, '--engine', engine, clips, file], { stdio: ['ignore', 'ignore', 'pipe'], timeout: 30 * 60_000 })
      engines[name] = JSON.parse(readFileSync(file, 'utf8'))
    }
    for (const segment of audio.segments) {
      const id = segment.segmentId
      if (!materials[id]) { add('听力', { ruleId: 'L3.last-words-not-found', level: 'candidate', excerpt: `${id} 没有原文稿` }); continue }
      const sentences = transcriptSentences(materials[id])
      const words = Object.fromEntries(Object.entries(engines).map(([name, result]) => [name, { head: result[`${id}__head`] || [], tail: result[`${id}__tail`] || [] }]))
      const first = judgeListeningEdges({ sentences, engines: words, spill: null })
      const starts = Object.values(first.firstStart).filter((value) => value !== null)
      const gap = starts.length ? Math.min(...starts) : 3
      const spill = measureHeadSpill(wavSamples(path.join(clips, `${id}__head.wav`)), 16000, 1.0, 1.0 + Math.max(0, gap - 0.1))
      for (const finding of judgeListeningEdges({ sentences, engines: words, spill }).findings) add('听力', { ...finding, excerpt: `${id}：${finding.message}`,
        // Where repair moves the cut: the segment and its current start/end on the playback track.
        detail: { segmentId: id, startSeconds: segment.startSeconds, endSeconds: segment.endSeconds, ...(finding.detail ? { measured: finding.detail } : {}) } })
    }
  } catch (error) {
    add('听力', { ruleId: 'X0.listening-check-failed', level: 'candidate', excerpt: String(error.message).slice(0, 200) })
  }
}

function wavSamples(file) {
  const bytes = readFileSync(file)
  const offset = bytes.indexOf('data') + 8
  const samples = new Float32Array((bytes.length - offset) >> 1)
  for (let i = 0; i < samples.length; i += 1) samples[i] = bytes.readInt16LE(offset + 2 * i) / 32768
  return samples
}

const approvedAnswerRules = (option('--approved-answer-rules') || '').split(',').filter(Boolean)
// fast-import passes the revision it soft-published; the page itself does not always name it.
const revisionId = option('--revision') || open?.reviewRevision || null
const report = buildWalkFindings({ paperId, version: open?.version ?? null, revisionId, rows, approvedAnswerRules, notes })
writeFileSync(path.join(out, 'walk-findings.json'), `${JSON.stringify(report, null, 2)}\n`)
// What D8 agent hard publish takes as { walkReport, walkReportSha256 }.
const walkReport = hardPublishWalkReport(report)
writeFileSync(path.join(out, 'hard-publish-walk-report.json'), `${JSON.stringify({ walkReport, walkReportSha256: digestJson(walkReport) }, null, 2)}\n`)
writeFileSync(path.join(out, 'summary.md'), walkFindingsMarkdown(report))
process.stdout.write(`${JSON.stringify({ paperId, version: report.version, revisionId, clean: report.clean, blockers: report.blockers, layoutFailures: report.layoutFailures, counts: report.counts,
  findings: path.relative(process.cwd(), path.join(out, 'walk-findings.json')), summary: path.relative(process.cwd(), path.join(out, 'summary.md')) })}\n`)
