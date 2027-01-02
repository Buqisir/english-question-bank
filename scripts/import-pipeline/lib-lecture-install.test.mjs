import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { NCK1_STAGED_ANALYSIS_FILES } from '../../server/import-review/nck1AnalysisProjection.mjs'
import { buildNck1ReviewProjection, buildNck1SealedReviewProjection } from '../../server/import-review/revisionProjection.mjs'
import { enumerateParagraphSummaryTargets } from '../../server/paper-import-ai/paragraphSummaries.mjs'
import { PRODUCT_MANIFEST } from '../../server/paper-import/frozenProducts.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { freezeReviewFixture } from '../lib/reviewPublicationFixture.mjs'
import { buildLectureRequests, LECTURE_DRAFT_REJECTED_EXIT, lecturePictureFiles, lecturePictures } from './lecture-redo.mjs'
import { carryLectureDrafts, expectedLectures, installLectures, lectureProblemText, lectureSubmitProblems, readLectureInstall, uninstallLectures } from './lib-lecture-install.mjs'
import { reviewManifest } from './review.mjs'
import { assertLecturesInstalled, groupsSolversMissed, groupsWaitingOwner, lecturePrompt } from './fast-import.mjs'

process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
const { makeReviewRoot, publicMetadataFixture } = await import('../verify-universal-nck1-publish.mjs')

const base = { id: 'rev-12345678-abcd', paperId: 'paper-mock-lecture-install' }
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const write = (file, value) => writeFileSync(file, JSON.stringify(value))

