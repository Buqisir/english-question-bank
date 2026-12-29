import { deepStrictEqual, equal, match, throws } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { validDisplayVariant } from '../../shared/paper-canonical/richContent.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { cleanPicturePath, pageDensity, planCleanPicture } from './lib-clean-picture.mjs'
import { freezeWithReplan, planWithoutEdition } from './lib-freeze-replan.mjs'
import { cleanPictures, declaredPageLimits, judgedPartChanged, rebindConfirmation, writeMarks, writeSource } from './repair-from-walk.mjs'

// A page of 100 x 100 points: a logo on the left, the mark (its ink starts before the OCR box), a label below.
const draw = more => execFileSync('magick', ['-size', '400x400', 'xc:white', '-fill', 'black', '-draw', 'rectangle 84,118 94,142', '-draw', 'rectangle 101,122 182,138',
  '-draw', 'rectangle 180,182 200,196', ...more, '-density', '288', 'pdf:-'])
const pdf = draw([])
const box = (x, y, width, height) => ({ x, y, width, height })
const word = (text, x, y, width) => ({ text, region: box(x, y, width, 0.05) })
const paper = (more = []) => ({
  materialization: { documents: [{ documentId: 'q', sha256: sha256(pdf) }], media: [{ mediaId: 'media:p:1', usage: 'content', kind: 'figure',
    extraction: { kind: 'pdf_crop', documentId: 'q', page: 1, region: box(0.2, 0.2, 0.4, 0.4) }, presentation: { widthRatio: 0.5 } }] },
  evidence: { documents: [{ documentId: 'q', pages: [{ page: 1, observations: [
    word('微信', 0.26, 0.3, 0.03), word('公众', 0.3, 0.3, 0.03), word('号', 0.34, 0.3, 0.02), word('IAI', 0.37, 0.3, 0.03), word('English', 0.41, 0.3, 0.05),
    word('Price', 0.3, 0.45, 0.1), word('English', 0.45, 0.45, 0.05), word('Title', 0.3, 0.12, 0.1), ...more] }] }] },
  sourceBytes: () => pdf,
})
const detail = { mediaId: 'media:p:1', reason: '换成干净的图' }
const run = (change, sources = paper()) => planCleanPicture(sources, { detail: { ...detail, ...change } })
const white = (bytes, x, y) => /white|255/u.test(execFileSync('magick', ['png:-', '-format', `%[pixel:p{${x},${y}}]`, 'info:'], { input: bytes, encoding: 'utf8' }))

test('only the mark is painted over, on a display version; the source crop stays (BUB-616)', () => {
  const sources = paper()
  const { materialization, bytes, path: file, basis } = run({ eraseMark: true, ownerRef: 'card' }, sources)
  const [media] = materialization.media
  equal(validDisplayVariant(media.displayVariant), true)
  deepStrictEqual([media.displayVariant.path, media.displayVariant.sha256, media.displayVariant.generator], [file, sha256(bytes), 'page-crop'])
  deepStrictEqual([media.extraction, media.presentation], [paper().materialization.media[0].extraction, { widthRatio: 0.5 }])
  // 400 px a page, the crop starts at 80: the logo at 4..14 and the label stay, the mark at 21..102 goes.
  deepStrictEqual([white(bytes, 22, 50), white(bytes, 60, 50), white(bytes, 101, 50), white(bytes, 9, 50), white(bytes, 110, 110)], [true, true, true, false, false])
  match(basis, /盖掉的标记：微信 公众 号 IAI English（Owner 批准：card）$/u)
  deepStrictEqual(sources.materialization, paper().materialization)
})

