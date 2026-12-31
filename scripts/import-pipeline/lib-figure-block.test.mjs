import { execFileSync } from 'node:child_process'
import { deepStrictEqual, equal, match } from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { FIGURE_BLOCK_RULE, planFigureBlock } from './lib-figure-block.mjs'
import { classifyFindings, drawFigures } from './repair-from-walk.mjs'

const box = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
const day = number => ({ id: `day-${number}`, label: `October ${number}: Available`, outline: box((number - 25) * 50, 0, 50, 50) })
const block = (days = [25, 26]) => ({ schemaVersion: 'figure-block-v1', canvas: { width: 100, height: 50 }, fontSize: 28, stack: ['calendar'],
  parts: [{ id: 'calendar', kind: 'path', rect: { x: 0, y: 0, w: 100, h: 50 }, viewBox: { width: 100, height: 50 }, label: 'October 2024', layers: [{ d: 'M0 0L100 0L100 50L0 50Z', fill: '#474747' }], areas: days.map(day) }] })
const annotation = (kind, more) => ({ annotationId: `${kind}-q23`, kind, questionIds: ['q23'], sourceRanges: [{ paragraphId: 'p1', start: 0, end: 5 }], translationRanges: kind === 'answer-evidence' ? [{ paragraphId: 'p1', start: 0, end: 2 }] : [], ...more })
const lecture = () => ({ groups: { g: { teachingContent: { annotations: [annotation('answer-evidence', {}), annotation('distractor-evidence', { optionLabel: 'A' })] } } },
  questions: { q23: { optionAnalysis: [{ label: 'A', status: 'wrong', rationale: '写好的话', trapEvidence: { quote: 'see' } }, { label: 'C', status: 'correct', evidence: [{ quote: 'see the calendar' }] }] } } })
const media = more => ({ mediaId: 'm1', kind: 'figure', usage: 'content', alt: 'Calendar', pixelWidth: 1000, pixelHeight: 500, ...more })
const sources = more => ({ materialization: { groups: [], media: [media(more), media({ mediaId: 'm2' })] }, documents: { 'reading-a': lecture(), 'reading-b': { groups: {}, questions: {} } }, readBlock: file => { if (file !== '/calendar.json') throw new Error('no'); return block() } })
const finding = detail => ({ key: 'k', ruleId: FIGURE_BLOCK_RULE, route: 'repair', detail: { mediaId: 'm1', reason: '原卷第 3 页的日历能原生画', textChecked: true, block: block(), ...detail } })
const evidence = [{ questionId: 'q23', answer: ['day-26'], wrong: { A: ['day-25'] } }]

test('the picture gets its drawing and nothing else changes', () => {
  const given = sources()
  const planned = planFigureBlock(given, finding())
  deepStrictEqual(planned.materialization.media, [media({ figureBlock: block() }), media({ mediaId: 'm2' })])
  deepStrictEqual([planned.documents, planned.lectures, given], [given.documents, [], { ...sources(), readBlock: given.readBlock }])
  deepStrictEqual(planFigureBlock(sources(), finding({ block: '/calendar.json' })).materialization.media[0].figureBlock, block())
})

test('the lecture points at the parts, and its words stay as written', () => {
  const planned = planFigureBlock(sources(), finding({ evidence }))
  deepStrictEqual(planned.lectures, ['reading-a'])
  const { groups, questions } = planned.documents['reading-a']
  const [answer, wrong] = groups.g.teachingContent.annotations
  deepStrictEqual(answer.sourceRanges, [{ mediaId: 'm1', regionId: 'day-26' }])
  // The translation has no picture: its range stays on the sentence.
  deepStrictEqual(answer.translationRanges, annotation('answer-evidence').translationRanges)
  deepStrictEqual(wrong, { annotationId: 'distractor-q23:A', kind: 'distractor-evidence', questionIds: ['q23'], optionLabel: 'A', sourceRanges: [{ mediaId: 'm1', regionId: 'day-25' }], translationRanges: [] })
  deepStrictEqual(questions.q23.optionAnalysis, [{ label: 'A', status: 'wrong', rationale: '写好的话' }, { label: 'C', status: 'correct', evidence: [] }])
})

