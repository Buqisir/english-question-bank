import { deepStrictEqual, equal, match, throws } from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { figureFramesDigest } from './fast-import.mjs'
import { nextRepair, repairRecorded, repairsSpent } from './batch-run.mjs'
import { checkFigureEdges } from './ocr-proofread.mjs'
import { cutSides, edgeExcused, edgeShares } from './lib-figure-edges.mjs'
import { planCleanPicture } from './lib-clean-picture.mjs'
import { FIGURES_LOOK, applyOwnerRefs, figureBatchDigest, figureDecisions, figureOwnerRefsProblem, planFigureRecut, unfinishedFigures, figureSubmitProblem, writeFigureSheets } from './lib-figure-recut.mjs'

const box = (x, y, width, height) => ({ x, y, width, height })
const fixtures = path.join(import.meta.dirname, 'fixtures/figure-edges')

// Real pages at 100 ppi. Only the pixels beside the two frames are kept, the rest of the page is white.
for (const { file, pageSize: [width, height], at, old, next } of JSON.parse(readFileSync(path.join(fixtures, 'frames.json')))) {
  test(`${file}: the frame that cut the drawing stops, the corrected one passes (BUB-635)`, () => {
    const strip = readFileSync(path.join(fixtures, file))
    const [wide, high] = [strip.readUInt32BE(16), strip.readUInt32BE(20)]
    const pixels = execFileSync('magick', ['png:-', '-depth', '8', 'gray:-'], { input: strip })
    const gray = Buffer.alloc(width * height, 255)
    for (let row = 0; row < high; row += 1) pixels.copy(gray, (row + at[1]) * width + at[0], row * wide, (row + 1) * wide)
    const cut = frame => cutSides(edgeShares({ gray, width, height }, box(...frame)))
    match(cut(old), /边 \d+%/u)
    equal(cut(next), null)
  })
}

// A scan of 100 x 100 points at 344 ppi with one black square from 20 to 60.
const scan = density => execFileSync('magick', ['-size', '478x478', 'xc:white', '-fill', 'black', '-draw', 'rectangle 96,96 286,286', '-density', String(density), 'pdf:-'])
const pdf = scan(344)
const WHOLE = box(0.15, 0.15, 0.5, 0.5), NARROW = box(0.15, 0.15, 0.35, 0.5)
const paper = (region, more = {}, bytes = pdf) => ({
  materialization: { documents: [{ documentId: 'q', sha256: sha256(bytes) }], groups: [], media: [{ mediaId: 'media:p:1', usage: 'content', kind: 'figure', sha256: 'sha256:old',
    extraction: { kind: 'pdf_crop', documentId: 'q', page: 1, region, density: 144 }, presentation: { widthRatio: 0.5 }, ...more }] },
  evidence: { documents: [{ documentId: 'q', pages: [{ page: 1, observations: [] }] }] },
  sourceBytes: () => bytes,
})

test('a figure is cut again in its own frame at the resolution of the scan; the source crop stays', () => {
  const { materialization, files, figures, narrow, refused } = planFigureRecut(paper(WHOLE))
  deepStrictEqual([narrow, refused, files.length], [[], [], 1])
  const [media] = materialization.media
  deepStrictEqual([media.extraction, media.presentation, media.sha256], [paper(WHOLE).materialization.media[0].extraction, { widthRatio: 0.5 }, 'sha256:old'])
  equal(Buffer.from(files[0].bytes).readUInt32BE(16) > 230, true)
  const [figure] = figures
  deepStrictEqual([figure.method, figure.use, figure.sourcePpi, figure.shownPpi, figure.originalSha256, figure.shownSha256],
    ['recut', 'content', 344, 344, 'sha256:old', sha256(files[0].bytes)])
  // Cut again: the earlier cut of the same frame is replaced by the same bytes.
  deepStrictEqual(planFigureRecut({ ...paper(WHOLE), materialization, readFile: () => files[0].bytes }).materialization, materialization)
})