test('a cut takes the resolution of the scan on its page, and never replaces a redrawn picture', () => {
  const scan = density => execFileSync('magick', ['-size', '400x400', 'xc:white', '-density', String(density), 'pdf:-'])
  deepStrictEqual([pageDensity(pdf, 1), pageDensity(scan(344), 1), pageDensity(scan(900), 1)], [288, 344, 600])
  // A small picture on a page of vectors says nothing about the page.
  const icon = execFileSync('magick', ['-size', '100x100', 'xc:black', '-density', '90', '-page', '595x842+50+50', 'pdf:-'])
  equal(pageDensity(icon, 1), 300)
  const fine = paper()
  fine.materialization.media[0].extraction.density = 576
  match(execFileSync('magick', ['png:-', '-format', '%w', 'info:'], { input: run({ region: box(0.2, 0.2, 0.4, 0.4) }, fine).bytes, encoding: 'utf8' }), /^320$/u)
  const whole = run({ region: box(0.2, 0.2, 0.4, 0.4) })
  equal(whole.materialization.media[0].presentation.widthRatio, 0.5)
  const redrawn = paper()
  redrawn.materialization.media[0].displayVariant = { generator: 'codex-cli' }
  match(run({ region: box(0.2, 0.2, 0.4, 0.4) }, redrawn).reason, /重画版/u)
  const twice = paper()
  twice.materialization.media[0].displayVariant = { generator: 'page-crop' }
  for (const again of [{ region: box(0.2, 0.2, 0.4, 0.4) }, { region: box(0.15, 0.2, 0.5, 0.4) }, { eraseMark: true, ownerRef: 'card' }]) match(run(again, twice).reason, /已经重截过/u)
})

test('a wider cut keeps the printed size, and names what it brings in or leaves out', () => {
  const wide = { region: box(0.1, 0.1, 0.6, 0.6) }
  match(run(wide).reason, /detail\.added：Title/u)
  const { materialization, basis } = run({ ...wide, added: ['Title'] })
  equal(materialization.media[0].presentation.widthRatio, 0.75)
  match(basis, /补回的字：Title/u)
  const stray = paper([word('Below', 0.3, 0.19, 0.1)])
  match(run({ region: box(0.2, 0.219, 0.4, 0.381) }, stray).reason, /detail\.dropped：Below/u)
  equal(run({ region: box(0.2, 0.219, 0.4, 0.381), dropped: ['Below'] }, stray).reason, undefined)
})

test('an option picture in a measured box keeps its range', () => {
  const option = figureLayout => { const sources = paper(); sources.materialization.groups = [{ questions: [{ ...figureLayout, options: [{ figure: { mediaId: 'media:p:1' } }] }] }]; return sources }
  const wide = { region: box(0.1, 0.1, 0.6, 0.6), added: ['Title'] }
  match(run(wide, option({ figureLayout: { intent: {} } })).reason, /换范围会拉扁/u)
  equal(run({ region: box(0.2, 0.2, 0.4, 0.4) }, option({ figureLayout: { intent: {} } })).reason, undefined)
  equal(run(wide, option({})).reason, undefined)
})

