// Runs the whole repair of one sealed invented paper, offline and without an upload, and reads what it left on disk.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { loadNck1ReviewSource } from '../../../server/import-review/revisionProjection.mjs'
import { classifyFindings, repairFromWalk } from '../../../scripts/import-pipeline/repair-from-walk.mjs'
import { ORIGIN, PAPER_ID, REVISION_ID, sealPaper, standInFreeze, writePaper } from './fixture.mjs'
import { recordingCheckFile } from './listening.mjs'

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const reportOf = findings => ({ schemaVersion: 'walk-findings-v1', paperId: PAPER_ID, revisionId: REVISION_ID,
  findings: findings.map((finding, index) => ({ key: `${finding.ruleId.split('.')[0]}-${index + 1}`, route: 'repair', ...finding })) })
const filesIn = (directory, prefix = '') => readdirSync(path.join(directory, prefix), { withFileTypes: true }).flatMap(entry => {
  const name = path.join(prefix, entry.name)
  return entry.isDirectory() ? filesIn(directory, name) : [name]
}).filter(name => !name.startsWith('signals/'))

export const kindsOf = findings => Object.entries(classifyFindings(reportOf(findings))).filter(([kind, list]) => !['skipped', 'owner'].includes(kind) && list.length).map(([kind]) => kind)
export const everyKind = Object.keys(classifyFindings(reportOf([]))).filter(kind => !['skipped', 'owner'].includes(kind))
/** Which test file runs which kind of repair. */
export const KINDS = {
  written: ['answers', 'headings', 'labels', 'notes', 'options', 'spelling', 'structure', 'text', 'underlines'],
  source: ['answers', 'essays', 'lines', 'spelling', 'strays', 'textTables'],
  pictures: ['figures', 'images', 'pictures', 'promptGivens'],
  listening: ['listening', 'lostReadings', 'newClips', 'spelling', 'spliced', 'tails'],
}

/** What a sealed or repaired paper says, read the way the site reads it. */
export function open(directory) {
  const read = file => readJson(path.join(directory, file))
  const { materialization } = loadNck1ReviewSource(directory)
  const confirmed = () => read('materialization/nck1-ocr-source-confirmation-v1.json').documents.flatMap(document => document.pages.flatMap(page => page.orderedItems))
  const blocks = materialization.groups.flatMap(group => group.blocks)
  const textOf = block => (block.content ?? []).map(({ text }) => text).join('')
  return { directory, read, materialization, blocks, textOf, texts: group => materialization.groups[group].blocks.map(textOf).filter(Boolean),
    itemId: text => confirmed().find(item => item.text === text).itemId, blockId: text => blocks.find(block => textOf(block) === text).blockId,
    media: slotId => materialization.media.find(({ mediaId }) => mediaId === materialization.groups.find(group => group.slotId === slotId).blocks.find(({ kind }) => kind === 'figure').mediaId) }
}

/** A folder for the sealed papers of one test file, and the runs on them. */
export function workshop() {
  const root = mkdtempSync(path.join(tmpdir(), 'repair-whole-'))
  const seen = new Set()
  let runs = 0
  process.env.QUESTION_BANK_IMPORT_OPS_ORIGIN = ORIGIN
  return {
    seen, close: () => rmSync(root, { recursive: true, force: true }),
    /** Writes and seals a paper: from what was captured, or from the bundle an earlier repair left. */
    async seal(name, source, options) {
      const directory = path.join(root, name, 'sealed')
      if (typeof source === 'string') cpSync(source, directory, { recursive: true })
      else { mkdirSync(directory, { recursive: true }); await writePaper(directory, source, options) }
      sealPaper(directory, options)
      return open(directory)
    },
    /**
     * @param heard the texts whose script or clip the round changes: they are compared with the recording again
     * @param ownClip see recordingCheckFile
     * @returns { result, receipt, changed, after, frozen }: the files that differ on disk, the repaired paper, and how PDFs were made: the arguments after the folder, for each time
     */
    async repair(paper, findings, { heard, ownClip, pages, afterRepairs, report = reportOf(findings) } = {}) {
      const work = path.join(root, `run-${runs += 1}`)
      cpSync(paper.directory, path.join(work, 'sealed'), { recursive: true })
      const findingsFile = path.join(work, 'findings.json')
      writeFileSync(findingsFile, JSON.stringify(report))
      const frozen = [], freeze = args => { frozen.push(args.slice(2)); return standInFreeze(pages)(args) }
      const result = await repairFromWalk({ paperId: PAPER_ID, findingsFile, round: 1, work, dryRun: true, freeze, afterRepairs,
        ...(heard ? { recordingCheck: recordingCheckFile(paper.directory, PAPER_ID, heard, ownClip) } : {}) })
      if (!result.ready) return { result, changed: [], left: existsSync(path.join(work, 'ready')) }
      for (const kind of kindsOf(findings)) seen.add(kind)
      const [before, after] = [paper.directory, path.join(result.ready, 'bundle')]
      const bytes = (directory, file) => (existsSync(path.join(directory, file)) ? readFileSync(path.join(directory, file)).toString('base64') : null)
      return { result, receipt: readJson(path.join(result.ready, 'repair-receipt.json')), after: open(after), bundle: after, frozen,
        // The names of a replayed recognition carry the time it was replayed.
        changed: [...new Set([...filesIn(before), ...filesIn(after)])].filter(file => bytes(before, file) !== bytes(after, file) && !file.startsWith('products/'))
          .map(file => file.replace(/listening-review-evidence\/.*-(silence|rule|whisper)\b.*$/u, 'listening-review-evidence/$1')).sort() }
    },
  }
}