test('a figure the import cut again can still be widened by a repair', () => {
  const { materialization, evidence, sourceBytes } = { ...paper(WHOLE), materialization: planFigureRecut(paper(WHOLE)).materialization }
  const wider = planCleanPicture({ materialization, evidence, sourceBytes }, { detail: { mediaId: 'media:p:1', reason: '放宽', region: box(0.1, 0.1, 0.6, 0.6) } })
  equal(wider.reason, undefined)
  equal(wider.materialization.media[0].presentation.widthRatio, 0.6)
  // That cut has a range of its own, so a third one is refused.
  match(planCleanPicture({ materialization: wider.materialization, evidence, sourceBytes }, { detail: { mediaId: 'media:p:1', reason: '再放宽', region: box(0.05, 0.05, 0.7, 0.7) } }).reason, /已经重截过/u)
})

test('a frame changed by hand gets a new cut in place of the one made here', () => {
  const first = planFigureRecut(paper(WHOLE))
  first.materialization.media[0].extraction.region = box(0.1, 0.1, 0.6, 0.6)
  const again = planFigureRecut({ ...paper(WHOLE), materialization: first.materialization, readFile: () => first.files[0].bytes, ownCuts: [sha256(first.files[0].bytes)] })
  equal(again.files.length, 1)
  equal(again.figures[0].shownSha256 === first.figures[0].shownSha256, false)
})

test('a frame through the drawing is reported unless a reason stands for it', () => {
  match(planFigureRecut(paper(NARROW)).narrow[0].cut, /^右边 \d+%$/u)
  const excused = planFigureRecut({ ...paper(NARROW), edgeReason: () => '右边是另一张图' })
  deepStrictEqual([excused.narrow, excused.figures[0].edgeReason], [[], '右边是另一张图'])
})

test('a redrawn picture and a cut somebody approved are left alone', () => {
  const png = execFileSync('magick', ['-size', '500x500', 'xc:white', 'png:-'])
  for (const [generator, method] of [['codex-cli', 'redraw'], ['page-crop', 'recut']]) {
    const variant = { path: 'materialization/media/approved.png', sha256: 'sha256:approved', generator }
    const { files, figures } = planFigureRecut({ ...paper(WHOLE, { displayVariant: variant }), readFile: () => png })
    deepStrictEqual([files, figures[0].method, figures[0].shownSha256], [[], method, 'sha256:approved'])
  }
})

test('compile stops on a narrow frame; the reason counts for that exact box only', () => {
  const pixels = box(30, 30, 70, 100)
  const check = edgeReason => checkFigureEdges({ documents: [{ documentId: 'q', bytes: pdf }],
    trace: { pages: [{ key: 'q-p01', documentId: 'q', page: 1 }] }, figures: [{ key: 'q-p01', label: 'q-p01 figure a', region: NARROW, pixels, edgeReason }] })
  throws(() => check(), /q-p01 figure a: 图在框外还接着画（右边 \d+%），框窄了.*"box":\{"x":30,"y":30,"width":70,"height":100\}/u)
  check({ box: pixels, reason: '右边是另一张图' })
  throws(() => check({ box: { ...pixels, width: 71 }, reason: '右边是另一张图' }), /框窄了/u)
  equal(edgeExcused({ box: pixels, reason: 'fine' }, pixels), false)
})