test('a new range may leave out plain white paper of any width, never ink', () => {
  // The ink nearest the left edge starts at 84 of 400; the old range starts at 0.1.
  const roomy = paper()
  Object.assign(roomy.materialization.media[0].extraction, { region: box(0.1, 0.2, 0.5, 0.4) })
  Object.assign(roomy.materialization.media[0], { pixelWidth: 200, pixelHeight: 160 })
  const tight = run({ region: box(0.21, 0.29, 0.4, 0.31) }, roomy)
  deepStrictEqual([tight.reason, tight.materialization.media[0].presentation.widthRatio], [undefined, 0.4])
  match(run({ region: box(0.22, 0.29, 0.4, 0.31) }, roomy).reason, /有墨迹/u)
  // Ink reaches 200 of 400 to the right, from 118 down to 196: a cut inside it on any side is refused.
  for (const region of [box(0.1, 0.31, 0.5, 0.29), box(0.1, 0.2, 0.39, 0.4), box(0.1, 0.2, 0.5, 0.28)]) {
    const lost = roomy.evidence.documents[0].pages[0].observations.filter(({ region: at }) => {
      const [x, y] = [at.x + at.width / 2, at.y + at.height / 2]
      return y > 0.2 && (x < region.x || x > region.x + region.width || y < region.y || y > region.y + region.height)
    }).map(({ text }) => text)
    match(run({ region, dropped: lost }, roomy).reason, /有墨迹/u)
  }
  // The right half of a page an odd number of pixels wide: start and width both round up.
  const half = drawing => {
    const bytes = execFileSync('magick', ['-size', '401x401', 'xc:white', '-fill', 'black', '-draw', drawing, '-density', '288', 'pdf:-'])
    const next = paper()
    Object.assign(next.materialization.media[0].extraction, { region: box(0.5, 0.2, 0.5, 0.4) })
    next.materialization.documents[0].sha256 = sha256(bytes)
    return run({ region: box(0.6, 0.2, 0.4, 0.4) }, { ...next, sourceBytes: () => bytes }).reason
  }
  match(half('rectangle 215,180 225,190'), /有墨迹/u)
  equal(half('rectangle 300,100 380,220'), undefined)
  // A tint is part of the picture, however pale.
  for (const tint of ['#ffff99', '#eaf6ea', '#f5f5f5']) {
    const bytes = draw(['-fill', tint, '-draw', 'rectangle 44,84 70,236'])
    const tinted = { ...roomy, materialization: { ...roomy.materialization, documents: [{ documentId: 'q', sha256: sha256(bytes) }] }, sourceBytes: () => bytes }
    match(run({ region: box(0.21, 0.29, 0.4, 0.31) }, tinted).reason, /有墨迹/u)
  }
  match(run({ region: box(0.7, 0.29, 0.2, 0.31), dropped: roomy.evidence.documents[0].pages[0].observations.slice(0, 7).map(({ text }) => text) }, roomy).reason, /没有包住/u)
  match(run({ region: box(0.21, 0.29, 0.4, 0.31) }, { ...roomy, sourceBytes: () => Buffer.from('x') }).reason, /登记的不同/u)
  const file = execFileSync('magick', ['-size', '800x620', 'xc:gray', 'png:-'])
  const redrawn = { redrawn: { file: '/x.png', sha256: sha256(file) }, ownerRef: 'card' }
  const swapped = run({ ...redrawn, region: box(0.21, 0.29, 0.4, 0.31) }, { ...roomy, redrawnBytes: () => file })
  deepStrictEqual([swapped.reason, swapped.materialization.media[0].presentation.widthRatio], [undefined, 0.4])
  match(run({ ...redrawn, region: box(0.22, 0.29, 0.4, 0.31) }, { ...roomy, redrawnBytes: () => file }).reason, /有墨迹/u)
})

test('a cut that loses the drawing, or a mark that cannot be told apart, is refused', () => {
  match(run({ region: box(0.2, 0.2, 0.2, 0.2), dropped: ['Price', 'English'], added: [] }).reason, /detail\.dropped|没有包住/u)
  match(run({}).reason, /没写明/u)
  const sources = paper()
  sources.evidence.documents[0].pages[0].observations.splice(0, 5)
  match(run({ eraseMark: true, ownerRef: 'card' }, sources).reason, /没有 OCR 读出来的公众号标记/u)
  match(run({ eraseMark: true, ownerRef: 'card' }, paper([word('Close', 0.3, 0.31, 0.05)])).reason, /会伤到：Close/u)
  const joined = draw(['-draw', 'rectangle 40,128 110,132'])
  const drawn = { ...paper(), sourceBytes: () => joined }
  drawn.materialization.documents[0].sha256 = sha256(joined)
  match(run({ eraseMark: true, ownerRef: 'card' }, drawn).reason, /连着图上别的东西/u)
  // Ink OCR did not read: a block between two words of the mark, a rule right below it, a tinted ground.
  const printed = (bytes, sources = paper()) => { sources.materialization.documents[0].sha256 = sha256(bytes); return { ...sources, sourceBytes: () => bytes } }
  const apart = paper()
  for (const [index, x] of [[3, 0.45], [4, 0.49]]) apart.evidence.documents[0].pages[0].observations[index].region.x = x
  match(run({ eraseMark: true, ownerRef: 'card' }, printed(draw(['-draw', 'rectangle 150,120 176,140']), apart)).reason, /隔得太开/u)
  match(run({ eraseMark: true, ownerRef: 'card' }, printed(draw(['-draw', 'rectangle 82,141 230,143']))).reason, /连着图上别的东西/u)
  match(run({ eraseMark: true, ownerRef: 'card' }, printed(draw(['-fill', 'rgb(255,230,150)', '-draw', 'rectangle 80,80 240,240', '-fill', 'black', '-draw', 'rectangle 101,122 182,138']))).reason, /连着图上别的东西/u)
  match(run({ eraseMark: true, ownerRef: 'card' }, { ...paper(), sourceBytes: () => Buffer.from('x') }).reason, /登记的不同/u)
  // One word's OCR box touches the rule below; the mark goes and the rule stays.
  const tall = paper()
  tall.evidence.documents[0].pages[0].observations[2].region.height = 0.0625
  const ruled = run({ eraseMark: true, ownerRef: 'card' }, printed(draw(['-draw', 'rectangle 82,145 230,147']), tall))
  deepStrictEqual([ruled.reason, white(ruled.bytes, 60, 50), white(ruled.bytes, 60, 66)], [undefined, true, false])
  // Two words a little lower, with white between them and the rest: one box cannot take them all.
  const uneven = paper()
  for (const index of [3, 4]) uneven.evidence.documents[0].pages[0].observations[index].region.y = 0.345
  match(run({ eraseMark: true, ownerRef: 'card' }, printed(execFileSync('magick', ['-size', '400x400', 'xc:white', '-fill', 'black', '-draw', 'rectangle 101,122 142,134',
    '-draw', 'rectangle 148,144 182,156', '-density', '288', 'pdf:-']), uneven)).reason, /盖不全/u)
  match(run({ eraseMark: true }).reason, /detail\.ownerRef/u)
  const quoted = paper()
  quoted.materialization.media[0].textRegions = [{}]
  match(run({ region: box(0.15, 0.2, 0.5, 0.4) }, quoted).reason, /按位置/u)
})