test('what was not checked, or cannot hold a drawing, is refused', () => {
  const refused = (detail, given = sources()) => planFigureBlock(given, finding(detail)).reason
  match(refused({ reason: 'redraw' }), /中文理由/u)
  match(refused({ textChecked: undefined }), /textChecked/u)
  match(refused({ mediaId: 'm9' }), /正文里的图/u)
  match(refused({}, sources({ usage: 'option' })), /正文里的图/u)
  match(refused({}, sources({ textRegions: [] })), /交人工/u)
  match(refused({ block: '/none.json' }), /读不到/u)
  match(refused({ block: { ...block(), stack: [] } }), /不合格/u)
  match(refused({ evidence: [{ questionId: 'q23', answer: [] }] }), /各自的部分/u)
  match(refused({ evidence: [{ questionId: 'q23', answer: ['day-9'] }] }), /没有这些部分：day-9/u)
  match(refused({ evidence: [{ questionId: 'q24', answer: ['day-26'] }] }), /唯一一处/u)
  match(refused({ evidence: [{ ...evidence[0], wrong: { D: ['day-25'] } }] }), /没有这些错项：D/u)
  const shared = sources()
  shared.documents['reading-a'].groups.g.teachingContent.annotations[0].questionIds.push('q24')
  match(refused({ evidence }, shared), /和别的题写在一起/u)
})

test('an earlier, wider cut gets white paper until it has the shape of the block', () => {
  const magick = (args, input) => execFileSync('magick', args, { input, maxBuffer: 1e7 })
  const cut = magick(['-size', '200x95', 'xc:black', 'png24:-']), path = 'materialization/media/m1--clean-1.png'
  const given = generator => ({ ...sources({ displayVariant: { path, sha256: sha256(cut), byteLength: cut.length, generator, textCheck: 'verified' } }), readFile: () => cut })
  const planned = planFigureBlock(given('page-crop'), finding({ padRecut: true }))
  const { bytes } = planned.picture
  deepStrictEqual([planned.picture.path, planned.materialization.media[0].displayVariant], [path, { path, sha256: sha256(bytes), byteLength: bytes.length, generator: 'page-crop', textCheck: 'verified' }])
  equal(magick(['png:-', '-format', '%w %h', 'info:'], bytes).toString(), '200 100')
  // The cut stays where it was, at the top; the new rows are white.
  equal(magick(['png:-', '-scale', '1x20!', '-colorspace', 'gray', '-depth', '8', 'gray:-'], bytes).toString('hex'), '00'.repeat(19) + 'ff')
  match(planFigureBlock(given('codex-cli'), finding({ padRecut: true })).reason, /重截过/u)
  const tall = magick(['-size', '200x200', 'xc:black', 'png24:-'])
  match(planFigureBlock({ ...given('page-crop'), readFile: () => tall }, finding({ padRecut: true })).reason, /超过 10%/u)
  match(planFigureBlock({ ...given('page-crop'), readFile: () => Buffer.from('no') }, finding({ padRecut: true })).reason, /不是 PNG/u)
  match(planFigureBlock(given('page-crop'), finding({ padRecut: 'true' })).reason, /只能写 true/u)
  const narrow = magick(['-size', '190x100', 'xc:black', 'png24:-'])
  const right = planFigureBlock({ ...given('page-crop'), readFile: () => narrow }, finding({ padRecut: true })).picture.bytes
  equal(magick(['png:-', '-scale', '20x1!', '-colorspace', 'gray', '-depth', '8', 'gray:-'], right).toString('hex'), '00'.repeat(19) + 'ff')
})

test('a second drawing may not drop a part a lecture points at', () => {
  const first = planFigureBlock(sources(), finding({ evidence }))
  match(planFigureBlock(first, finding({ block: block([25]) })).reason, /没有的部分：day-26/u)
  equal(planFigureBlock(first, finding({ block: block([25, 26]) })).reason, undefined)
})

