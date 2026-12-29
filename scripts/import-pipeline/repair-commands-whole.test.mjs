// The repair commands other than repair-from-walk, each typed as a person types it, on an invented sealed paper (BUB-743):
// fetched from a review site on this machine, repaired, and ready to upload. Listening is in repair-commands-whole-listening.test.mjs.
import { deepStrictEqual, doesNotMatch, equal, match, ok } from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after as afterAll, before } from 'node:test'
import { commandDesk } from '../../test-fixtures/paper-import/repair-whole-v1/commands.mjs'
import { capturePaper, PAPER_ID, REVISION_ID } from '../../test-fixtures/paper-import/repair-whole-v1/fixture.mjs'
import { workshop } from '../../test-fixtures/paper-import/repair-whole-v1/run.mjs'
import { buildNck1ReviewProjection } from '../../server/import-review/revisionProjection.mjs'
import { nck1MaterializationHistoricalAuthorityRef66 } from '../../shared/paper-canonical/authority.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { authoredSearchMetadata } from './lib-search-metadata-replay.mjs'

const shop = workshop()
const Q = number => `question:${PAPER_ID}:${number}`
const ANSWERS = 'answer-corrections.json', SUMMARIES = 'paragraph-summaries-v1.json', METADATA = 'public-search-metadata-v1.json', REFERENCES = 'source-references-v1.json'
const LISTENING = 'listening-review-v1.json', JOINS = 'paragraph-join-review-v1.json', MATERIAL = 'materialization/nck1-source-materialization-v1.json'
const CONFIRMATION = 'materialization/nck1-ocr-source-confirmation-v1.json', GRAMMAR = 'analysis-grammar.json', LECTURE = 'analysis-reading-b.json'
const UNDERLINED = 'Neighbours brought seeds, tools and plenty of water.'
const says = (paper, file) => JSON.stringify(paper.read(file))
const span = part => `${UNDERLINED.indexOf(part)},${UNDERLINED.indexOf(part) + part.length}`

let paper, desk
before(async () => { [desk, paper] = await Promise.all([commandDesk(), shop.seal('lectured', capturePaper(), { analysisPdf: true })]) })
afterAll(async () => { shop.close(); await desk.close() })

/** What every command leaves: a manifest bound to the sealed revision, the receipt an upload goes by, and nothing sent to the site. */
function finished(seat) {
  const left = seat.left()
  equal(left.manifest.expectedBaseRevisionId, REVISION_ID)
  deepStrictEqual(left.refused, [], '只准备，不上传')
  const { baseRevisionId, bundleDigest, merged } = left.receipt('merge-receipt.json')
  deepStrictEqual([baseRevisionId, bundleDigest], [REVISION_ID, left.manifest.bundleDigest], '上传那一步按回执认这份卷')
  return { ...left, merged }
}
const pdfs = ({ files }) => Object.fromEntries(files.filter(({ role }) => role === 'pdf_product').map(file => [path.basename(file.path, '.pdf'), file.sha256]))
const sealedPdfs = ({ read }) => pdfs(read('signals/review-restore.json').sealedRevision.manifest)

const answer = (number, officialAnswer, correctedAnswer) => ({ id: `answer-${number}`, kind: 'answer_correction', questionId: Q(number), officialAnswer, correctedAnswer,
  reason: '对照原卷改', approval: { by: 'owner', ref: '合成依据', at: '2026-12-02T00:00:00Z' } })
async function repair(on, items, options) {
  const seat = desk.on(on, 'repair', options)
  await seat.run('prepare', '--request', seat.file('request.json', { schemaVersion: 'repair-request-v1', paperId: PAPER_ID, items }), '--work', seat.work)
  return seat
}

