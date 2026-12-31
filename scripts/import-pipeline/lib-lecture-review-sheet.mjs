// What one reviewer reads of one group (BUB-783): the source, the authoritative answers and every word
// of the lecture. The writer's instructions and the text positions stay out: on the Nankai pilot they
// were most of what a reviewer was pointed at, no finding can be about them, and the merge has already
// checked the positions and quotes by program. The draft itself is never touched.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const WRITERS_ONLY = new Set(['outputContract', 'requestDigest', 'draftPath'])
const BOOKKEEPING = new Set(['schemaVersion', 'textId', 'annotationId', 'sourceAssetVersion'])

function words(value, paperId) {
  if (typeof value === 'string') return paperId ? value.replaceAll(paperId, '') : value
  if (Array.isArray(value)) return value.map(item => words(item, paperId))
  if (!value || typeof value !== 'object') return value
  // An offset pair only says where a quote sits, and the quote is there in words beside it.
  const placed = Number.isInteger(value.start) && Number.isInteger(value.end)
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !BOOKKEEPING.has(key) && !(placed && (key === 'start' || key === 'end')))
    .map(([key, item]) => [words(key, paperId), words(item, paperId)]))
}

export function lectureReviewSheet({ request, lecture, paperId }) {
  const source = Object.fromEntries(Object.entries(request).filter(([key]) => !WRITERS_ONLY.has(key)))
  // File paths carry the paper id and have to stay openable.
  const { pictureFiles, ...rest } = source
  return { ...words(rest, paperId), ...(pictureFiles ? { pictureFiles } : {}), lecture: words(lecture, paperId) }
}

/** Writes the sheet of one group and returns its path. `pick` takes the lecture out of the draft file. */
export function writeLectureReviewSheet({ directory, round, key, request, draft, paperId, pick = document => document }) {
  const file = path.join(directory, `round-${round}-${key}.sheet.json`)
  mkdirSync(directory, { recursive: true })
  writeFileSync(file, `${JSON.stringify(lectureReviewSheet({ request: readJson(request), lecture: pick(readJson(draft)), paperId }), null, 1)}\n`)
  return file
}