test('a wrong option left out the second time keeps its mark', () => {
  const given = sources()
  given.documents['reading-a'].questions.q23.optionAnalysis.push({ label: 'B', status: 'wrong', rationale: '写好的话', trapEvidence: { quote: 'see' } })
  const first = planFigureBlock(given, finding({ evidence: [{ ...evidence[0], wrong: { A: ['day-25'], B: ['day-26'] } }] }))
  const again = planFigureBlock(first, finding({ evidence: [{ ...evidence[0], wrong: { A: ['day-26'] } }] }))
  const marks = again.documents['reading-a'].groups.g.teachingContent.annotations.filter(entry => entry.kind === 'distractor-evidence')
  deepStrictEqual(Object.fromEntries(marks.map(entry => [entry.optionLabel, entry.sourceRanges.map(range => range.regionId)])), { A: ['day-26'], B: ['day-26'] })
  equal(marks.length, 2)
})

test('the repair writes the drawing, keeps the confirmed text and rebinds the review', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'eqb-figure-block-'))
  try {
    mkdirSync(path.join(directory, 'materialization'))
    const at = file => path.join(directory, file)
    const [materializationFile, confirmationFile] = ['materialization/nck1-source-materialization-v1.json', 'materialization/nck1-ocr-source-confirmation-v1.json']
    const { materialization, documents } = sources()
    for (const [file, value] of [[materializationFile, materialization], [confirmationFile, { documents: [] }], ['spelling-review-v1.json', { targets: [] }]]) writeFileSync(at(file), JSON.stringify(value))
    const confirmed = readFileSync(at(confirmationFile))
    const fixed = [], skipped = []
    const [entry] = drawFigures({ bundle: directory, plan: classifyFindings({ findings: [finding({ evidence })] }), documents, fixed, skipped })
    deepStrictEqual([fixed, skipped, entry.lectures, entry.targets], [['k'], [], ['reading-a'], ['/media/m1/figureBlock']])
    deepStrictEqual(JSON.parse(readFileSync(at(materializationFile), 'utf8')).media[0].figureBlock, block())
    deepStrictEqual(readFileSync(at(confirmationFile)), confirmed)
    equal(JSON.parse(readFileSync(at('spelling-review-v1.json'), 'utf8')).materializationSha256, sha256(readFileSync(at(materializationFile))))
    equal(documents['reading-a'].groups.g.teachingContent.annotations[0].sourceRanges[0].regionId, 'day-26')
    drawFigures({ bundle: directory, plan: { figures: [finding(), finding()] }, documents, fixed, skipped })
    match(skipped[0].reason, /写了两条/u)
    // A padded cut is written back under its own name and declared, or the repair stops on a changed file.
    const cut = 'materialization/media/m1--clean-1.png', bytes = execFileSync('magick', ['-size', '200x95', 'xc:black', 'png24:-'])
    mkdirSync(path.dirname(at(cut)), { recursive: true })
    writeFileSync(at(cut), bytes)
    const held = JSON.parse(readFileSync(at(materializationFile), 'utf8'))
    held.media[0].displayVariant = { path: cut, sha256: sha256(bytes), byteLength: bytes.length, generator: 'page-crop', textCheck: 'verified' }
    writeFileSync(at(materializationFile), JSON.stringify(held))
    const review = JSON.parse(readFileSync(at('spelling-review-v1.json'), 'utf8'))
    writeFileSync(at('spelling-review-v1.json'), JSON.stringify({ ...review, materializationSha256: sha256(readFileSync(at(materializationFile))) }))
    const [padded] = drawFigures({ bundle: directory, plan: { figures: [finding({ padRecut: true })] }, documents, fixed, skipped })
    deepStrictEqual([skipped.slice(2), padded?.added], [[], [cut]])
    equal(JSON.parse(readFileSync(at(materializationFile), 'utf8')).media[0].displayVariant.sha256, sha256(readFileSync(at(cut))))
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