// What each command declares to the shared finish: what it changed, and by name what it does not check.
const ONE_LECTURE = { sourceKept: true, pdfs: 'lecture', reflow: ['analysis.pdf'] }
const asked = {
  repair: { finishRepair: { printed: false, without: ['headings', 'pages', 'receipt'], change: { files: [GRAMMAR, ANSWERS, METADATA], sourceKept: true, answers: [Q(57), Q(60)], pdfs: 'all' }, push: {} } },
  mark: { finishRepair: { printed: false, without: ['headings', 'pages', 'structure'], change: { files: [LISTENING, CONFIRMATION, SUMMARIES, METADATA, REFERENCES], sourceKept: false, pdfs: 'all', lecturePdf: 'may come' }, push: {} },
    sameContent: ['materialization', 'questions', 'answers', 'analysis'] },
  lecture: { finishRepair: { printed: false, without: [], change: { files: [LECTURE], ...ONE_LECTURE, lecturePdf: 'may come' }, push: { resolvesIssueIds: ['issue-1'] } }, sameContent: ['questions', 'answers', 'listeningReview'] },
  gists: { finishRepair: { printed: true, without: ['receipt', 'editions'], change: { files: [METADATA], ...ONE_LECTURE, pdfs: 'none' }, push: { retainedFiles: 0 } }, sameContent: ['questions', 'answers'], assertProductManifestKept: 'called' },
}
/** `retainedFiles` is every file of the sealed paper. */
function declared(seat, on, expected) {
  const { push } = expected.finishRepair, retained = on.read('signals/review-restore.json').sealedRevision.manifest.files.length
  const { finishRepair, ...rest } = expected
  deepStrictEqual(seat.asked(), { ...rest, finishRepair: { ...finishRepair, push: { ...push, ...(Object.hasOwn(push, 'retainedFiles') ? { retainedFiles: retained } : {}) } } })
}

test('mark-redo: what the import finds wrong with the marked paper stops it', async () => {
  const seat = desk.on(paper, 'mark-redo', { issue: '导题报的问题' })
  await seat.run('prepare', '--paper', PAPER_ID, '--work', seat.work)
  await seat.run('fix', '--work', seat.work, '--block', paper.blockId(UNDERLINED), '--from', 'none', '--to', span('seeds'), '--text', 'seeds')
  match(await seat.refused('merge', '--work', seat.work), /导题报的问题/u)
})

test('repair: two answers are corrected, the lecture and the search metadata follow, and every PDF is made again', async () => {
  const seat = await repair(paper, [answer(57, 'quick ly', 'quickly'), answer(60, 'Path', 'path')], { pages: { 'answerOnly.pdf': 3 } })
  await seat.run('apply', '--work', seat.work)
  const { changed, merged, after, frozen, receipt } = finished(seat)
  deepStrictEqual(changed, [GRAMMAR, ANSWERS, METADATA])
  deepStrictEqual(merged.toSorted(), changed)
  declared(seat, paper, asked.repair)
  deepStrictEqual(after.read(ANSWERS).corrections.map(({ questionId, officialAnswer, correctedAnswer }) => [questionId, officialAnswer, correctedAnswer]),
    [[Q(57), 'quick ly', 'quickly'], [Q(60), 'Path', 'path']])
  deepStrictEqual([57, 60].map(number => after.read(GRAMMAR).blanks[Q(number)].answer), ['quickly', 'path'])
  doesNotMatch(says(after, GRAMMAR), /quick ly|Path/u)
  deepStrictEqual(frozen, [['--parallel']])
  const { pdfPages } = receipt('repair-receipt.json')
  deepStrictEqual(pdfPages, { before: { 'analysis.pdf': 3, 'answerOnly.pdf': 2, 'economy8.pdf': 8, 'largeNoListening.pdf': 10 },
    after: { 'analysis.pdf': 3, 'answerOnly.pdf': 3, 'economy8.pdf': 8, 'largeNoListening.pdf': 10 } }, '回执要写明每份 PDF 改前改后的页数')
})

test('repair, mark-redo: a paper sealed before references named their producer names it now', async () => {
  const old = await shop.seal('unnamed', capturePaper(), { oldReferences: true, analysisPdf: true })
  equal(Object.hasOwn(old.read(REFERENCES), 'producerVersion'), false)
  const seat = await repair(old, [answer(60, 'Path', 'path')])
  await seat.run('apply', '--work', seat.work)
  const { changed, after } = finished(seat)
  deepStrictEqual(changed, [GRAMMAR, ANSWERS, METADATA, REFERENCES])
  const { producerVersion, ...rest } = after.read(REFERENCES)
  ok(producerVersion)
  deepStrictEqual(rest, old.read(REFERENCES))
  const mark = desk.on(old, 'mark-redo')
  await mark.run('prepare', '--paper', PAPER_ID, '--work', mark.work)
  await mark.run('fix', '--work', mark.work, '--block', old.blockId(UNDERLINED), '--from', 'none', '--to', span('seeds'), '--text', 'seeds')
  await mark.run('merge', '--work', mark.work)
  equal(finished(mark).after.read(REFERENCES).producerVersion, producerVersion)
})

