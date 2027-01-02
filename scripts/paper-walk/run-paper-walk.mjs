#!/usr/bin/env node
// Online walk-through of ONE soft-published (or public) paper, read-only (合格标准文档「怎么跑」).
// Page geometry (walk-page.mjs), the lecture rail (walk-lecture.mjs), golden text and PDF layout on the
// live products, the new three PDFs (check-pack.mjs), listening clip edges with both ASR engines, and
// the answer rules; everything goes into walk-findings.json, the repair list
// (shared/paper-qa/walkFindings.mjs), and summary.md. The screenshots an Agent still has to open are
// listed in look-request.json (look.mjs); walk-report.mjs merges the answer without a second walk.
//
//   node scripts/paper-walk/run-paper-walk.mjs <paperId> <outDir> [--no-listening] [--approved-answer-rules A1.x,...]
//     [--checked-listening FILE] the import's listening-edges/result.json: when recording, cuts and
//                                 transcript online are the ones checked there, its findings are taken over
//     [--line-wrap-source DIR]   local sealed source of the walked revision: adds the hard line wraps
//                                 the detector proves there as S2 rows (BUB-537)
//   env EQB_WALK_BASE, EQB_WALK_USERNAME, EQBANK_AGENT_CLOUD_PASSWORD (walk account, owner role)
//       QUESTION_BANK_LISTENING_ASR_PYTHON (default ~/.local/share/eqbank-listening-asr/bin/python)
//
// Production safety (project rule, 2026-12-07 incident): only this paper's own page, PDFs, listening
// analysis and audio are requested, one at a time with pauses; never the review detail routes.
import { cloudSecret } from '../lib/cloudEnv.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { checkGrammarAnswerCase } from '../../shared/paper-qa/answerKey.mjs'
import { checkGoldenText, checkParagraphSplits, checkStrayQuestionNumbers, unbalancedQuotes } from '../../shared/paper-qa/goldenText.mjs'
import { storedListeningAudio } from '../../server/listening-edges/rule.mjs'
import { judgeListeningEdges, measureHeadSpill, quietCuts, transcriptSentences } from '../../shared/paper-qa/listeningEdges.mjs'
import { checkPdfLayout, parseBboxLayout } from '../../shared/paper-qa/pdfLayout.mjs'
import { PAPER_PDF_EDITIONS } from '../../shared/paperPdfProducts.mjs'
import { NO_LISTENING_EDITIONS } from '../../server/paper-import/pdfProductSet.mjs'
import { listeningWalkPart, openedRevision, paperHasListening } from '../../shared/paper-qa/walkFindings.mjs'
import { lineWrapWalkRows } from '../import-pipeline/detect-line-wrap-splits.mjs'
import { intrusionOf, listeningCheckedBefore, trailingOfCut } from '../import-pipeline/lib-listening-edge-gate.mjs'
import { checkOnlinePack } from './block-pdf.mjs'
import { contactSheet } from './check-pack.mjs'
import { LOOK_REQUEST_FILE, lookRequest } from './look.mjs'
import { writeWalkReport } from './walk-report.mjs'

const here = import.meta.dirname
const repo = path.resolve(here, '../..')
const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const option = (name) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : null }
const [paperId, outArg] = args.filter((arg, i) => !arg.startsWith('--') && !['--approved-answer-rules', '--revision', '--line-wrap-source', '--checked-listening'].includes(args[i - 1]))
if (!paperId || !outArg) {
  console.error('用法：node scripts/paper-walk/run-paper-walk.mjs <paperId> <outDir> [--no-listening] [--approved-answer-rules A1.x,...]')
  process.exit(2)
}
const out = path.resolve(outArg)
const BASE = process.env.EQB_WALK_BASE || 'https://eqbank.cc'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const say = (line) => process.stderr.write(`${line}\n`)
mkdirSync(path.join(out, 'pdf'), { recursive: true })
// An earlier walk's pictures must not answer for this one.
rmSync(path.join(out, LOOK_REQUEST_FILE), { force: true })