// A new public paper right after preview-local (no lectures yet), its sealed local Candidate, the
// requests and finished drafts, then the real `lecture-redo.mjs merge`.
async function mergedPaper(t) {
  const temp = mkdtempSync(path.join(realpathSync(tmpdir()), 'lecture-install-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const { reviewRoot: paperDir, projection } = makeReviewRoot(temp, base.paperId)
  write(path.join(paperDir, 'config.json'), { ...read(path.join(paperDir, 'config.json')), importProfile: 'public-paper-v1' })
  const targets = enumerateParagraphSummaryTargets(projection.materialization)
  write(path.join(paperDir, 'paragraph-summaries-v1.json'), {
    schemaVersion: 'paragraph-summaries-v1', paperId: base.paperId, sourceDigest: projection.sourceDigest, candidateDigest: projection.candidateDigest,
    groups: [...Map.groupBy(targets, ({ groupId }) => groupId)].map(([groupId, paragraphs]) => ({
      groupId, paragraphs: paragraphs.map(({ paragraphId }) => ({ paragraphId, summary: '当前段落的摘要。' })) })),
  })
  write(path.join(paperDir, 'public-search-metadata-v1.json'),
    publicMetadataFixture(projection.materialization, projection.sourceDigest, projection.candidateDigest))
  const written = new Map(NCK1_STAGED_ANALYSIS_FILES.map(({ path: file }) => {
    const bytes = readFileSync(path.join(paperDir, file))
    rmSync(path.join(paperDir, file))
    return [file, bytes]
  }))
  const frozen = freezeReviewFixture(paperDir)
  assert.ok(!frozen.analysisDigest, 'the paper starts without lectures')
  const manifest = reviewManifest(paperDir, frozen, [], 'lecture-install-fixture')
  const revision = { ...manifest, ...base, manifest, state: 'ready', reviewKind: 'candidate', finalizedAt: '2026-12-23T00:00:00Z' }
  const fast = path.join(temp, 'fast')
  const work = path.join(fast, 'lecture')
  mkdirSync(path.join(work, 'requests'), { recursive: true })
  mkdirSync(path.join(work, 'drafts'))
  const sealed = path.join(work, 'sealed')
  cpSync(paperDir, sealed, { recursive: true })
  mkdirSync(path.join(sealed, 'signals'), { recursive: true })
  const origin = 'http://127.0.0.1:18890'
  write(path.join(sealed, 'signals/review-restore.json'), { schemaVersion: 'review-restore-v1', origin, paperId: base.paperId,
    revisionId: base.id, bundleDigest: manifest.bundleDigest, sealedRevision: revision })
  cpSync(sealed, path.join(work, 'bundle'), { recursive: true })
  writeFileSync(path.join(work, 'requests/INDEX.md'), '')
  const { requested } = buildLectureRequests(sealed, buildNck1SealedReviewProjection(sealed, revision, { requireAnalyses: true }))
  for (const { key, path: file, request } of requested) {
    const draftPath = path.join(work, 'drafts', `${base.paperId}__12345678__${key}.json`)
    write(path.join(work, 'requests', `${key}.request.json`), { ...request, baseRevisionId: base.id, draftPath })
    const draft = JSON.parse(written.get(file))
    // The writer contract is stricter than the publish fixture: the printed lines must be in the sample.
    if (key === 'application') draft.modelAnswer = `Dear Chris,\n\n${draft.modelAnswer}${' extra'.repeat(20)}`
    if (key === 'continuation') {
      const words = draft.modelAnswer.split(' ')
      draft.modelAnswer = `Paragraph one starter. ${words.slice(0, 65).join(' ')}\n\nParagraph two starter. ${words.slice(65).join(' ')}`
    }
    // Every quote has to stand on the paper.
    if (key === 'seven') Object.values(draft.questions).forEach(question => { question.topicClues = ['source text'] })
    write(draftPath, draft)
  }
  const merge = () => spawnSync(process.execPath, [path.join(import.meta.dirname, 'lecture-redo.mjs'), 'merge', '--work', work],
    { encoding: 'utf8', timeout: 120_000, env: { ...process.env, QUESTION_BANK_IMPORT_OPS_ORIGIN: origin } })
  await t.test('merge says by its exit code whether a draft is at fault', () => {
    const during = (file, change) => {
      const kept = readFileSync(file, 'utf8')
      writeFileSync(file, change(kept))
      try { return merge() } finally { writeFileSync(file, kept) }
    }
    const drafts = key => path.join(work, 'drafts', `${base.paperId}__12345678__${key}.json`)
    for (const [key, change, reason] of [
      ['cloze', text => text.slice(0, -1), /JSON/u],
      ['application', text => JSON.stringify({ ...JSON.parse(text), reviewCard: {} }), /application analysis requires/u],
      ['seven', text => JSON.stringify({ ...JSON.parse(text), questions: undefined }), /./u],
      ['reading-a', text => JSON.stringify({ ...JSON.parse(text), paperId: 'paper-of-someone-else' }), /草稿身份/u],
    ]) {
      const { status, stderr } = during(drafts(key), change)
      assert.equal(status, LECTURE_DRAFT_REJECTED_EXIT, `${key}：${stderr}`)
      assert.match(stderr, new RegExp(`^讲评草稿不合格（${key}）：`, 'mu'))
      assert.match(stderr, reason)
    }
    // The request is the import's own file: no writer can put that right.
    const { status, stderr } = during(path.join(work, 'requests/seven.request.json'), text => JSON.stringify({ ...JSON.parse(text), authoritativeAnswers: {} }))
    assert.equal(status, 1, stderr)
    assert.match(stderr, /请求内容与当前 Candidate 不一致/u)
  })
  const merged = merge()
  assert.equal(merged.status, 0, merged.stderr || String(merged.error))
  return { paperDir, fast, work, written }
}

test('merged lectures are installed before submit and every gap blocks the submit', async t => {
  const { paperDir, fast, work } = await mergedPaper(t)
  const check = () => lectureSubmitProblems({ paperDir, fast })
  const expected = expectedLectures(paperDir, buildNck1ReviewProjection(paperDir, { requireAnalyses: true })).groups

  await t.test('without lectures every group is listed', () => {
    assert.deepEqual(check().problems.map(({ key }) => key), expected.map(({ key }) => key))
  })
  await t.test('a question PDF other than the inspected one stops the install and changes nothing', () => {
    const file = path.join(paperDir, 'products/answerOnly.pdf')
    const bytes = readFileSync(file)
    writeFileSync(file, Buffer.concat([bytes, Buffer.from(' ')]))
    assert.throws(() => installLectures({ paperDir, fast, work }))
    writeFileSync(file, bytes)
    assert.equal(readLectureInstall(fast), null)
    assert.ok(expected.every(({ path: file }) => !existsSync(path.join(paperDir, file))))
  })
  await t.test('a request written on other text names its group', () => {
    const file = path.join(work, 'requests/cloze.request.json')
    const saved = readFileSync(file)
    const request = JSON.parse(saved)
    request.sourceGroup.material.group.questions[0].answerKey = 'D-other'
    write(file, request)
    assert.throws(() => installLectures({ paperDir, fast, work }), /这些组要重写：cloze（第 41–55 题）/u)
    writeFileSync(file, saved)
  })

  const questionPdfs = () => read(path.join(paperDir, PRODUCT_MANIFEST)).files.filter(({ path: file }) => file !== 'products/analysis.pdf')
    .map(({ path: file }) => [file, sha256(readFileSync(path.join(paperDir, file)))])
  const before = { config: readFileSync(path.join(paperDir, 'config.json'), 'utf8'), pdfs: questionPdfs() }
  const receipt = installLectures({ paperDir, fast, work })
  await t.test('install keeps the config and the inspected PDFs, and the submit check passes', () => {
    assert.deepEqual({ config: readFileSync(path.join(paperDir, 'config.json'), 'utf8'), pdfs: questionPdfs() }, before)
    assert.ok(existsSync(path.join(paperDir, 'products/analysis.pdf')))
    assert.deepEqual(receipt.groups.map(({ key }) => key), expected.map(({ key }) => key))
    assert.deepEqual(check().problems, [])
  })
  await t.test('a quote the paper does not have names its group (D7 of the walk)', () => {
    const altered = (dir, options) => {
      const projection = structuredClone(buildNck1ReviewProjection(dir, options))
      const [first, second] = Object.values(projection.analysisSidecars['seven-choices-analysis-v1.json'].questions)
      first.topicClues = ['words it never had', 'nor these words']
      second.topicClues = ['and none of these']
      return projection
    }
    const [problem, ...others] = lectureSubmitProblems({ paperDir, fast, project: altered }).problems
    assert.deepEqual([problem?.key, problem?.status, others.length], ['seven', 'stale', 0])
    // All of them at once: each round of putting them right costs a merge and a PDF.
    assert.match(problem.reason, /卷面上没有的话：「words it never had」、「nor these words」[^；]*；[^；]*「and none of these」/u)
  })
  await t.test('a hand-counted paragraph in a new reading note names its group (PN1)', () => {
    const altered = (dir, options) => {
      const projection = structuredClone(buildNck1ReviewProjection(dir, options))
      const [question] = Object.values(projection.analysisSidecars['reading-choice-analysis-v1.json'].questions)
      question.optionAnalysis.find(({ status }) => status === 'wrong').trap.explanation = '第二段说的是另一件事。'
      return projection
    }
    const [problem, ...others] = lectureSubmitProblems({ paperDir, fast, project: altered }).problems
    assert.deepEqual([problem?.key.startsWith('reading-'), problem?.status, others.length], [true, 'stale', 0])
    assert.match(problem.reason, /手写了「第二段」/u)
  })
  for (const { key, path: file } of expected) await t.test(`removing ${key} blocks the submit`, () => {
    const target = path.join(paperDir, file)
    renameSync(target, `${target}.away`)
    try {
      assert.match(lectureProblemText(check().problems), new RegExp(`^- ${key}（.+）：没有讲评$`, 'u'))
    } finally { renameSync(`${target}.away`, target) }
  })
  await t.test('an answer changed after the lecture was written marks that group only', () => {
    const file = path.join(fast, 'lecture-install.json')
    const saved = readFileSync(file)
    const stale = JSON.parse(saved)
    stale.groups.find(({ key }) => key === 'grammar').requestDigest = 'sha256:other'
    write(file, stale)
    assert.deepEqual(check().problems.map(({ key, status }) => [key, status]), [['grammar', 'stale']])
    writeFileSync(file, saved)
  })
  await t.test('reopening removes exactly the installed lectures', () => {
    const moved = []
    uninstallLectures({ paperDir, fast, retain: file => { moved.push(path.basename(file)); rmSync(file) } })
    assert.deepEqual(moved.sort(), [...expected.map(({ path: file }) => file), 'lecture-install.json'].sort())
  })
})

test('a redo keeps the drafts of unchanged groups only', t => {
  const temp = mkdtempSync(path.join(tmpdir(), 'lecture-carry-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const picture = sha => lecturePictures({ blocks: [{ kind: 'figure', mediaId: 'm1' }] }, [{ mediaId: 'm1', sha256: 'a', displayVariant: { sha256: sha } }, { mediaId: 'other', sha256: 'z' }])
  assert.deepEqual(picture('b'), [{ mediaId: 'm1', sha256: 'a', shownSha256: 'b', figureBlockDigest: null }])
  const make = (name, revision, answers, pictures) => {
    const directory = path.join(temp, name)
    mkdirSync(path.join(directory, 'requests'), { recursive: true })
    mkdirSync(path.join(directory, 'drafts'))
    for (const [group, answer] of Object.entries(answers)) write(path.join(directory, 'requests', `${group}.request.json`), {
      group, baseRevisionId: revision, draftPath: path.join(directory, 'drafts', `${group}-${revision}.json`),
      sourceGroup: { groupKey: group, material: { paper: { sourceHash: revision }, group: { groupId: group } } }, authoritativeAnswers: { q: answer }, ...(group === 'reading' ? { pictures } : {}), outputContract: 'v1' })
    return directory
  }
  const previous = make('old', 'rev-old', { cloze: 'A', grammar: 'went', reading: 'B' }, picture('b'))
  write(path.join(previous, 'drafts/cloze-rev-old.json'), { kept: true })
  write(path.join(previous, 'drafts/grammar-rev-old.json'), { kept: false })
  write(path.join(previous, 'drafts/reading-rev-old.json'), { kept: false })
  const work = make('new', 'rev-new', { cloze: 'A', grammar: 'gone', reading: 'B' }, picture('c'))
  mkdirSync(path.join(previous, 'review/round-1-reviewer-1.json.tmp'), { recursive: true })
  write(path.join(previous, 'review/decisions.json'), [])
  assert.deepEqual(carryLectureDrafts({ previous, work }), ['cloze'])
  assert.deepEqual(readdirSync(path.join(work, 'review')), ['decisions.json'])
  assert.deepEqual(read(path.join(work, 'drafts/cloze-rev-new.json')), { kept: true })
  assert.equal(existsSync(path.join(work, 'drafts/grammar-rev-new.json')), false)
})

test('the writer gets the file of each picture as the paper shows it (BUB-667)', () => {
  const files = [{ path: 'materialization/media/m1.png', sha256: 'a' }, { path: 'materialization/media/m1--clean.png', sha256: 'b' }]
  assert.deepEqual(lecturePictureFiles([{ mediaId: 'm1', sha256: 'a', shownSha256: 'b' }], files, '/work/sealed'),
    [{ mediaId: 'm1', path: '/work/sealed/materialization/media/m1--clean.png' }])
  assert.deepEqual(lecturePictureFiles(undefined, files, '/work/sealed'), [])
  assert.throws(() => lecturePictureFiles([{ mediaId: 'm2', shownSha256: 'z' }], files, '/work/sealed'), /找不到题图 m2/u)
})

test('submit stops a new paper with a missing lecture; a repair of an online version is only told', t => {
  const temp = mkdtempSync(path.join(tmpdir(), 'lecture-gate-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const gap = { problems: [{ key: 'cloze', numbers: [41, 55], reason: '没有讲评' }], withoutContract: [] }
  const paper = data => ({ paperId: 'paper-mock-gate', paperDir: path.join(temp, 'paper'), fast: path.join(temp, 'fast'), state: { steps: {}, data } })
  assert.throws(() => assertLecturesInstalled(paper({}), () => gap), /讲评不齐，不能送审：\n- cloze（第 41–55 题）：没有讲评/u)
  assertLecturesInstalled(paper({}), () => ({ problems: [], withoutContract: [] }))
  assertLecturesInstalled(paper({ feedbackFix: { issues: ['i'] } }), () => assert.fail('an old paper without an install record is not inspected'))
  mkdirSync(path.join(temp, 'fast'))
  write(path.join(temp, 'fast/lecture-install.json'), { schemaVersion: 'lecture-install-v1', groups: [], withoutContract: [] })
  assertLecturesInstalled(paper({ feedbackFix: { issues: ['i'] } }), () => gap)
})

test('groups with a question waiting for the Owner are held back', () => {
  assert.equal(groupsWaitingOwner(null), null, 'no record yet: told, not blocked')
  const solved = { schemaVersion: 'blind-solve-v1', questions: [
    { number: 23, groupId: 'group:reading:a', status: 'waiting_owner' }, { number: 24, groupId: 'group:reading:a', status: 'settled' },
    { number: 41, groupId: 'group:cloze', status: 'settled' }] }
  assert.deepEqual([...groupsWaitingOwner(solved)].map(([group, questions]) => [group, questions.map(({ number }) => number)]), [['group:reading:a', [23]]])
})

test('a question both solvers missed is named, with their answer, to the writer', () => {
  const missed = groupsSolversMissed({ questions: [], commonMistakes: [
    { number: 23, groupId: 'group:reading:a', answer: 'A', chosen: ['B', 'C'], reason: '细节' }] }).get('group:reading:a')
  assert.match(lecturePrompt('r.json', 'd.json', missed), /为什么不选那个答案：第 23 题（他们选了 B、C）。/u)
  assert.doesNotMatch(lecturePrompt('r.json', 'd.json'), /为什么不选/u)
})