test('mark-redo: a word gets its underline; every record of the paper is bound to it again and says nothing else new', async () => {
  const seat = desk.on(paper, 'mark-redo')
  await seat.run('prepare', '--paper', PAPER_ID, '--work', seat.work)
  await seat.run('fix', '--work', seat.work, '--block', paper.blockId(UNDERLINED), '--from', 'none', '--to', span('seeds'), '--text', 'seeds')
  await seat.run('merge', '--work', seat.work)
  const { changed, manifest, merged, after, frozen, receipt } = finished(seat)
  deepStrictEqual([changed, merged], [[CONFIRMATION, SUMMARIES, METADATA, REFERENCES], [CONFIRMATION]])
  declared(seat, paper, asked.mark)
  const marked = ({ read }) => read(CONFIRMATION).documents.flatMap(({ pages }) => pages.flatMap(({ orderedItems }) => orderedItems)).filter(item => item.sourceEmphasis?.length)
    .map(item => item.sourceEmphasis.map(({ start, end, marks }) => [item.text.slice(start, end), ...marks]))
  deepStrictEqual([paper, after].map(marked), [[[['plenty of water', 'underline']]], [[['seeds', 'underline'], ['plenty of water', 'underline']]]])
  const { sourceDigest, candidateDigest } = manifest
  equal(candidateDigest === paper.read(METADATA).candidateDigest, false)
  for (const file of [SUMMARIES, METADATA, REFERENCES]) deepStrictEqual(after.read(file), { ...paper.read(file), sourceDigest, candidateDigest }, `${file} 要跟着改绑，别的不动`)
  deepStrictEqual(frozen, [['--parallel']])
  const { before: was, after: now } = receipt('merge-receipt.json').comparison
  deepStrictEqual(now, was)
})

test('mark-redo: a paper with joined paragraphs and a corrected answer: the records of both name the confirmed text as it is now', async () => {
  const joined = await shop.repair(paper, [{ ruleId: 'S1.paragraph-split', excerpt: 'tool that slowly cleans⏎river water without' }, { ruleId: 'S2.line-wrap-split', excerpt: 'each spring and they⏎rest on the water' },
    { ruleId: 'A1.grammar-answer-capitalized-mid-sentence', detail: { questionNo: 60, suggested: 'path' } }])
  const again = await shop.seal('joined', joined.bundle, { analysisPdf: true })
  const seat = desk.on(again, 'mark-redo')
  await seat.run('prepare', '--paper', PAPER_ID, '--work', seat.work)
  await seat.run('fix', '--work', seat.work, '--block', again.blockId(UNDERLINED), '--from', 'none', '--to', span('seeds'), '--text', 'seeds')
  await seat.run('merge', '--work', seat.work)
  const { changed, after } = finished(seat)
  const [materializationSha256, confirmationSha256] = [MATERIAL, CONFIRMATION].map(file => sha256(readFileSync(path.join(after.directory, file))))
  ok(changed.includes(JOINS))
  deepStrictEqual(changed.filter(file => file.startsWith('analysis-')), [])
  deepStrictEqual(after.read(JOINS), { ...again.read(JOINS), materializationSha256, confirmationSha256 })
  deepStrictEqual(after.read(ANSWERS), { ...again.read(ANSWERS), sourceDigest: materializationSha256 })
})

test('mark-redo: a paper sealed under earlier import rules stays on them, so nothing but the mark can print otherwise', async () => {
  const early = await shop.seal('early', capturePaper(), { analysisPdf: true, authorityRef: nck1MaterializationHistoricalAuthorityRef66 })
  const rules = ({ directory }) => buildNck1ReviewProjection(directory, { requireAnalyses: true }).consumption.authorityRef
  deepStrictEqual(rules(early), nck1MaterializationHistoricalAuthorityRef66)
  const seat = desk.on(early, 'mark-redo')
  await seat.run('prepare', '--paper', PAPER_ID, '--work', seat.work)
  await seat.run('fix', '--work', seat.work, '--block', early.blockId(UNDERLINED), '--from', 'none', '--to', span('seeds'), '--text', 'seeds')
  await seat.run('merge', '--work', seat.work)
  deepStrictEqual(rules(finished(seat).after), nck1MaterializationHistoricalAuthorityRef66)
})