let cookie = ''
async function login() {
  // A deploy restarts the server for a minute or two (502/503); a repair round soft-publishes right
  // before the next walk, often while main is deploying. Wait it out, a few slow tries only.
  let response
  for (let attempt = 1; attempt <= 6; attempt += 1) {
    response = await fetch(`${BASE}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: process.env.EQB_WALK_USERNAME || 'agent-cloud', password: cloudSecret('EQBANK_AGENT_CLOUD_PASSWORD') }) })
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
// One entry per WALK_PARTS; a part left out counts as not run.
const parts = []
// Pictures for the Agent: { file (in outDir), kind, what }.
const shots = []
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

say('[1/5] 网页和解析栏（桌面 + 手机）')
const page = spawnSync(process.execPath, [path.join(here, 'walk-page.mjs'), paperId, out], { stdio: ['ignore', 'pipe', 'inherit'], timeout: 15 * 60_000 })
const walk = existsSync(path.join(out, 'walk.json')) ? JSON.parse(readFileSync(path.join(out, 'walk.json'), 'utf8')) : null
const open = existsSync(path.join(out, 'open.json')) ? JSON.parse(readFileSync(path.join(out, 'open.json'), 'utf8')) : null
if (page.status !== 0 || !walk || !open) {
  add('网页', { ruleId: 'W0.page-not-loaded', level: 'fail', excerpt: '整卷页没打开或没拿到试卷数据' })
  for (const part of ['page-desktop', 'page-mobile', 'lecture-desktop', 'lecture-mobile']) parts.push({ part, status: 'failed', reason: '整卷页没打开或没拿到试卷数据' })
} else {
  for (const view of ['desktop', 'mobile']) {
    const source = view === 'desktop' ? '网页' : '手机'
    parts.push(walk[view].questions ? { part: `page-${view}`, status: 'ran' } : { part: `page-${view}`, status: 'failed', reason: '0 道题渲染' })
    if (!walk[view].questions) add(source, { ruleId: 'W0.page-not-loaded', level: 'fail', excerpt: '整卷页没打开（0 道题渲染）' })
    const { lecture } = walk[view]
    if (lecture.error) parts.push({ part: `lecture-${view}`, status: 'failed', reason: lecture.error })
    else if (lecture.empty) parts.push({ part: `lecture-${view}`, status: 'absent', reason: '本卷还没有解析' })
    else parts.push({ part: `lecture-${view}`, status: 'ran', reason: [`点了 ${lecture.clicks} 处`, lecture.without].filter(Boolean).join('；'), ...(lecture.without ? { unchecked: `解析栏${lecture.without}` } : {}) })
    for (const finding of lecture.findings || []) add(view === 'desktop' ? '讲评栏' : '手机讲评栏', finding)
    shots.push(...walk[view].looks.filter(({ error }) => !error), ...(lecture.shots || []))
    for (const { what, error } of walk[view].looks.filter((look) => look.error)) add('截图', { ruleId: 'V1.shot-failed', level: 'candidate', excerpt: `${what} 没截到，没给 Agent 看：${error}` })
    for (const finding of walk[view].findings) add(source, { ...finding, excerpt: finding.q ? `第 ${finding.q} 题` : finding.text ?? finding.tail ?? null })
    for (const bad of walk[view].bad) add(source, { ruleId: 'W0.http-error', level: 'fail', excerpt: bad })
    for (const error of walk[view].cerr) add(source, { ruleId: 'W0.console-error', level: 'candidate', excerpt: error.slice(0, 120) })
  }
  for (const group of walk.desktop.paraGroups || []) for (const finding of checkParagraphSplits(group)) add('网页', finding)
  textRules(readFileSync(path.join(out, 'desktop.txt'), 'utf8'), '网页')
}

if (open) {
  say('[2/5] 四款 PDF：文字规则、版面规则')
  const md5 = new Map()
  const unread = []
  // A paper without listening has no 大字完整版.
  const products = paperHasListening({ audio: open.consumption?.listeningAudio, asset: open.asset }) ? PAPER_PDF_EDITIONS : NO_LISTENING_EDITIONS
  for (const product of products) {
    const file = path.join(out, 'pdf', `${product}.pdf`)
    try {
      await download(`/api/exports/papers/${encodeURIComponent(paperId)}/pdf?edition=${product}&publicationDigest=${encodeURIComponent(open.publicationDigest)}`, file)
    } catch (error) {
      add(product, { ruleId: 'W0.http-error', level: 'fail', excerpt: error.message })
      unread.push(product)
      continue
    }
    const bytes = readFileSync(file)
    if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') { add(product, { ruleId: 'W0.http-error', level: 'fail', excerpt: 'PDF 不是 PDF 文件' }); unread.push(product); continue }
    const digest = createHash('md5').update(bytes).digest('hex')
    md5.set(digest, [...(md5.get(digest) || []), product])
    if (product !== 'largeNoListening') textRules(execFileSync('pdftotext', ['-layout', file, '-'], { maxBuffer: 256 << 20 }).toString('utf8'), product)
    const pages = parseBboxLayout(execFileSync('pdftotext', ['-bbox-layout', file, '-'], { maxBuffer: 256 << 20 }).toString('utf8'))
    for (const finding of checkPdfLayout(pages, { product })) add(product, { ...finding, excerpt: finding.excerpt ?? (finding.page ? `第 ${finding.page} 页` : null) })
  }
  parts.push(unread.length ? { part: 'pdf', status: 'failed', reason: `没取到 ${unread.join('、')}` } : { part: 'pdf', status: 'ran' })
  for (const same of md5.values()) if (same.length > 1) add('PDF', { ruleId: 'P4.identical-products', level: 'fail', excerpt: same.join('、') })

  const got = products.filter((product) => !unread.includes(product))
  if (got.length) {
    contactSheet(path.join(out, 'pdf'), got, path.join(out, 'look-pdf-sheet.png'))
    shots.push({ file: 'look-pdf-sheet.png', kind: 'sheet', what: `${got.length} 款 PDF 总览（大图在 pdf/）` })
  }

  say('[3/5] 新三款 PDF')
  parts.push(await blockPdfs())

  say('[4/5] 答案')
  const answers = new Map()
  for (const entry of Object.values(open.asset?.answerKey?.answers || {})) {
    if (Number.isInteger(entry?.questionNo) && typeof entry.answer === 'string') answers.set(entry.questionNo, entry.answer)
  }
  for (const [id, group] of Object.entries(open.asset?.content?.groups || {})) {
    if (!/grammar/u.test(id)) continue
    const paragraphs = (group?.passage?.paragraphs || []).map((paragraph) => paragraph?.text ?? '')
    for (const finding of checkGrammarAnswerCase({ paragraphs, answers })) add('答案', { ...finding, excerpt: `${finding.questionNo} ${finding.answer}` })
  }
  parts.push(answers.size ? { part: 'answers', status: 'ran' } : { part: 'answers', status: 'failed', reason: '没取到答案' })
}

const listeningPart = open ? listeningWalkPart({ audio: open.consumption?.listeningAudio, asset: open.asset, skipped: flag('--no-listening') }) : null
if (listeningPart) parts.push(listeningPart)
else if (open) {
  // 查的是切点本身：放出来的止点可能放长过（BUB-740），换回存着的，返修也按它挪。
  const audio = storedListeningAudio(open.consumption.listeningAudio)
  const dir = path.join(out, 'listen')
  const clips = path.join(dir, 'clips')
  mkdirSync(clips, { recursive: true })
  say('[5/5] 听力切段开头结尾（两个识别引擎）')
  try {
    await download(`/paper-assets/${encodeURIComponent(paperId)}/versions/${open.version}/analyses/listening-analysis-v1.json`, path.join(dir, 'listening.json'))
    await download(audio.url, path.join(dir, 'playback.mp3'))
    const materials = JSON.parse(readFileSync(path.join(dir, 'listening.json'), 'utf8')).materials || {}
    const checkedFile = option('--checked-listening')
    const before = checkedFile && existsSync(checkedFile) ? listeningCheckedBefore({ checked: JSON.parse(readFileSync(checkedFile, 'utf8')),
      playback: readFileSync(path.join(dir, 'playback.mp3')), segments: audio.segments, materials }) : null
    if (before) {
      for (const { segmentId, startSeconds, endSeconds, ruleId, level, message, detail } of before) if (!playedLater(segmentId, ruleId)) add('听力', { ruleId, level, excerpt: `${segmentId}：${message}`,
        detail: { segmentId, startSeconds, endSeconds, ...(detail ? { measured: detail } : {}) } })
      parts.push({ part: 'listening', status: 'ran', reason: '录音、切点和原文与送审前查过的一样，沿用那次结果' })
    } else {
      judgeListening({ audio, dir, clips, materials })
      parts.push({ part: 'listening', status: 'ran' })
    }
  } catch (error) {
    parts.push({ part: 'listening', status: 'failed', reason: error.message })
    add('听力', { ruleId: 'X0.listening-check-failed', level: 'candidate', excerpt: String(error.message).slice(0, 200) })
  }
}

// 存着的起点漏进了声音、播放时已经从后面放起的段（BUB-770），不再叫返修去挪起点。
function playedLater(segmentId, ruleId) {
  return ruleId.startsWith('L1.') && open.consumption.listeningAudio.segments.some(segment => segment.segmentId === segmentId && segment.storedStartSeconds !== undefined)
}

function judgeListening({ audio, dir, clips, materials }) {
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
    const samples = wavSamples(path.join(clips, `${id}__head.wav`))
    const spill = measureHeadSpill(samples, 16000, 1.0, 1.0 + Math.max(0, gap - 0.1))
    const intrusion = intrusionOf({ samples, start: segment.startSeconds, starts, sentences })
    const tail = wavSamples(path.join(clips, `${id}__tail.wav`))
    const trailing = trailingOfCut({ samples: tail, end: segment.endSeconds, ends: Object.values(first.tailEnd).filter((value) => value !== null) })
    for (const finding of judgeListeningEdges({ sentences, engines: words, spill, intrusion, trailing, quiet: quietCuts({ head: samples, tail }) }).findings) if (!playedLater(id, finding.ruleId)) add('听力', { ...finding, excerpt: `${id}：${finding.message}`,
      // Where repair moves the cut: the segment and its current start/end on the playback track.
      detail: { segmentId: id, startSeconds: segment.startSeconds, endSeconds: segment.endSeconds, ...(finding.detail ? { measured: finding.detail } : {}) } })
  }
}

// No pack, or a disabled one, is 「还没有」, not a check; the done sheet checks it once it is there.
async function blockPdfs() {
  const part = 'block-pdf'
  const dir = path.join(out, 'block-pdf')
  try {
    const { status, reason, problems, warnings } = await checkOnlinePack({ paperId, publicationDigest: open.publicationDigest, dir, getFile: download,
      listening: paperHasListening({ audio: open.consumption?.listeningAudio, asset: open.asset }),
      getJson: async (url) => {
        const response = await fetch(`${BASE}${url}`, { headers: { cookie } })
        if (!response.ok) throw new Error(`新三款 PDF 查不到：HTTP ${response.status}`)
        return response.json()
      } })
    if (status === 'absent') return { part, status, reason }
    for (const text of problems) add('新三款 PDF', { ruleId: 'P20.block-pdf', level: 'fail', excerpt: text })
    for (const text of warnings) add('新三款 PDF', { ruleId: 'P20.block-pdf', level: 'candidate', excerpt: text })
    copyFileSync(path.join(dir, 'sheet.png'), path.join(out, 'look-block-sheet.png'))
    shots.push({ file: 'look-block-sheet.png', kind: 'sheet', what: '新三款 PDF 总览（大图在 block-pdf/，看法见 scripts/paper-walk/check-pack.md 第 2 部分）' })
    return { part, status, reason }
  } catch (error) { return { part, status: 'failed', reason: String(error.message).split('\n')[0] } }
}

function wavSamples(file) {
  const bytes = readFileSync(file)
  const offset = bytes.indexOf('data') + 8
  const samples = new Float32Array((bytes.length - offset) >> 1)
  for (let i = 0; i < samples.length; i += 1) samples[i] = bytes.readInt16LE(offset + 2 * i) / 32768
  return samples
}

const lineWrapSource = option('--line-wrap-source')
if (lineWrapSource) {
  try { rows.push(...lineWrapWalkRows(path.resolve(lineWrapSource))) } catch (error) {
    add('源稿', { ruleId: 'W0.line-wrap-source', level: 'candidate', excerpt: `源稿断行检测没跑成：${error.message}` })
  }
}

const approvedAnswerRules = (option('--approved-answer-rules') || '').split(',').filter(Boolean)
// fast-import passes the revision it soft-published; the report names the one the page opened.
const opened = openedRevision({ open, expected: option('--revision'), parts })
const { revisionId } = opened
const sameVersion = opened.parts === parts
if (sameVersion) writeFileSync(path.join(out, LOOK_REQUEST_FILE), `${JSON.stringify(lookRequest({ paperId, revisionId, shots, read: (file) => readFileSync(path.join(out, file)) }), null, 2)}\n`)
// Findings of another version must not send this paper to repair.
const summary = writeWalkReport(out, { paperId, version: open?.version ?? null, revisionId, rows: sameVersion ? rows : [], parts: opened.parts, approvedAnswerRules })
process.stdout.write(`${JSON.stringify(summary)}\n`)
