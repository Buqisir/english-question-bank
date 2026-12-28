// Everything `prep` and the proofreaders leave behind, made with the import's own programs where they need no engine.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { cleanAnswers, cleanQuestions, FLAGS, PAPER_ID, sourcePdf, writeProofreading } from './paper.mjs'
import { writeRecording } from './recording.mjs'

/**
 * @param edit changes the lines of the question pages: (pages) → pages
 * @param editAnswers the same for the answer pages
 * @param flags what the proofreaders noted, where it differs from the clean paper
 */
export function preparePaper(shop, { edit = pages => pages, editAnswers = pages => pages, flags = {} } = {}) {
  const tool = (...args) => execFileSync(process.execPath, args, { cwd: path.join(shop.root, 'scripts/import-pipeline'), env: shop.env, encoding: 'utf8' })
  const questions = edit(cleanQuestions({ listening: true })), answers = editAnswers(cleanAnswers({ listening: true }))
  const source = (name, pages) => { const file = path.join(shop.base, `${name}.pdf`); writeFileSync(file, sourcePdf(pages.length, name)); return file }
  tool('universal-nck1.mjs', 'init', PAPER_ID, '--paper-name', 'Synthetic Import Paper', '--provenance', '合成来源', '--year', '2026', '--month', '10',
    '--source', `question_source=${source('questions', questions)}`, '--source', `official_answers=${source('answers', answers)}`)
  const recording = path.join(shop.base, 'recording.mp3')
  writeRecording(recording)
  tool('universal-nck1.mjs', 'stage-listening-audio', PAPER_ID, '--audio', recording)
  writeProofreading({ work: shop.work, documents: shop.read(`scripts/import-pipeline/papers/${PAPER_ID}/universal-source-manifest.json`).documents, questions, answers, flags: { ...FLAGS, ...flags } })
  tool('ocr-proofread.mjs', 'worksheets', PAPER_ID)
  mkdirSync(shop.fast, { recursive: true })
  writeFileSync(path.join(shop.fast, 'state.json'), JSON.stringify({ paperId: PAPER_ID, steps: {}, background: {}, data: { blindSolve: true } }))
}