test('repair, mark-redo: page breaks set by hand that no longer fit give way, for that edition only', async () => {
  const PLAN = 'pagination-plan.json', planned = await shop.seal('planned', capturePaper(), { analysisPdf: true, planned: ['friendly8', 'long10'] })
  const lone = await shop.seal('planned-once', capturePaper(), { analysisPdf: true, planned: ['friendly8'] })
  for (const [on, left] of [[planned, ['long10']], [lone, null]]) {
    const answers = await repair(on, [answer(60, 'Path', 'path')], { outgrown: 'friendly8' })
    await answers.run('apply', '--work', answers.work)
    const mark = desk.on(on, 'mark-redo', { outgrown: 'friendly8' })
    await mark.run('prepare', '--paper', PAPER_ID, '--work', mark.work)
    await mark.run('fix', '--work', mark.work, '--block', on.blockId(UNDERLINED), '--from', 'none', '--to', span('seeds'), '--text', 'seeds')
    await mark.run('merge', '--work', mark.work)
    for (const [seat, receipt] of [[answers, 'repair-receipt.json'], [mark, 'merge-receipt.json']]) {
      const { changed, after, frozen, ...rest } = finished(seat)
      ok(changed.includes(PLAN))
      deepStrictEqual(existsSync(path.join(after.directory, PLAN)) ? Object.keys(after.read(PLAN).editions) : null, left)
      deepStrictEqual((rest.manifest.removedFiles ?? []).map(file => file.path), left ? [] : [PLAN], '整份去掉要写进清单')
      deepStrictEqual([frozen, rest.receipt(receipt).replanned], [[['--parallel'], ['--parallel']], ['friendly8']])
    }
  }
})

test('lecture-redo: one lecture is written again, and only its own PDF is made again', async () => {
  const seat = desk.on(paper, 'lecture-redo')
  await seat.run('prepare', '--paper', PAPER_ID, '--work', seat.work)
  const draft = JSON.parse(says(paper, LECTURE).replaceAll('合成夹具用于验证长难句', '重写以后说明长难句'))
  writeFileSync(path.join(seat.work, 'drafts', `${PAPER_ID}__00000000__reading-b.json`), JSON.stringify(draft))
  await seat.run('merge', '--work', seat.work, '--only', 'reading-b', '--resolves', 'issue-1')
  const { changed, merged, manifest, after, frozen } = finished(seat)
  deepStrictEqual([changed, merged, manifest.resolvesIssueIds], [[LECTURE], [LECTURE], ['issue-1']])
  declared(seat, paper, asked.lecture)
  deepStrictEqual(after.read(LECTURE), draft)
  deepStrictEqual(frozen, [['--replay-references-from-revision', REVISION_ID]])
  const { analysis, ...students } = pdfs(manifest), { analysis: before, ...sealed } = sealedPdfs(paper)
  deepStrictEqual(students, sealed)
  equal(analysis === before, false, '讲评改了，解析 PDF 要重出')
})

test('lecture-redo: a draft that quotes what the paper does not say goes back to its writer', async () => {
  const seat = desk.on(paper, 'lecture-redo')
  await seat.run('prepare', '--paper', PAPER_ID, '--work', seat.work)
  writeFileSync(path.join(seat.work, 'drafts', `${PAPER_ID}__00000000__reading-b.json`), says(paper, LECTURE).replaceAll('A small garden grew', 'A large garden grew'))
  match(await seat.refused('merge', '--work', seat.work, '--only', 'reading-b'), /讲评草稿不合格（reading-b）/u)
})

