#!/usr/bin/env node
// The answer pages read by two recognizers (BUB-784): what they agree on goes into the drafts, one worker looks at
// the rows left over, and pages the comparison cannot carry stay with the proofreaders. Off unless `prep` is told.
//
//   dual-answers.mjs check <paperId>     the worker's own check of its answers; writes nothing
//   dual-answers.mjs compare <paperId>   for a paper read both ways: settled rows against the proofreaders' drafts
import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { rasterPdfRegion } from '../../server/paper-canonical/pdfRegionRaster.mjs'
import { accountNames, compareReadings, keyOf, printedAnswers, settledText, wholePageReason } from './lib-dual-reading.mjs'
import { dictionaryWords, openFullDictionary } from './lib-paper-qa.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const run = promisify(execFile)
export const SECOND_READING_PYTHON = () => process.env.EQB_SECOND_READING_PYTHON
  || path.join(os.homedir(), '.local/share/eqbank-second-reading/bin/python')
const SCRIPT = path.join(import.meta.dirname, 'ocr-second-reading.py')
const EVIDENCE_DENSITY = 144
const SECOND_DENSITY = 200
const THIRD_DENSITY = 288
const FULL_PAGE = { x: 0, y: 0, width: 1, height: 1 }
const ROWS_PER_SHEET = 28

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const writeJson = (file, value) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`) }
const folder = work => path.join(work, 'fast/dual-answers')
const pagesFile = work => path.join(folder(work), 'pages.json')
export const answersFile = work => path.join(folder(work), 'answers.json')
export const DUAL_FLAGS = 'dual-answers.json'
const isAnswerPage = page => /^official-answers-/u.test(page.documentId)
const shortKey = key => `${/^official-answers-(\d+)-(p\d+)$/u.exec(key)?.slice(1).join('') ?? key}`

/** `--dual-answers on|check`; null without the flag. */
export function askedDualAnswers(args) {
  const index = args.indexOf('--dual-answers')
  if (index === -1) return null
  if (!['on', 'check'].includes(args[index + 1])) throw new Error('--dual-answers 只收 on（对得上的行不再派小工）或 check（两种都做，只比）')
  return args[index + 1]
}

/** What keeps this machine or paper from the second reading, in Chinese; null when nothing does. */
export function dualAnswersProblem() {
  if (!existsSync(SECOND_READING_PYTHON())) return '没装第二套识别（bash .agents/cloud-import-setup.sh）'
  return openFullDictionary() ? null : '没有整部词典，查不出两套一起认错的词'
}

// Its own process group, so that a timeout also ends the readers it started.
function python(minutes, ...args) {
  return new Promise((resolve, reject) => {
    const child = spawn(SECOND_READING_PYTHON(), ['-I', SCRIPT, ...args], { stdio: ['ignore', 'ignore', 'pipe'], detached: true })
    let error = ''
    const timer = setTimeout(() => {
      try { process.kill(-child.pid, 'SIGKILL') } catch { /* it has just ended */ }
      reject(new Error(`第二套识别 ${minutes} 分钟没做完`))
    }, minutes * 60_000)
    child.on('close', () => clearTimeout(timer))
    child.stderr.setEncoding('utf8').on('data', text => { error += text })
    child.on('error', reject)
    child.on('close', code => (code === 0 ? resolve() : reject(new Error(`第二套识别失败（exit ${code}）：${error.trim().split('\n').slice(-3).join(' ')}`))))
  })
}

async function mapLimit(items, limit, work) {
  const results = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next
      next += 1
      results[index] = await work(items[index])
    }
  }))
  return results
}

async function thirdReading(image) {
  const { stdout } = await run('tesseract', [image, 'stdout', '-l', 'chi_sim+eng', '--psm', '3', 'tsv'],
    { env: { ...process.env, OMP_THREAD_LIMIT: '1' }, maxBuffer: 64 * 1024 * 1024, timeout: 3 * 60_000 })
  const scale = THIRD_DENSITY / EVIDENCE_DENSITY
  return stdout.split('\n').slice(1).map(line => line.split('\t')).filter(cells => cells[0] === '5' && cells[11]?.trim())
    .map(cells => ({ text: cells[11], box: { left: cells[6] / scale, top: cells[7] / scale, width: cells[8] / scale, height: cells[9] / scale } }))
}

// The rows from top to bottom. Rows printed beside one another ("1-5 ABCBA   6-10 CABCC") are one line of the draft
// when the first reading went from one to the next; otherwise the page has columns, and null leaves the order to a person.
export function printedLines(rows) {
  const lines = []
  const place = new Map(rows.map((row, index) => [row, index]))
  for (const row of rows.filter(({ state }) => state !== 'furniture').sort((a, b) => a.box.top + a.box.bottom - b.box.top - b.box.bottom)) {
    const last = lines.at(-1)
    const beside = last?.some(({ box }) => Math.min(box.bottom, row.box.bottom) - Math.max(box.top, row.box.top)
      > Math.min(box.bottom - box.top, row.box.bottom - row.box.top) / 2)
    if (beside) last.push(row)
    else lines.push([row])
  }
  for (const line of lines) {
    line.sort((a, b) => a.box.left - b.box.left)
    if (line.some((row, at) => at > 0 && (place.get(row) !== place.get(line[at - 1]) + 1 || row.box.left < line[at - 1].box.right - 5))) return null
  }
  return lines
}

// A word far taller than the rest may cover print it does not spell: that print has to count as unread.
function ordinaryWords(words) {
  const heights = words.map(({ box }) => box.height).sort((a, b) => a - b)
  return words.filter(({ box }) => box.height <= 2.5 * heights[Math.floor(heights.length / 2)])
}

const WHY = { differs: '两套读得不一样', spaces: '空格不一样', odd: '有少见的符号', range: '题号和字母个数对不上', underlined: '可能画了线',
  blank: '可能是填空', word: '有词典里没有的词' }
const settled = row => row.state === 'agrees' || row.state === 'furniture'

/**
 * Reads the answer pages a second time and compares. Writes fast/dual-answers/pages.json and the pictures of the
 * rows left over; returns { rowPages, wholePages: [{ key, reason }], asked, sheets }.
 */
export async function prepareDualAnswers({ work, pdfs, jobs = Math.max(1, Math.min(4, os.cpus().length)) }) {
  const pages = readJson(path.join(work, 'trace.json')).pages.filter(isAnswerPage)
  const dir = folder(work)
  rmSync(dir, { recursive: true, force: true })
  mkdirSync(path.join(dir, 'pages'), { recursive: true })
  const read = await mapLimit(pages, jobs, async ({ key, documentId, page }) => {
    const draw = (density, file) => {
      writeFileSync(file, rasterPdfRegion({ pdfBytes: pdfs[documentId], page, region: FULL_PAGE, density }).bytes)
      return file
    }
    const large = draw(THIRD_DENSITY, path.join(dir, 'pages', `${key}-large.png`))
    const third = await thirdReading(large)
    rmSync(large)
    return { key, image: draw(SECOND_DENSITY, path.join(dir, 'pages', `${key}.png`)), third }
  })
  const scale = SECOND_DENSITY / EVIDENCE_DENSITY
  writeJson(path.join(dir, 'job.json'), { pages: pages.map(({ words }, index) => ({ key: read[index].key, image: read[index].image, scale,
    words: ordinaryWords(words).map(({ box }) => [box.left, box.top, box.left + box.width, box.top + box.height]) })) })
  await python(5 + pages.length, 'read', path.join(dir, 'job.json'), path.join(dir, 'second.json'))
  const second = readJson(path.join(dir, 'second.json'))
  const site = dictionaryWords()
  const dictionary = { known: openFullDictionary(), common: word => site.has(word) }
  const accounts = accountNames(Object.values(second.pages).flatMap(({ lines }) => lines.map(line => line.text)))
  const result = pages.map(({ key, words }, index) => {
    const seen = second.pages[key]
    const { width, height } = seen
    const compared = compareReadings({ words, second: seen.lines, third: read[index].third, width, height, rules: seen.rules, dictionary, accounts })
    const reason = wholePageReason({ ...compared, ...seen, height }) ?? (printedLines(compared.rows) ? null : '分栏，行序拿不准')
    return { key, height, reason, rows: compared.rows.map(row => ({ id: `${shortKey(key)}-w${row.words[0]}`, ...row })) }
  })
  const kept = result.filter(page => !page.reason)
  const left = kept.flatMap(page => page.rows.filter(row => !settled(row)).map(row => ({ ...row, key: page.key })))
  const { conflicts, answers } = printedAnswers(kept.flatMap(page => page.rows.filter(row => row.state !== 'furniture').map(row => row.text ?? row.second)))
  const doubled = [...new Set(conflicts.map(({ number }) => number))].map(number => ({ number,
    rows: kept.flatMap(page => page.rows.filter(row => String(printedAnswers([row.text ?? row.second]).answers[number] ?? '') !== '').map(row => ({ ...row, key: page.key }))) }))
  const numbers = Object.keys(answers).map(Number)
  const missing = numbers.length ? Array.from({ length: Math.max(...numbers) - Math.min(...numbers) + 1 }, (_, at) => at + Math.min(...numbers))
    .filter(number => answers[number] === undefined) : []
  const pictures = [...new Map([...left, ...doubled.flatMap(({ rows }) => rows)].map(row => [row.id, row])).values()]
  const sheets = []
  for (let at = 0; at < pictures.length; at += ROWS_PER_SHEET) {
    sheets.push({ file: path.join(dir, `rows-${sheets.length + 1}.png`), rows: pictures.slice(at, at + ROWS_PER_SHEET)
      .map(({ id, key, box }) => ({ id, image: path.join(dir, 'pages', `${key}.png`), box: [box.left, box.top, box.right, box.bottom].map(value => Math.round(value * scale)) })) })
  }
  if (sheets.length) {
    writeJson(path.join(dir, 'sheets.json'), { sheets })
    await python(5, 'sheets', path.join(dir, 'sheets.json'))
  }
  writeJson(pagesFile(work), { engine: second.engine, pages: result, missing, doubled: doubled.map(({ number, rows }) => ({ number, rows: rows.map(({ id }) => id) })), sheets: sheets.map(({ file }) => file) })
  return { rowPages: kept.map(({ key }) => key), wholePages: result.filter(page => page.reason).map(({ key, reason }) => ({ key, reason })),
    rows: kept.reduce((sum, page) => sum + page.rows.length, 0), asked: left.length, doubled: doubled.length, sheets: sheets.length }
}

const reading = text => settledText(text, text)

/** The worker for the rows left over: pictures of those rows, the two readings beside them, one file to write. */
export function leftoverWorker({ work, paperId }) {
  const { pages, missing, doubled, sheets } = readJson(pagesFile(work))
  const kept = pages.filter(page => !page.reason)
  const rows = kept.flatMap(page => page.rows).filter(row => !settled(row))
  if (!rows.length && !doubled.length && !missing.length) return null
  const relative = file => path.relative(root, file)
  const output = answersFile(work)
  return { pages: kept.map(({ key }) => key), output, prompt: [
    `在 worktree ${root} 校对答案页里拿不准的行。paperId ${paperId}。两套识别已经读过整页，只剩下面这些行要你看原图定。`,
    ...(sheets.length ? [`看图：${sheets.map(relative).join('、')}（每张是几十行的截图，左边是行号；一张一张看）。`] : []),
    '照图上印的写，不改原卷的拼写和语法错，不润色；灰色的「微信公众号 IAI English」是水印，不写。',
    `只写 ${relative(output)}，格式：`,
    '{"rows":{"2p01-w12":"乙","2p01-w40":{"text":"照图写的整行"},"2p02-w7":{"take":"甲","underline":["画线的词"]},"2p02-w99":{"drop":true}},"answers":{"29":"D"},"flags":[]}',
    '- 每个行号都要写一条。甲或乙整行（含标点）和图上一样就写「甲」「乙」；都不对就写 text，整行写全。',
    '- text 里英文用弯引号 ’ “ ” 和半角标点，中文用全角标点；画线的空写成 `__36__`（没有题号写 `____`）；页脚、水印、污点写 drop。',
    '- 标着「可能画了线」的，真有线就在 underline 里写画线的字；是制表线、批注线就不写。看不清的加 "uncertain":"中文原因"。',
    '- flags：只记这些行里原卷印错的词，写 {"page":"页键","quote":"原词","after":"改后","category":"spelling","reason":"中文"}；没有写 []。',
    ...(doubled.length || missing.length ? [`- answers：${[
      ...doubled.map(({ number, rows: where }) => `第 ${number} 题程序读到两个答案（${where.join('、')}），写答案表里的那个`),
      ...(missing.length ? [`第 ${missing.join('、')} 题程序没读到，这些行里有就抄，没有就到 ${relative(path.join(work, 'pages'))}/ 里 ${kept.map(({ key }) => key).join('、')} 的整页图找；原卷没印就写 null`] : []),
    ].join('；')}。`] : []),
    '', '行号 | 为什么要看 | 读法',
    ...rows.map(row => {
      const [first, second] = [reading(row.text ?? row.first), reading(row.second)]
      return `${row.id} | ${WHY[row.state]} | ${row.text ? `甲：${row.text}` : `甲：${first || '（没读到）'} ‖ 乙：${second || '（没读到）'}`}`
    }),
    '', `自检：PATH="${path.dirname(process.execPath)}:$PATH" node scripts/import-pipeline/dual-answers.mjs check ${paperId}`,
    '不联网，不改别的文件。完成后只回一句：写了几条、哪几条看不清。',
  ].join('\n') }
}

function decided(row, answer) {
  const both = { 甲: row.text ?? reading(row.first), 乙: row.text ?? reading(row.second) }
  const { take, text, drop, underline = [], uncertain } = typeof answer === 'string' ? { take: answer } : answer ?? {}
  if (drop === true) return { drop: true }
  const written = typeof text === 'string' ? text.trim() : both[take]
  if (!written) return { problem: `${row.id} 没写清：要「甲」「乙」、text 或 drop` }
  if (/\n/u.test(written)) return { problem: `${row.id} 的 text 里有换行` }
  if (!Array.isArray(underline)) return { problem: `${row.id} 的 underline 要写成数组` }
  const loose = underline.find(part => typeof part !== 'string' || !part || !written.includes(part))
  if (loose !== undefined) return { problem: `${row.id} 的画线「${loose}」不在这一行里` }
  return { text: written, underline, uncertain }
}

/** What the worker still has to write or put right; empty when every row is settled. */
export function leftoverProblems({ work }) {
  const { pages, missing, doubled } = readJson(pagesFile(work))
  const rows = pages.filter(page => !page.reason).flatMap(page => page.rows).filter(row => !settled(row))
  if (!rows.length && !missing.length && !doubled.length) return []
  if (!existsSync(answersFile(work))) return ['还没有 answers.json']
  const written = readJson(answersFile(work))
  const known = new Set(rows.map(({ id }) => id))
  return [
    ...rows.flatMap(row => (written.rows?.[row.id] === undefined ? [`${row.id} 没写`] : decided(row, written.rows[row.id]).problem ?? [])),
    ...Object.keys(written.rows ?? {}).filter(id => !known.has(id)).map(id => `没有 ${id} 这一行`),
    ...missing.filter(number => written.answers?.[number] === undefined).map(number => `第 ${number} 题的答案没写`),
    ...doubled.filter(({ number }) => !String(written.answers?.[number] ?? '').trim()).map(({ number }) => `第 ${number} 题印了两个答案，要写答案表里的那个`),
    ...(written.flags !== undefined && !Array.isArray(written.flags) ? ['flags 要写成数组'] : []),
  ]
}

const range = numbers => {
  const out = []
  for (const number of [...numbers].sort((a, b) => a - b)) {
    if (out.at(-1)?.[1] === number - 1) out.at(-1)[1] = number
    else out.push([number, number])
  }
  return out.map(([from, to]) => (from === to ? `w${from}` : `w${from}-w${to}`))
}

/** The settled rows and the worker's as page drafts, and the answers printed on them. Throws nothing: check leftoverProblems first. */
export function settleDualAnswers({ work }) {
  const { pages, missing, doubled } = readJson(pagesFile(work))
  const written = existsSync(answersFile(work)) ? readJson(answersFile(work)) : {}
  const kept = pages.filter(page => !page.reason)
  const trace = new Map(readJson(path.join(work, 'trace.json')).pages.map(page => [page.key, page]))
  const texts = []
  for (const page of kept) {
    const furniture = page.rows.filter(({ state }) => state === 'furniture').flatMap(row => row.words)
    const items = []
    for (const line of printedLines(page.rows)) {
      const parts = []
      for (const row of line) {
        const own = row.state === 'agrees' ? { text: row.text, underline: [] } : decided(row, written.rows[row.id])
        const words = row.kept ?? row.words
        furniture.push(...(own.drop ? row.words : row.words.filter(number => !words.includes(number))))
        if (!own.drop) parts.push({ ...own, words })
      }
      if (!parts.length) continue
      const text = parts.map(part => part.text).join(' ')
      texts.push(text)
      const uncertain = parts.map(part => part.uncertain).filter(Boolean).join('；')
      const underline = parts.flatMap(part => part.underline)
      items.push({ words: range(parts.flatMap(part => part.words)).join(','), text,
        ...(underline.length ? { emphasis: underline.map(part => ({ text: part, marks: ['underline'] })) } : {}),
        ...(uncertain ? { uncertain } : {}) })
    }
    const { documentId, page: number, imagePath } = trace.get(page.key)
    writeJson(path.join(work, 'drafts', `${page.key}.json`), { documentId, page: number, image: imagePath, items, furniture: range(furniture) })
  }
  const { answers, conflicts } = printedAnswers(texts)
  for (const number of [...missing, ...doubled.map(entry => entry.number)]) {
    if (written.answers?.[number]) answers[number] = written.answers[number]
  }
  const asked = new Set(doubled.map(({ number }) => number))
  for (const { number } of conflicts) if (!asked.has(number)) delete answers[number]
  writeJson(path.join(work, 'source-flags', DUAL_FLAGS), { pages: kept.map(({ key }) => key), flags: written.flags ?? [], answers,
    titles: [], subtitles: [], notHeadings: [], watermarks: [] })
  return { pages: kept.length, answers: Object.keys(answers).length }
}

/** Settled rows whose wording the proofreaders' drafts do not have, for a paper read both ways. */
export function againstDrafts({ work }) {
  const trace = new Map(readJson(path.join(work, 'trace.json')).pages.map(page => [page.key, page]))
  let compared = 0
  const different = []
  for (const page of readJson(pagesFile(work)).pages.filter(({ reason }) => !reason)) {
    const { items } = readJson(path.join(work, 'drafts', `${page.key}.json`))
    const lines = [...new Set(trace.get(page.key).words.map(word => word.line))]
    const covered = item => {
      const out = new Set()
      for (const [, kind, from, to = from] of `${item.lines ?? ''},${item.words ?? ''}`.matchAll(/([Lw])(\d+)(?:-[Lw]?(\d+))?/gu)) {
        for (const word of trace.get(page.key).words) {
          const at = kind === 'w' ? word.number : lines.indexOf(word.line) + 1
          if (at >= Number(from) && at <= Number(to)) out.add(word.number)
        }
      }
      return out
    }
    const owned = items.map(item => ({ text: item.text ?? '', words: covered(item) }))
    for (const row of page.rows.filter(({ state }) => state === 'agrees')) {
      compared += 1
      const text = owned.filter(({ words }) => row.kept.some(number => words.has(number))).map(item => item.text).join(' ')
      if (!keyOf(text).includes(keyOf(row.text))) different.push({ id: row.id, page: page.key, settled: row.text, draft: text })
    }
  }
  return { compared, different }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, paperId] = process.argv.slice(2)
  if (!['check', 'compare'].includes(command) || !/^paper-[a-z0-9-]+$/u.test(paperId ?? '')) {
    console.error('Usage: dual-answers.mjs check|compare <paperId>')
    process.exit(2)
  }
  const work = path.join(root, 'imports/ocr-proofread', paperId)
  if (command === 'compare') console.log(JSON.stringify(againstDrafts({ work }), null, 2))
  else {
    const problems = leftoverProblems({ work })
    console.log(problems.length ? problems.join('\n') : '齐了')
    if (problems.length) process.exitCode = 1
  }
}