test('a redrawn picture goes in as the very file the Owner approved, and the source crop stays', () => {
  const png = size => execFileSync('magick', ['-size', size, 'xc:gray', 'png:-'])
  const file = png('320x321')
  const sources = (bytes = file) => {
    const next = { ...paper(), redrawnBytes: name => { if (name !== '/x.png') throw new Error('ENOENT'); return bytes } }
    Object.assign(next.materialization.media[0], { pixelWidth: 200, pixelHeight: 200 })
    return next
  }
  const swap = (change = {}, bytes = file) => run({ redrawn: { file: '/x.png', sha256: sha256(bytes) }, ownerRef: 'card', ...change }, sources(bytes))
  const { materialization, bytes, path: name, basis } = swap()
  const [media] = materialization.media
  equal(validDisplayVariant(media.displayVariant), true)
  deepStrictEqual([bytes, media.displayVariant.path, media.displayVariant.sha256, media.displayVariant.generator], [file, name, sha256(file), 'codex-cli'])
  deepStrictEqual([media.extraction, media.presentation], [paper().materialization.media[0].extraction, { widthRatio: 0.5 }])
  match(basis, /Owner 批准：card/u)
  // Finer than 600 ppi in print, 0.56 inches wide: made smaller in the same shape, the same way every time, and said so.
  const fine = png('800x804')
  const [small, again] = [swap({}, fine), swap({}, fine)]
  const shown = small.materialization.media[0].displayVariant
  deepStrictEqual([Buffer.from(small.bytes).readUInt32BE(16), Buffer.from(small.bytes).readUInt32BE(20), shown.sha256, shown.path, shown.byteLength], [333, 335, sha256(small.bytes), small.path, small.bytes.byteLength])
  equal(sha256(again.bytes), shown.sha256)
  match(small.basis, new RegExp(`从 800 像素宽缩到 333（600 ppi），画面不变；原文件 ${sha256(fine)}$`, 'u'))
  match(swap({ ownerRef: ' ' }).reason, /detail\.ownerRef/u)
  match(swap({ redrawn: { file: '/x.png', sha256: sha256(png('800x800')) } }).reason, /不是同一个文件/u)
  match(swap({ redrawn: { file: '/y.png', sha256: sha256(file) } }).reason, /读不到/u)
  match(swap({ eraseMark: true }).reason, /分开写/u)
  // Redrawn over a wider range: its own shape, its words named, the printed size kept.
  const wide = { region: box(0.1, 0.1, 0.6, 0.5), added: ['Title'] }
  const wider = swap(wide, png('900x750'))
  deepStrictEqual([wider.reason, wider.materialization.media[0].presentation.widthRatio], [undefined, 0.75])
  match(wider.basis, /补回的字：Title/u)
  match(swap(wide).reason, /长宽比/u)
  match(swap({ added: ['Ghost'] }).reason, /detail\.added/u)
  // One file: magick stamps the time, so a second call may differ.
  const wideFile = png('900x750')
  const full = sources(wideFile)
  full.materialization.media[0].presentation.widthRatio = 0.9
  match(run({ redrawn: { file: '/x.png', sha256: sha256(wideFile) }, ownerRef: 'card', ...wide }, full).basis, /原来的 74%/u)
  match(swap({ region: wide.region }, png('900x750')).reason, /detail\.added：Title/u)
  match(swap({}, png('800x700')).reason, /长宽比/u)
  match(swap({}, png('100x100')).reason, /还小/u)
  match(swap({}, execFileSync('magick', ['-size', '800x800', 'xc:gray', 'jpg:-'])).reason, /PNG/u)
  match(swap({}, Buffer.from('not a picture')).reason, /PNG/u)
  match(swap({}, file.subarray(0, file.length - 30)).reason, /文件坏了/u)
  for (const [field, value, why] of [['textRegions', [{}], /按位置/u], ['figureBlock', {}, /按位置/u], ['displayVariant', { generator: 'page-crop' }, /已经重截过/u]]) {
    const changed = sources()
    changed.materialization.media[0][field] = value
    match(run({ redrawn: { file: '/x.png', sha256: sha256(file) }, ownerRef: 'card' }, changed).reason, why)
  }
  const kept = sources()
  kept.materialization.media[0].displayVariant = { generator: 'codex-cli' }
  match(run({ redrawn: { file: '/x.png', sha256: sha256(file) }, ownerRef: 'card' }, kept).reason, /重画版/u)
})