test('decisions keep the agreed fields, and a low scan or an unapproved redraw is never final', () => {
  const figure = { mediaId: 'm', page: 1, use: 'content', method: 'recut', sourcePpi: 344, shownPpi: 344, originalSha256: 'a', shownSha256: 'b', edgesChecked: true, edgeReason: null }
  const status = change => figureDecisions({ paperId: 'p', sourceDigest: 's', candidateDigest: 'c', checkedAt: 't', figures: [{ ...figure, ...change }] }).figures[0].status
  deepStrictEqual([status({}), status({ sourcePpi: 143, shownPpi: 143 }), status({ method: 'redraw' }), status({ markErased: true }), status({ method: 'keep', shownPpi: null })],
    ['pending', 'pending', 'waiting-owner', 'waiting-owner', 'pending'])
  const decisions = figureDecisions({ paperId: 'p', sourceDigest: 's', candidateDigest: 'c', checkedAt: 't', figures: [figure] })
  deepStrictEqual(Object.keys(decisions), ['schemaVersion', 'paperId', 'sourceDigest', 'candidateDigest', 'checkedAt', 'figures', 'replaced'])
  deepStrictEqual(Object.keys(decisions.figures[0]), ['mediaId', 'page', 'use', 'method', 'status', 'sourcePpi', 'shownPpi', 'originalSha256', 'shownSha256',
    'figureBlockDigest', 'edgesChecked', 'textChecked', 'reason', 'ownerRef'])
  const figureBlock = { canvas: { width: 1, height: 1 } }
  const drawn = figureDecisions({ paperId: 'p', sourceDigest: 's', candidateDigest: 'c', checkedAt: 't', figures: [figure, { ...figure, mediaId: 'n' }], media: [{ mediaId: 'm', figureBlock }, { mediaId: 'n' }] })
  deepStrictEqual(drawn.figures.map(entry => [entry.method, entry.status, entry.figureBlockDigest]), [['figure-block', 'final', digestJson(figureBlock)], ['recut', 'pending', null]])
  equal(planFigureRecut(paper(WHOLE, {}, scan(150))).figures[0].shownPpi, 150)
  // A 96 ppi picture with white around it, larger than the frame, on a page of its own size and type.
  const placed = execFileSync('magick', ['-size', '300x300', 'xc:white', '-fill', 'black', '-draw', 'rectangle 60,60 240,240', '-density', '96', '-page', '595x842+100+300', 'pdf:-'])
  const inner = planFigureRecut(paper(box(0.22, 0.42, 0.28, 0.2), {}, placed)).figures[0]
  equal(inner.shownPpi < 200, true, JSON.stringify(inner))
})

test('an approval is a message of the Owner about this very picture', () => {
  const ownerRef = `cmsg_${'A1'.repeat(20)}`, shown = `sha256:${'b'.repeat(64)}`
  const figure = { mediaId: 'm', page: 1, use: 'content', method: 'redraw', textCheck: 'verified', sourcePpi: 344, shownPpi: 344, originalSha256: 'a', shownSha256: shown, edgesChecked: false, edgeReason: '量不出' }
  const refs = entry => ({ schemaVersion: 'figure-owner-refs-v1', figures: [{ mediaId: 'm', shownSha256: shown, ownerRef, ...entry }] })
  const decided = (change, entry) => applyOwnerRefs(figureDecisions({ paperId: 'p', figures: [{ ...figure, ...change }] }), refs(entry)).figures[0]
  const { status, textChecked, ownerRef: kept, markErased, edgesChecked } = decided({})
  deepStrictEqual([status, textChecked, kept, markErased, edgesChecked], ['final', true, ownerRef, undefined, false])
  deepStrictEqual([decided({ textCheck: null }).textChecked, decided({}, { shownSha256: 'old' }).status, decided({}, { mediaId: 'n' }).ownerRef], [false, 'waiting-owner', null])
  const erased = decided({ method: 'recut', markErased: true })
  deepStrictEqual([erased.status, erased.markErased, erased.textChecked], ['pending', true, true])
  // Only the Owner lets a cut stand as it is, for this very picture and with the reason.
  const stays = decided({ method: 'recut' }, { keepCut: '照片，重画会改脸' })
  deepStrictEqual([stays.status, stays.keepCut, decided({ method: 'recut' }).status], ['final', '照片，重画会改脸', 'pending'])
  match(figureOwnerRefsProblem(refs({ ownerRef: undefined, keepCut: '照片', edges: '四边留白' })), /Owner 点头/u)
  // What somebody saw on the page counts for the edges, not for the Owner; writing it twice changes nothing.
  const seen = decided({}, { ownerRef: undefined, edges: '四边都留白' })
  deepStrictEqual([seen.status, seen.edgesChecked, /边线：对着原页看过：四边都留白$/u.test(seen.reason)], ['waiting-owner', true, true])
  deepStrictEqual(applyOwnerRefs({ figures: [seen] }, refs({ ownerRef: undefined, edges: '四边都留白' })).figures[0], seen)
  deepStrictEqual([refs(), refs({ ownerRef: `https://claude.ai/code/project/chan_1?thread=${ownerRef}` })].map(figureOwnerRefsProblem), [null, null])
  for (const [file, problem] of [[refs({ ownerRef: `协调转述，见 ${ownerRef}` }), /Owner 本人那条消息/u], [refs({ shownSha256: 'b'.repeat(64) }), /sha256: 开头/u],
    [refs({ ownerRef: undefined }), /也没写 edges/u], [{ ...refs(), figures: [null] }, /第 1 条/u], [{}, /schemaVersion/u]]) match(figureOwnerRefsProblem(file), problem)
})

