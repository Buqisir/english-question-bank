// The invented paper of the repair check, one step earlier: as `prep` leaves it for the import, with the pages
// proofread. No page is drawn or read by an engine; the words of a line are laid out side by side in its box.
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { nck1OcrSourceSetDigest } from '../../../server/paper-import/nck1OcrSourceEvidence.mjs'
import { sha256 } from '../../../shared/paper-canonical/stable.mjs'
import { productPdfBytes } from '../frozen-products-v1/fixture.mjs'
import { whitePng } from './png.mjs'
import { answerPages, page, questionPages } from '../repair-whole-v1/fixture.mjs'

export const PAPER_ID = 'paper-synthetic-import-whole'
export const QUESTIONS = 'question-source-1'
export const ANSWERS = 'official-answers-2'
export const SIZE = { width: 1190, height: 1684 }
const json = value => `${JSON.stringify(value, null, 2)}\n`
const pad = value => String(value).padStart(2, '0')
export const pageKey = (documentId, number) => `${documentId}-p${pad(number)}`

// The lines of the repair check's paper that carry a planted fault, as a clean paper prints them; null leaves one out.
const CLEAN = {
  'A. Alpha.': 'A. Alpha', 'B. Bravo.': 'B. Bravo', 'D. Delta.': 'D. Delta',
  'Neighbours brought seeds, tools and plenty of water.': 'Neighbours brought seeds, tools and plenty of water.',
  'Everyone shared the vegtables at the end of the year.': 'Everyone shared the vegetables at the end of the year.',
  'Many birds return to the quiet lake each spring and they': 'Many birds return to the quiet lake each spring and rest on the water until the sun goes down.',
  'rest on the water until the sun goes down.': null,
  '最佳选项。Scientists tested a simple tool that slowly cleans': 'Scientists tested a simple tool that slowly cleans river water without any power.',
  'river water without any power.': 'The tool costs very little, so villages can afford it.',
  'The tool costs very little,': null, 'so villages can afford it.': null,
  'Children learn to use it inone day.': 'Children learn to use it in one day.',
  'Spring Geese': 'Geese arrive in March and leave before the first snow falls.', 'Autumn Swans': null,
  '听下面5段对话。每段对话仅读两遍。': '听下面5段对话。每段对话仅读一遍。',
}
const clean = line => {
  const text = line.text ?? line
  // A line that is not text alone also stands out of place or is underlined.
  return typeof text === 'string' && Object.hasOwn(CLEAN, text) ? CLEAN[text] : typeof line === 'string' ? line.replace(/^([A-G]\. )A option/u, '$1An option').replace('57.quick ly', '57.quickly').replace('60.Path', '60.path') : line
}
/** The question and answer pages without the faults the repair check plants in them. */
export const cleanQuestions = options => questionPages(options).map(lines => lines.map(clean).filter(line => line !== null))
export const cleanAnswers = options => answerPages(options).map(lines => lines.map(clean))

/** What the proofreaders noted: the headings of the passages, and the answers copied from the answer page. */
export const FLAGS = { titles: [], watermarks: [],
  subtitles: [[5, 'How the Garden Began'], [6, 'Season Birds']].map(([page, text]) => ({ page: `question-source-1-p0${page}`, text })),
  answers: Object.fromEntries(cleanAnswers({ listening: true })[0].flatMap(line => [...[...line.matchAll(/(\d+)-\d+([A-G]+)/gu)].flatMap(([, first, letters]) => [...letters].map((letter, index) => [Number(first) + index, letter])),
    ...[...line.matchAll(/(\d+)\.([A-Za-z]+)/gu)].map(([, number, word]) => [number, word])])) }

/** Blank pages of the right shape, but small: every step draws them again. */
export const sourcePdf = (pages, title) => Buffer.from(productPdfBytes(pages, title).toString().replaceAll('[0 0 595 842]', '[0 0 238 337]'))

const round = value => Number(value.toFixed(6))
/** One page as `ocr-proofread.mjs evidence` records it, and the draft the proofreader leaves. */
function readPage(work, documentId, number, lines) {
  const { engine, confirmed } = page(documentId, number, lines)
  const key = pageKey(documentId, number)
  const words = engine.observations.flatMap(({ text, region }, index) => {
    const parts = text.split(/\s+/u).filter(Boolean)
    const total = parts.reduce((sum, part) => sum + part.length + 1, 0)
    let at = 0
    return parts.map(part => {
      const left = region.x + region.width * at / total
      at += part.length + 1
      return { text: part, conf: 97, line: `1:1:${index + 1}`, box: { left: Math.round(left * SIZE.width), top: Math.round(region.y * SIZE.height),
        width: Math.max(1, Math.floor(region.width * part.length / total * SIZE.width)), height: Math.round(region.height * SIZE.height) } }
    })
  }).map((word, index) => ({ number: index + 1, ...word }))
  const observations = words.map(({ number: word, text, conf, box }) => {
    const id = `${documentId}:page-${number}:word-${word}`
    return { observationId: id, regionId: id, region: { x: round(box.left / SIZE.width), y: round(box.top / SIZE.height), width: round(box.width / SIZE.width), height: round(box.height / SIZE.height) },
      text, confidence: conf / 100, alternatives: [] }
  })
  const imagePath = path.join(work, 'pages', `${key}.png`)
  return { trace: { documentId, page: number, key, imagePath, words, record: { page: number, regions: observations.map(({ regionId, region }) => ({ regionId, kind: 'text', region })), observations,
    readingOrderEdges: observations.slice(1).map((observation, i) => ({ before: observations[i].observationId, after: observation.observationId })) } },
  draft: { documentId, page: number, furniture: [], items: confirmed.orderedItems.map(({ text, sourceEmphasis }, index) => ({ lines: `L${pad(index + 1)}`, text,
    ...(sourceEmphasis ? { emphasis: sourceEmphasis.map(({ start, end, marks }) => ({ text: text.slice(start, end), marks })) } : {}) })) } }
}

/**
 * The work folder at the moment every page is proofread.
 * @param flags what the proofreaders noted: { titles, subtitles, watermarks, answers }
 */
export function writeProofreading({ work, documents, questions, answers, flags }) {
  const write = (file, value) => { mkdirSync(path.dirname(path.join(work, file)), { recursive: true }); writeFileSync(path.join(work, file), value instanceof Buffer ? value : json(value)) }
  const white = whitePng(SIZE)
  const pages = [[QUESTIONS, questions], [ANSWERS, answers]].flatMap(([documentId, list]) => list.map((lines, index) => readPage(work, documentId, index + 1, lines)))
  for (const { trace, draft } of pages) {
    write(`pages/${trace.key}.png`, white)
    write(`drafts/${trace.key}.json`, draft)
  }
  write('trace.json', { schemaVersion: 'ocr-proofread-trace-v2', paperId: PAPER_ID, sourceSetDigest: nck1OcrSourceSetDigest(documents),
    engine: { name: 'tesseract', version: 'synthetic' }, confidenceThreshold: 0.5, pages: pages.map(({ trace }) => trace) })
  write('source-flags/all.json', { pages: pages.map(({ trace }) => trace.key), ...flags })
  return { pages: pages.length, image: sha256(white) }
}