test('a file that nobody asked to change stops repair, mark-redo, lecture-redo and search-metadata-redo, and nothing is left to upload', async () => {
  const spoils = 'analysis-cloze.json', on = command => desk.on(paper, command, { spoils })
  const answers = await repair(paper, [answer(60, 'Path', 'path')], { spoils })
  match(await answers.refused('apply', '--work', answers.work), /返修改到了不该改的文件：analysis-cloze\.json/u)
  const mark = on('mark-redo')
  await mark.run('prepare', '--paper', PAPER_ID, '--work', mark.work)
  await mark.run('fix', '--work', mark.work, '--block', paper.blockId(UNDERLINED), '--from', 'none', '--to', span('seeds'), '--text', 'seeds')
  match(await mark.refused('merge', '--work', mark.work), /返修改到了不该改的文件：analysis-cloze\.json/u)
  const lecture = on('lecture-redo')
  await lecture.run('prepare', '--paper', PAPER_ID, '--work', lecture.work)
  writeFileSync(path.join(lecture.work, 'drafts', `${PAPER_ID}__00000000__reading-b.json`), says(paper, LECTURE))
  match(await lecture.refused('merge', '--work', lecture.work, '--only', 'reading-b'), /返修改到了不该改的文件：analysis-cloze\.json/u)
  // This one prints nothing, so the copy it works on is spoiled by hand.
  const gists = on('search-metadata-redo')
  await gists.run('gist-prepare', '--paper', PAPER_ID, '--work', gists.work)
  writeFileSync(path.join(gists.work, 'source', spoils), JSON.stringify(paper.read(spoils)))
  match(await gists.refused('merge', '--work', gists.work, '--gists', gists.file('gists.json', {})), /返修改到了不该改的文件：analysis-cloze\.json/u)
})

test('search-metadata-redo: a missing gist is added, and nothing is printed again', async () => {
  const seat = desk.on(paper, 'search-metadata-redo')
  await seat.run('gist-prepare', '--paper', PAPER_ID, '--work', seat.work)
  const { groups: [{ groupId }] } = JSON.parse(readFileSync(path.join(seat.work, 'gist-request.json'), 'utf8')), gist = '一篇合成短文，讲镇上的人怎样互相帮忙。'
  await seat.run('merge', '--work', seat.work, '--gists', seat.file('gists.json', { [groupId]: gist }))
  const { changed, merged, manifest, after, frozen } = finished(seat)
  deepStrictEqual([changed, merged, frozen], [[METADATA], [METADATA], []])
  declared(seat, paper, asked.gists)
  const was = paper.read(METADATA)
  deepStrictEqual(after.read(METADATA), { ...was, groups: was.groups.map(group => (group.groupId === groupId ? { ...group, gist } : group)) })
  deepStrictEqual(pdfs(manifest), sealedPdfs(paper))
})

test('search-metadata-redo: a paper without search metadata gets it, with a lecture put right on the way', async () => {
  const without = mkdtempSync(path.join(tmpdir(), 'eqb-bare-'))
  cpSync(paper.directory, without, { recursive: true })
  rmSync(path.join(without, METADATA))
  const bare = await shop.seal('bare', without, { analysisPdf: true })
  rmSync(without, { recursive: true, force: true })
  const seat = desk.on(bare, 'search-metadata-redo'), lecture = says(paper, LECTURE).replaceAll('合成夹具用于验证长难句', '改对以后说明长难句')
  await seat.run('prepare', '--paper', PAPER_ID, '--work', seat.work, '--fix', `${LECTURE}=${seat.file('fix.json', lecture)}`)
  await seat.run('merge', '--work', seat.work, '--authored', seat.file('authored.json', authoredSearchMetadata(paper.read(METADATA))))
  const { changed, merged, manifest, after, frozen } = finished(seat)
  deepStrictEqual([changed, merged.toSorted()], [[LECTURE, METADATA], [LECTURE, METADATA]])
  const { assertProductManifestKept: _, ...fixing } = asked.gists
  declared(seat, bare, { ...fixing, finishRepair: { ...fixing.finishRepair, change: { files: [LECTURE, METADATA], ...ONE_LECTURE } } })
  deepStrictEqual(after.read(METADATA), paper.read(METADATA))
  deepStrictEqual(frozen, [['--replay-references-from-revision', REVISION_ID]])
  const { analysis, ...students } = pdfs(manifest), { analysis: before, ...sealed } = sealedPdfs(bare)
  deepStrictEqual(students, sealed)
  equal(analysis === before, false, '讲评改了，解析 PDF 要重出')
})