test('an approved cut has measured edges only in the known frame, and a mark on its page asks for the Owner', () => {
  const mark = { regionId: 'r', text: '公众号', region: box(0.35, 0.68, 0.1, 0.03) }
  const approve = (region, detail, marks = [mark], bytes = pdf) => {
    const start = paper(region, {}, bytes)
    start.evidence.documents[0].pages[0].observations = marks
    const plan = planCleanPicture(start, { detail: { mediaId: 'media:p:1', reason: '人工批准', ownerRef: '-', ...detail } })
    equal(plan.reason, undefined)
    const { files, figures: [figure] } = planFigureRecut({ ...start, materialization: plan.materialization, readFile: () => plan.bytes })
    const [decision] = figureDecisions({ paperId: 'p', figures: [figure] }).figures
    return [files.length, decision.status, decision.edgesChecked, decision.markErased]
  }
  const around = box(0.15, 0.15, 0.6, 0.6)
  // The mark painted over inside the frame: the range is known.
  deepStrictEqual(approve(around, { eraseMark: true }), [0, 'waiting-owner', true, true])
  // Widened in the same shape until it takes the mark in and paints it over.
  deepStrictEqual(approve(WHOLE, { region: around, added: ['公众号'], eraseMark: true }), [0, 'waiting-owner', false, true])
  deepStrictEqual(approve(WHOLE, { region: around }, []), [0, 'pending', false, undefined])
})