test('the repair writes the picture beside the source crop and rebinds the review', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'clean-picture-'))
  try {
    const at = file => path.join(directory, file)
    const sources = paper()
    for (const folder of ['materialization/media', 'source']) mkdirSync(at(folder), { recursive: true })
    const [materializationFile, confirmationFile] = ['materialization/nck1-source-materialization-v1.json', 'materialization/nck1-ocr-source-confirmation-v1.json']
    writeFileSync(at('source/q.pdf'), pdf)
    for (const [file, value] of [[materializationFile, sources.materialization], [confirmationFile, { documents: [] }],
      ['materialization/nck1-ocr-source-evidence-v1.json', sources.evidence], ['spelling-review-v1.json', { targets: [] }], ['writing-givens-review-v1.json', { groups: ['kept'], materializationSha256: 'old' }]]) writeFileSync(at(file), JSON.stringify(value))
    const finding = { key: 'k', detail: { ...detail, eraseMark: true, ownerRef: 'card' } }
    const fixed = [], skipped = []
    const [entry] = cleanPictures({ bundle: directory, plan: { pictures: [finding] }, fixed, skipped })
    deepStrictEqual([fixed, skipped, existsSync(at(entry.added[0]))], [['k'], [], true])
    equal(JSON.parse(readFileSync(at('spelling-review-v1.json'), 'utf8')).materializationSha256, sha256(readFileSync(at(materializationFile))))
    // Given writing text names paragraphs, not pictures: it follows the new source and keeps its content.
    deepStrictEqual(JSON.parse(readFileSync(at('writing-givens-review-v1.json'), 'utf8')), { groups: ['kept'], materializationSha256: sha256(readFileSync(at(materializationFile))) })
    // Another word in a paragraph: nothing is written.
    const files = [materializationFile, confirmationFile, 'spelling-review-v1.json', 'writing-givens-review-v1.json']
    const written = () => files.map(file => sha256(readFileSync(at(file))))
    const kept = written()
    throws(() => writeSource(directory, { materialization: { ...JSON.parse(readFileSync(at(materializationFile), 'utf8')), groups: [{ groupId: 'changed' }] }, confirmation: { documents: [] }, review: { targets: ['x'] } }), /作文框给定内容绑着旧的正文/u)
    deepStrictEqual(written(), kept)
    // A cut names the one text it shortened; a second text changed along with it is still refused.
    const essay = (officialModelAnswer, prompt) => ({ ...JSON.parse(readFileSync(at(materializationFile), 'utf8')), groups: [{ writingTask: { officialModelAnswer, prompt } }] })
    const cut = '/groups/0/writingTask/officialModelAnswer'
    const before = readFileSync(at(materializationFile))
    writeFileSync(at(materializationFile), JSON.stringify(essay('Dear Alan, 评分标准', '写信')))
    throws(() => writeSource(directory, { materialization: essay('Dear Alan,', '回信'), confirmation: null, review: { targets: [] }, cut }), /正文不能动/u)
    writeSource(directory, { materialization: essay('Dear Alan,', '写信'), confirmation: null, review: { targets: [] }, cut })
    equal(JSON.parse(readFileSync(at(materializationFile), 'utf8')).groups[0].writingTask.officialModelAnswer, 'Dear Alan,')
    writeFileSync(at(materializationFile), before)
    // A redrawn picture is read from the disk of the machine that runs the repair.
    const redrawn = execFileSync('magick', ['-size', '320x320', 'xc:gray', 'png:-'])
    writeFileSync(at('redrawn.png'), redrawn)
    const fresh = structuredClone(sources.materialization)
    // The import had cut this figure again; its picture leaves the paper with the swap.
    const oldCut = cleanPicturePath(fresh.media[0].mediaId, fresh.media[0].extraction.region)
    Object.assign(fresh.media[0], { pixelWidth: 200, pixelHeight: 200, displayVariant: { generator: 'page-crop', path: oldCut } })
    writeFileSync(at(oldCut), redrawn)
    writeFileSync(at(materializationFile), JSON.stringify(fresh))
    const [swapped] = cleanPictures({ bundle: directory, plan: { pictures: [{ key: 'r', detail: { ...detail, ownerRef: 'card', redrawn: { file: at('redrawn.png'), sha256: sha256(redrawn) } } }] }, fixed, skipped })
    deepStrictEqual([fixed.at(-1), readFileSync(at(swapped.added[0]))], ['r', redrawn])
    deepStrictEqual([entry.removed, swapped.removed, existsSync(at(oldCut))], [[], [oldCut], false])
    cleanPictures({ bundle: directory, plan: { pictures: [finding, finding] }, fixed, skipped })
    match(skipped[0].reason, /写了两条/u)
    rmSync(at(confirmationFile))
    equal(cleanPictures({ bundle: directory, plan: { pictures: [finding] }, fixed, skipped }).length, 0)
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('option labels read from a picture follow the new text; version 2 carries its measured layout along', () => {
  const [v1, v2] = ['v1', 'v2'].map(version => ({ schemaVersion: `reading-in-image-option-labels-${version}`, groupId: 'g', questionId: version, confirmationDigest: 'old' }))
  const measurement = { questionId: 'v2', labelEvidence: { kind: 'k', decisionDigest: digestJson(v2) } }
  const intent = { questionId: 'v2', placements: ['kept'], measurementEvidence: { evidenceDigest: digestJson(measurement) }, intentDigest: 'old' }
  const groups = [{ groupId: 'g', questions: [{ questionId: 'v1', figureLayout: 'own' }, { questionId: 'v2', stem: 'kept', figureLayout: { intent, measurementEvidenceBody: measurement } }] }, { groupId: 'other' }]
  const next = rebindConfirmation({ inImageOptionLabels: [v1, v2], groups }, 's', 'new')
  deepStrictEqual(next.inImageOptionLabels.map(entry => entry.confirmationDigest), ['new', 'new'])
  deepStrictEqual([next.groups[0].questions[0], next.groups[1]], [groups[0].questions[0], groups[1]])
  const { stem, figureLayout } = next.groups[0].questions[1]
  const { intentDigest, ...rest } = figureLayout.intent
  deepStrictEqual([stem, rest.placements, figureLayout.measurementEvidenceBody.labelEvidence.decisionDigest, rest.measurementEvidence.evidenceDigest, intentDigest],
    ['kept', ['kept'], digestJson(next.inImageOptionLabels[1]), digestJson(figureLayout.measurementEvidenceBody), digestJson(rest)])
})

test('answer-book figures and version 2 option labels follow a new confirmation only while the part they judged is the same', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'judged-part-'))
  try {
    const at = file => path.join(directory, file)
    const [materializationFile, confirmationFile] = ['materialization/nck1-source-materialization-v1.json', 'materialization/nck1-ocr-source-confirmation-v1.json']
    mkdirSync(at('materialization'))
    const put = (file, value) => writeFileSync(at(file), JSON.stringify(value))
    const confirmation = (paperWord, optionWord, answerWord) => ({ documents: [
      { documentId: 'q', pages: [{ page: 1, text: paperWord }, { page: 2, text: optionWord }] }, { documentId: 'a', pages: [{ page: 1, text: answerWord }] }] })
    const materialization = { documents: [{ documentId: 'q', sha256: 'Q' }, { documentId: 'a', sha256: 'A' }],
      inImageOptionLabels: [{ schemaVersion: 'reading-in-image-option-labels-v2', parentSource: { documentId: 'q', page: 2 } }] }
    put(materializationFile, materialization)
    put(confirmationFile, confirmation('old', 'A B', 'key'))
    put('source-references-v1.json', { figureExclusions: [{ sourceDocumentSha256: 'A', figureId: 'f', reason: 'kept', confirmationDigest: 'old' }] })
    equal(judgedPartChanged(directory, confirmation('new', 'A B', 'key')), null)
    match(judgedPartChanged(directory, confirmation('new', 'A B', 'another')), /答案册的确认稿变了/u)
    match(judgedPartChanged(directory, confirmation('new', 'A C', 'key')), /选项图所在那一页/u)
    // A declaration whose document is gone is never carried.
    put(materializationFile, { documents: [] })
    match(judgedPartChanged(directory, confirmation('old', 'A B', 'key')), /答案册/u)
    // The same page: only the digest is renewed. A changed answer book writes nothing.
    const plain = { documents: materialization.documents }
    put(materializationFile, plain)
    const kept = readFileSync(at('source-references-v1.json'), 'utf8')
    throws(() => writeSource(directory, { materialization: plain, confirmation: confirmation('new', 'A B', 'another'), review: { targets: [] } }), /答案册/u)
    equal(readFileSync(at('source-references-v1.json'), 'utf8'), kept)
    const next = confirmation('new', 'A B', 'key')
    writeSource(directory, { materialization: { ...plain, paragraphJoins: [{ confirmationSha256: 'old' }] }, confirmation: next, review: { targets: [] } })
    // A joined paragraph names the confirmed text it was read from, so it names the new one too.
    equal(JSON.parse(readFileSync(at(materializationFile), 'utf8')).paragraphJoins[0].confirmationSha256, sha256(readFileSync(at(confirmationFile))))
    deepStrictEqual(JSON.parse(readFileSync(at('source-references-v1.json'), 'utf8')), { figureExclusions: [{ sourceDocumentSha256: 'A', figureId: 'f', reason: 'kept', confirmationDigest: digestJson(next) }] })
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('changed marks: a record that names only what the confirmed text says follows it; one this repair cannot rewrite stops it', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'changed-marks-'))
  try {
    const at = file => path.join(directory, file), put = (file, value) => writeFileSync(at(file), JSON.stringify(value))
    const [materializationFile, confirmationFile] = ['materialization/nck1-source-materialization-v1.json', 'materialization/nck1-ocr-source-confirmation-v1.json']
    const [old, next] = ['plain', 'underlined'].map(text => ({ documents: [{ documentId: 'q', pages: [{ page: 1, text }] }] }))
    mkdirSync(at('materialization'))
    // Not the spelling that is digested, so its bytes and what it says have two hashes, as on a real paper.
    writeFileSync(at(confirmationFile), JSON.stringify(old, null, 2))
    put('spelling-review-v1.json', { targets: [] })
    put(materializationFile, { documents: [], inImageOptionLabels: [{ schemaVersion: 'reading-in-image-option-labels-v1', confirmationDigest: digestJson(old) }] })
    writeMarks(directory, next)
    equal(JSON.parse(readFileSync(at(materializationFile), 'utf8')).inImageOptionLabels[0].confirmationDigest, digestJson(next))
    // The second reader's word that the answer book holds no essay names the confirmed text by its bytes.
    const kept = readFileSync(at(confirmationFile), 'utf8')
    put('source-references-v1.json', { wholeDocumentWritingAbsence: { confirmationSha256: sha256(readFileSync(at(confirmationFile))) } })
    throws(() => writeMarks(directory, old), /source-references-v1\.json 绑着旧的源稿.*交人工/u)
    // So does a record of a kind that no table lists, whichever of the two it names.
    put('source-references-v1.json', {})
    for (const file of [confirmationFile, materializationFile]) {
      put('new-record.json', { madeFrom: sha256(readFileSync(at(file))) })
      throws(() => writeMarks(directory, old), /new-record\.json 绑着旧的源稿.*交人工/u, file)
    }
    equal(readFileSync(at(confirmationFile), 'utf8'), kept)
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('an extra page is declared for the large editions only, one page each', () => {
  deepStrictEqual(declaredPageLimits({ largeCompletePageLimit: 13, largeNoListeningPageLimit: 11 }), { largeCompletePageLimit: 13, largeNoListeningPageLimit: 11 })
  deepStrictEqual(declaredPageLimits(), {})
  for (const value of [{ largeCompletePageLimit: 14 }, { largeNoListeningPageLimit: 10 }, { economyPageLimit: 9 }, { largeCompletePageLimit: '13' }]) throws(() => declaredPageLimits(value), /只接受/u)
})

test('the default page count is tried first; an extra page needs a declaration, and any other failure stops', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'eqb-extra-page-'))
  const planFile = path.join(directory, 'pagination-plan.json')
  const tooLong = { status: 1, stdout: '', stderr: 'largeComplete: 未在有界搜索内找到合格的大字版；未删改正文或裁切答题框\n' }
  const done = { status: 0, stdout: '{}\n', stderr: '' }
  const extra = { status: 0, stdout: '{"edition":"largeComplete","pageLimit":13}\n', stderr: '' }
  const attempt = (limits, ...results) => {
    const calls = []
    return { calls, run: () => freezeWithReplan(directory, limits, args => { calls.push(args[0]); return results.shift() }) }
  }
  try {
    const undeclared = attempt({}, tooLong)
    throws(undeclared.run, /重冻 PDF 失败/u)
    deepStrictEqual(undeclared.calls, ['--paper-dir'])
    const fits = attempt({ largeCompletePageLimit: 13 }, done)
    deepStrictEqual([fits.run().extraPages, fits.calls], [[], ['--paper-dir']])
    const declared = attempt({ largeCompletePageLimit: 13 }, tooLong, extra, done)
    deepStrictEqual(declared.run().extraPages, [{ edition: 'largeComplete', pageLimit: 13, reason: '默认页数排不下：未在有界搜索内找到合格的大字版；未删改正文或裁切答题框' }])
    deepStrictEqual(declared.calls, ['--paper-dir', '--plan-large', '--paper-dir'])
    throws(attempt({ largeCompletePageLimit: 13 }, { status: 1, stdout: '', stderr: 'largeComplete: 字体缺字' }).run, /重冻 PDF 失败/u)
    throws(attempt({ largeCompletePageLimit: 13 }, tooLong, { status: 1, stdout: '', stderr: '浏览器没有响应\n' }).run, /没有成功：浏览器没有响应/u)
    // A stale saved layout goes first; the only one leaves no plan behind.
    writeFileSync(planFile, JSON.stringify({ schemaVersion: 'paper-pagination-plan-v4', editions: { largeComplete: { targetPages: 12 } } }))
    deepStrictEqual(attempt({}, tooLong, done).run().replanned, ['largeComplete'])
    equal(existsSync(planFile), false)
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('a plan names the page allowance only while an edition still uses it', () => {
  const plan = { schemaVersion: 'paper-pagination-plan-v6', paperId: 'p', pageLimitAuthorization: { ticket: 'BUB-138' },
    editions: { economy8: { targetPages: 9 }, largeComplete: { targetPages: 13 }, largeNoListening: { targetPages: 11 } } }
  const one = planWithoutEdition(plan, 'largeComplete')
  deepStrictEqual([one.schemaVersion, Boolean(one.pageLimitAuthorization), Object.keys(one.editions)], ['paper-pagination-plan-v6', true, ['economy8', 'largeNoListening']])
  const two = planWithoutEdition(one, 'largeNoListening')
  deepStrictEqual(two, { schemaVersion: 'paper-pagination-plan-v5', paperId: 'p', editions: { economy8: { targetPages: 9 } } })
  equal(planWithoutEdition(two, 'economy8'), null)
  // An older plan keeps its own version.
  equal(planWithoutEdition({ schemaVersion: 'paper-pagination-plan-v2', editions: { long10: {}, long12: {} } }, 'long10').schemaVersion, 'paper-pagination-plan-v2')
})