test('four figures make two sheets, and no working files stay', t => {
  const directory = mkdtempSync(path.join(tmpdir(), 'figure-sheets-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const { materialization, files } = planFigureRecut(paper(WHOLE))
  materialization.media = Array.from({ length: 4 }, () => materialization.media[0])
  deepStrictEqual(writeFigureSheets({ materialization, sourceBytes: () => pdf, readFile: () => files[0].bytes, directory }), ['sheet-1.png', 'sheet-2.png'])
  deepStrictEqual(readdirSync(directory).sort(), ['sheet-1.png', 'sheet-2.png'])
})

test('a batch worker may only look; looks and repairs are counted apart', () => {
  const recorded = change => repairRecorded({ outcome: { figuresChecked: true }, edits: null, oldEdits: [], changed: [], fast: 'w/fast/', ...change })
  deepStrictEqual([recorded({}), recorded({ changed: ['w/fast/a.json'] }), recorded({ changed: ['papers/p/m.json'] }), recorded({ outcome: {} }),
    recorded({ outcome: {}, edits: [{ target: 'a', reason: 'b' }] })], [true, true, false, false, true])
  const repairs = ['a', 'b', 'c'].map(stop => ({ stop }))
  deepStrictEqual([repairsSpent(repairs, 'd'), repairsSpent(repairs, `${FIGURES_LOOK}（1 张）`)], [true, false])
  // After --retry an old "I have looked" must not answer for the next pictures.
  deepStrictEqual([nextRepair({}), nextRepair({ repairStops: [{}] }),
    nextRepair({ repairStops: [], history: [{ repairStops: [{}, {}] }, { pendingProduction: 'x' }] })], [1, 2, 3])
})

test('after-proofread stops once for a look at the figures, and again when a frame or picture changes', t => {
  const paperId = `paper-synthetic-figure-recut-${process.pid}`
  const paperDir = path.join(import.meta.dirname, 'papers', paperId)
  const work = path.resolve(import.meta.dirname, '../../imports/ocr-proofread', paperId)
  equal(existsSync(paperDir) || existsSync(work), false)
  t.after(() => { for (const directory of [paperDir, work]) rmSync(directory, { recursive: true, force: true }) })
  const read = file => JSON.parse(readFileSync(file, 'utf8'))
  const write = (file, value) => {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value))
  }
  const { materialization, evidence } = paper(WHOLE, { pixelWidth: 100, pixelHeight: 100 })
  const materializationFile = path.join(paperDir, 'materialization/nck1-source-materialization-v1.json')
  const stateFile = path.join(work, 'fast/state.json')
  write(path.join(paperDir, 'config.json'), { listening: 'absent-by-exam-design' })
  write(path.join(paperDir, 'universal-source-manifest.json'), { documents: [{ documentId: 'q', path: 'source/q.pdf' }] })
  write(path.join(paperDir, 'source/q.pdf'), pdf)
  write(materializationFile, materialization)
  mkdirSync(path.join(paperDir, 'materialization/media'))
  write(path.join(paperDir, 'materialization/nck1-ocr-source-evidence-v1.json'), evidence)
  const completed = (names, result = {}) => Object.fromEntries(names.map(name => [name, { startedAt: 't', finishedAt: 't', seconds: 0, result }]))
  const before = ['flags-present', 'compile', 'ocr-review', 'materialize', 'chinese-numbering', 'presentation', 'figure-sizes']
  const after = ['subtitles-watermarks', 'spelling', 'verify', 'answer-check', 'build', 'round2-requests']
  write(stateFile, { paperId, steps: completed([...before, ...after]), background: {}, data: { summaryParts: [] } })
  const run = (...args) => spawnSync(process.execPath, [path.join(import.meta.dirname, 'fast-import.mjs'), 'after-proofread', paperId, ...args], { encoding: 'utf8' })
  const next = () => read(path.join(work, 'fast/next.json'))

  // Finished downstream before this step existed.
  const stale = run()
  equal(stale.status, 2, stale.stderr)
  match(stale.stderr, /要重建下游：.*--redo-from figure-recut/u)

  // A redo keeps the listening steps; they must not send the run back to the same redo.
  write(stateFile, { paperId, steps: completed([...before, 'asr-apple-rule-v2', 'listening-review']), background: {}, data: { summaryParts: [] } })
  // An open question of the composed text comes first and names what waits for it (BUB-667).
  write(materializationFile, { ...materialization, issues: [{ code: 'SYNTHETIC_BLANK_MISSING', message: 'blank 38' }] })
  const unresolved = run()
  equal(unresolved.status, 2, unresolved.stderr)
  match(unresolved.stderr, /SYNTHETIC_BLANK_MISSING[\s\S]*还没查到（要等上面的处理完）：题图、篇名和小标题、拼写、写作框、段落/u)
  equal(existsSync(path.join(work, 'fast/figure-recut')), false)
  write(materializationFile, materialization)

  const draftFile = path.join(work, 'drafts/q-1.json')
  const draft = width => ({ items: [{ kind: 'figure', figureRegion: { x: 0.1, y: 0.1, width, height: 0.2 } }] })
  write(draftFile, draft(0.5))
  const composed = read(stateFile)
  write(stateFile, { ...composed, data: { ...composed.data, compiledFrames: figureFramesDigest({ work }) } })
  // The flag cannot stand for pictures nobody was shown.
  const first = run('--issues-resolved', '--figures-checked')
  equal(first.status, 2, first.stderr)
  match(first.stderr, /需要处理：题图要看一遍（1 张/u)
  equal(existsSync(path.join(work, 'fast/figure-recut/sheet-1.png')), true)
  match(JSON.stringify(next()), /figure-recut\/sheet-1\.png/u)
  match(JSON.stringify(next()), /after-proofread \S+ --issues-resolved --figures-checked/u)
  equal(run().status, 2)

  // A frame moved in the draft after the look: the shown picture is still the old one, shown again or not.
  write(draftFile, draft(0.6))
  equal(run().status, 2)
  const moved = run('--figures-checked')
  equal(moved.status, 2, moved.stderr)
  match(moved.stderr, /题图框改过.*--redo-from compile/u)
  equal(read(stateFile).data.figuresChecked, undefined)
  write(draftFile, draft(0.5))

  // Seen: a cut is only what the figure is drawn from, so the run waits for a drawing (Owner 2026-12-24).
  const undrawn = run('--figures-checked')
  equal(undrawn.status, 2, undrawn.stderr)
  match(undrawn.stderr, /题图要做成原生或高清[\s\S]*还没做的（1 张/u)
  const [request] = read(path.join(work, 'fast/figure-block/request.json')).figures
  const block = { schemaVersion: 'figure-block-v1', canvas: request.canvas, fontSize: 10, stack: ['square'],
    parts: [{ id: 'square', kind: 'path', label: '方块', rect: { x: 0, y: 0, w: 100, h: 100 }, viewBox: { width: 100, height: 100 }, layers: [{ d: 'M10 10L89.7 10L89.7 89.7L10 89.7Z', fill: '#000' }] }] }
  const drawingFile = path.resolve(import.meta.dirname, '../..', request.writeTo)
  const draw = change => write(drawingFile, { schemaVersion: 'figure-drawing-v1', mediaId: request.mediaId, baseSha256: request.baseSha256, route: 'block', figureBlock: block, ...change })
  const small = structuredClone(block)
  small.parts[0].layers[0].d = 'M10 10L70 10L70 89.7L10 89.7Z'
  draw({ figureBlock: small })
  const wrong = run()
  equal(wrong.status, 2, wrong.stderr)
  match(wrong.stderr, /和原卷对不上的[\s\S]*线 新图少了/u)
  draw({})
  // The flag cannot stand for a drawing nobody was shown.
  const drawnFirst = run('--drawings-checked')
  equal(drawnFirst.status, 2, drawnFirst.stderr)
  match(drawnFirst.stderr, /需要处理：新题图要看一遍（1 张/u)
  equal(existsSync(path.join(work, 'fast/figure-block/drawing-1.png')), true)
  equal(read(materializationFile).media[0].figureBlock, undefined)
  // A drawing changed after the look is shown again.
  draw({ notes: [{ about: '线', reason: '改过' }], figureBlock: { ...block, fontSize: 11 } })
  equal(run('--drawings-checked').status, 2)
  draw({})
  equal(run().status, 2)

  // Seen too: the rest of the run goes on, and the decisions carry the verified digests.
  const state = read(stateFile)
  write(stateFile, { ...state, steps: { ...state.steps, 'figure-block': { startedAt: 't', finishedAt: 't', seconds: 0, result: { digest: 'none', figures: [] } } } })
  match(run().stderr, /题图装好以后又变了.*--redo-from figure-block/u)
  write(stateFile, state)
  const installed = run('--drawings-checked')
  // Synthetic data goes no further than the first step that reads real text.
  equal(Boolean(read(stateFile).steps['figure-block']?.finishedAt), true, installed.stderr)
  // A block edited in place is not what was seen: it stops, and the redo installs the drawing again after another look.
  const checked = read(materializationFile)
  write(materializationFile, { ...checked, media: checked.media.map(media => ({ ...media, figureBlock: small })) })
  match(run().stderr, /题图装好以后又变了/u)
  const redone = run('--redo-from', 'figure-block')
  match(redone.stderr, /新题图要看一遍/u)
  run('--drawings-checked')
  deepStrictEqual(read(materializationFile), checked)
  const drawnState = read(stateFile)
  write(stateFile, { ...drawnState, steps: { ...drawnState.steps, ...completed(after, { sourceDigest: 's', candidateDigest: 'c' }) } })
  const seen = run()
  equal(seen.status, 0, seen.stderr)
  const decisions = read(path.join(paperDir, 'signals/figure-decisions.json'))
  equal(decisions.figures[0].method, 'figure-block')
  deepStrictEqual(unfinishedFigures(read(materializationFile), decisions), [])
  equal(figureSubmitProblem(paperDir, 'p'), null)
  const bare = read(materializationFile)
  delete bare.media[0].figureBlock
  match(unfinishedFigures(bare, decisions)[0], /写结论之后换过/u)
  match(unfinishedFigures(bare, null)[0], /没有处理结论/u)
  // What a submission and a batch stop on.
  write(materializationFile, bare)
  match(figureSubmitProblem(paperDir, 'p'), /题图没处理完[\s\S]*写结论之后换过[\s\S]*after-proofread p；[^\n]*--redo-from figure-recut/u)
  write(materializationFile, checked)
  deepStrictEqual([decisions.sourceDigest, decisions.candidateDigest, decisions.figures[0].status, decisions.figures[0].shownSha256],
    ['s', 'c', 'final', read(materializationFile).media[0].displayVariant.sha256])
  equal(run().status, 0)

  // Hand-written approvals: a broken file stops, an entry about another picture is named, a finished paper still takes them.
  const refsFile = path.join(paperDir, 'signals/figure-owner-refs.json'), decisionsFile = path.join(paperDir, 'signals/figure-decisions.json')
  write(refsFile, '{')
  const broken = run()
  equal(broken.status, 2, broken.stderr)
  match(broken.stderr, /figure-owner-refs\.json 写得不对/u)
  const [shown] = decisions.figures
  const ownerRef = `cmsg_${'A1'.repeat(20)}`
  write(refsFile, { schemaVersion: 'figure-owner-refs-v1', figures: [{ mediaId: shown.mediaId, shownSha256: shown.shownSha256, ownerRef }, { mediaId: 'media:old', shownSha256: shown.shownSha256, ownerRef }] })
  const live = read(stateFile)
  write(stateFile, { ...live, data: { ...live.data, status: 'local_ready' } })
  write(decisionsFile, { ...decisions, figures: [{ ...shown, method: 'redraw', status: 'waiting-owner' }] })
  const late = run()
  equal(late.status, 0, late.stderr)
  match(late.stdout + late.stderr, /对不上，没有用.*media:old/u)
  deepStrictEqual([read(decisionsFile).figures[0].status, read(decisionsFile).figures[0].ownerRef], ['final', ownerRef])
  rmSync(refsFile)

  // An approved picture handled before it was measured and asked about.
  const old = structuredClone(live)
  delete old.steps['figure-recut'].result.figures[0].markErased
  old.data.figureCuts = []
  write(stateFile, old)
  const unmeasured = run()
  equal(unmeasured.status, 2, unmeasured.stderr)
  match(unmeasured.stderr, /旧版工具处理的.*--redo-from figure-recut/u)
  write(stateFile, live)

  const changed = read(materializationFile)
  changed.media[0].extraction.region.width = 0.51
  equal(figureBatchDigest(changed) === figureBatchDigest(read(materializationFile)), false)
  write(materializationFile, changed)
  const again = run('--figures-checked')
  equal(again.status, 2, again.stderr)
  match(again.stderr, /题图在重截后又变了/u)
})
