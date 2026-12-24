import { match, equal, ok, throws, deepStrictEqual, strictEqual } from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { lectureMentions, listeningEditMoved, planReviewTextEdits, reviewedTextEdits, syncListeningText } from './lib-text-repair.mjs'
import { lectureFollows, textSplice } from './repair-from-walk.mjs'
import { storageAuditIssues, reboundProductManifestBytes } from './review.mjs'
import { productInputDigest } from '../../server/paper-import/frozenProducts.mjs'
import { assertOnlyReplacedFilesChanged, SEARCH_METADATA_FILE, sealedReboundManifestSha } from './search-metadata-redo.mjs'

const legacy = Buffer.from(JSON.stringify({ figure: 'A'.repeat(70 * 1024) }))
const file = { path: 'source-references-v1.json', mediaType: 'application/json', role: 'source_references' }

test('a file byte-identical to the base revision is retained without the storage audit', () => {
  ok(storageAuditIssues(file, legacy).some(issue => issue.includes('base64')), 'a new upload with embedded base64 is refused')
  deepStrictEqual(storageAuditIssues(file, legacy, { [file.path]: sha256(legacy) }), [])
})

test('the exemption needs the same path and the same bytes', () => {
  const changed = Buffer.from(JSON.stringify({ figure: 'B'.repeat(70 * 1024) }))
  ok(storageAuditIssues(file, changed, { [file.path]: sha256(legacy) }).length, 'same path, other bytes: audited')
  ok(storageAuditIssues(file, legacy, { 'other.json': sha256(legacy) }).length, 'same bytes, other path: audited')
})

const pdf = (name, digest) => ({ path: `products/${name}.pdf`, sha256: digest, byteLength: 10, mediaType: 'application/pdf', role: 'pdf_product' })
const base = [pdf('largeComplete', 'a'), pdf('economy8', 'b'), pdf('analysis', 'c'),
  { path: 'products/manifest-v1.json', sha256: 'm', byteLength: 3, mediaType: 'application/json', role: 'pdf_product_manifest' },
  { path: 'analysis-reading-b.json', sha256: 'r', byteLength: 3, mediaType: 'application/json', role: 'analysis' }]

test('a lecture fix may change only the fixed file, the analysis PDF and the product manifest', () => {
  const next = base.map(f => ['products/analysis.pdf', 'products/manifest-v1.json', 'analysis-reading-b.json'].includes(f.path) ? { ...f, sha256: `${f.sha256}2` } : f)
  assertOnlyReplacedFilesChanged([...next, { path: SEARCH_METADATA_FILE, sha256: 's', byteLength: 1, mediaType: 'application/json', role: 'x' }], base, ['analysis-reading-b.json'])
  throws(() => assertOnlyReplacedFilesChanged(next.map(f => f.path === 'products/economy8.pdf' ? { ...f, sha256: 'b2' } : f), base, ['analysis-reading-b.json']))
  throws(() => assertOnlyReplacedFilesChanged(next, base, []), 'without a fix the analysis PDF stays byte-equal')
  const rebound = base.map(f => f.path === 'products/manifest-v1.json' ? { ...f, sha256: 'rebound' } : f)
  assertOnlyReplacedFilesChanged(rebound, base, [], 'rebound')
  throws(() => assertOnlyReplacedFilesChanged(rebound, base, []), 'an unexplained manifest change')
  throws(() => assertOnlyReplacedFilesChanged(rebound, base, [], 'other'), 'a manifest that is not the computed rebind')
  throws(() => assertOnlyReplacedFilesChanged(rebound.map(f => f.path === 'products/economy8.pdf' ? { ...f, sha256: 'b2' } : f), base, [], 'rebound'))
})

test('the expected rebind comes from the sealed manifest and only replaces a stale inputDigest', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rebound-'))
  try {
    strictEqual(sealedReboundManifestSha(dir, []), null, 'no manifest')
    mkdirSync(path.join(dir, 'products'))
    writeFileSync(path.join(dir, 'config.json'), '{"a":1}')
    const config = { path: 'config.json', role: 'config', mediaType: 'application/json' }
    const seal = inputDigest => {
      const bytes = `${JSON.stringify({ paperName: 'x', inputDigest, files: [] }, null, 2)}\n`
      writeFileSync(path.join(dir, 'products/manifest-v1.json'), bytes)
      return [config, { path: 'products/manifest-v1.json', role: 'pdf_products_manifest', mediaType: 'application/json', sha256: sha256(Buffer.from(bytes)) }]
    }
    const current = productInputDigest(dir, [config])
    const stale = seal('sha256:old')
    strictEqual(sealedReboundManifestSha(dir, stale), sha256(reboundProductManifestBytes({ paperName: 'x', inputDigest: 'sha256:old', files: [] }, current)))
    writeFileSync(path.join(dir, 'products/manifest-v1.json'), '{"paperName":"y","inputDigest":"sha256:old"}')
    throws(() => sealedReboundManifestSha(dir, stale), 'a sealed manifest edited on disk')
    strictEqual(sealedReboundManifestSha(dir, seal(current)), null, 'already current')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

const review = text => ({ targets: [{ jsonPointer: '/groups/0/blocks/0/content/0/text', before: text, corrections: [] }] })
const finding = (context, edits, reason = '原卷错字，已核对') => ({ detail: { context, edits, reason } })

test('X1 accepts a one-word spelling fix and refuses larger rewrites', () => {
  const okEdit = reviewedTextEdits(review('They recieve letters.'), finding('They recieve letters.', [{ before: 'recieve', after: 'receive' }]))
  equal(okEdit.edits?.[0].category, 'spelling')
  ok(reviewedTextEdits(review('Bo. tan was here.'), finding('Bo. tan was here.', [{ before: 'tan', after: 'cannot' }])).reason)
  ok(reviewedTextEdits(review('They recieve letters.'), finding('They recieve letters.', [{ before: 'recieve', after: 'receive' }], 'typo')).reason, 'needs a Chinese reason')
})

test('X1 swaps a wrongly printed word only with the Owner approval, one word for one word', () => {
  const swap = (edits, extra) => { const f = finding('why experiences overweight belongings', edits, '原卷用错词'); Object.assign(f.detail, extra); return reviewedTextEdits(review('why experiences overweight belongings'), f) }
  const edits = [{ before: 'overweight', after: 'outweigh' }]
  ok(swap(edits).reason, 'needs the Owner')
  ok(swap(edits, { ownerRef: ' ' }).reason, 'a blank approval is none')
  const done = swap(edits, { ownerRef: 'cmsg_x' })
  equal(done.edits?.[0].category, 'spelling')
  match(done.edits[0].reason, /cmsg_x/u)
  const longer = [{ before: 'overweight', after: 'are heavier than' }]
  ok(swap(longer).reason, 'more than one word needs the Owner')
  deepStrictEqual(swap(longer, { ownerRef: 'cmsg_x' }).edits.map(({ category, ownerRef }) => [category, ownerRef]), [['owner_edit', 'cmsg_x']])
  ok(swap([{ before: 'overweight', after: 'are __41__' }], { ownerRef: 'cmsg_x' }).reason, 'blanks stay')
})

test('X1 takes an earlier correction back to what the paper prints, only with the Owner approval (BUB-682)', () => {
  const stem = '/listening/questions/17/stem'
  const sealed = { schemaVersion: 'source-text-review-v3', targets: [{ jsonPointer: stem, before: 'Who is Tom Hokinson, and wheere?', decision: 'correct', note: '旧理由',
    corrections: [{ start: 11, before: 'Hokinson', after: 'Hodgkinson' }, { start: 25, before: 'wheere', after: 'where' }] }] }
  const ask = (more = {}, edits = [{ before: 'Hodgkinson', after: 'Hokinson' }]) => reviewedTextEdits(sealed, { detail: { jsonPointer: stem, context: 'Tom Hokinson', edits, reason: '恢复原卷印法', withdraw: true, ownerRef: 'cmsg_x', ...more } })
  match(ask({ ownerRef: undefined }).reason, /Owner/u)
  match(ask({}, [{ before: 'Hodgkins', after: 'Hokinson' }]).reason, /没有这样一处/u)
  match(ask({ context: 'Who is' }).reason, /没有这样一处/u)
  const { pointer, edits } = ask()
  const { review: next, changes } = planReviewTextEdits(sealed, new Set(), new Map([[pointer, edits]]))
  deepStrictEqual(changes.map(({ oldText, newText, steps }) => [oldText, newText, steps.length]), [['Who is Tom Hodgkinson, and where?', 'Who is Tom Hokinson, and where?', 2]])
  deepStrictEqual([next.targets[0].decision, next.targets[0].corrections.length], ['correct', 1])
  sealed.targets[0].corrections.pop()
  const alone = planReviewTextEdits(sealed, new Set(), new Map([[pointer, edits]])).review.targets[0]
  deepStrictEqual([alone.decision, alone.corrections], ['unchanged', []])
  match(alone.note, /cmsg_x/u)
})

test('a corrected word still standing in a lecture note is reported, marks and short words are not', () => {
  const edit = (before, category = 'spelling') => ({ edits: [{ ruleId: 'X1.reviewed-text-edit', before, category }] })
  const notes = { 'analysis-reading.json': { note: 'talk along：沿着；he is talking', summary: 'the study’ lead' } }
  deepStrictEqual(lectureMentions(notes, [edit('talk'), edit('the'), edit('study’', 'source_mark'), edit('lead author')]), ['analysis-reading.json/note：talk'])
})

test('X1 matches whole words, never inside another word', () => {
  const result = reviewedTextEdits(review('I saw that a owl.'), finding('I saw that a owl.', [{ before: 'a', after: 'an' }]))
  equal(result.edits?.[0].start, 'I saw that '.length)
})

test('X1 edits hyphens in listening text and model essays only when named exactly', () => {
  const at = (jsonPointer, text) => ({ targets: [{ jsonPointer, before: text, corrections: [] }] })
  const hyphen = (jsonPointer, more = {}) => ({ detail: { context: 'in a fast- changing world', reason: '复合词连写',
    edits: [{ before: 'fast- changing', after: 'fast-changing' }], ...(jsonPointer ? { jsonPointer } : {}), ...more } })
  const option = '/listening/questions/3/options/1/text'
  const essay = '/groups/7/writingTask/officialModelAnswer'
  const text = 'We live in a fast- changing world.'
  equal(reviewedTextEdits(at(option, text), hyphen(option)).edits?.[0].category, 'source_mark')
  ok(reviewedTextEdits(at(option, text), hyphen()).reason, 'an option needs its pointer')
  ok(reviewedTextEdits(at(essay, text), hyphen(essay)).reason, 'an essay needs the Owner')
  match(reviewedTextEdits(at(essay, text), hyphen(essay, { ownerRef: 'cmsg_x' })).edits?.[0].reason, /cmsg_x/u)
  for (const [before, after] of [['were', 'we’re'], ['may be', 'maybe'], ['fast-food every day', 'fast-food everyday'], ['a part-time', 'apart-time']]) {
    ok(reviewedTextEdits(at(option, `They ${before} late.`), { detail: { context: `They ${before} late.`, jsonPointer: option, reason: '原卷错字', edits: [{ before, after }] } }).reason, before)
  }
  const word = [{ before: 'fast', after: 'fact' }]
  ok(reviewedTextEdits(at(essay, text), hyphen(essay, { edits: word })).reason, 'wording in an essay needs the Owner')
  equal(reviewedTextEdits(at(essay, text), hyphen(essay, { ownerRef: 'cmsg_x', edits: word })).edits?.[0].category, 'owner_edit')
  const transcript = '/listening/transcript/0/text'
  equal(reviewedTextEdits(at(transcript, text), hyphen(transcript)).edits?.length, 1)
  ok(reviewedTextEdits(at(transcript, text), hyphen()).reason, 'a transcript needs its pointer')
  const wording = [{ before: 'fast-', after: 'quick,' }]
  ok(reviewedTextEdits(at(transcript, text), hyphen(transcript, { edits: wording })).reason, 'wording in a transcript needs the Owner')
  equal(reviewedTextEdits(at(transcript, text), hyphen(transcript, { edits: wording, ownerRef: 'cmsg_x' })).edits?.[0].category, 'owner_edit')
  ok(reviewedTextEdits(at('/answers/3/value', text), hyphen('/answers/3/value')).reason)
})

test('a mark edit in a transcript moves sentence ranges and quotes with it', () => {
  const oldText = 'Come this weekend-I’ll cook. See you.'
  const newText = 'Come this weekend – I’ll cook. See you.'
  const lecture = () => ({
    materials: { t2: { transcript: oldText, questionIds: ['q2', 'q3'], sentences: [
      { id: 't2:1', en: 'Come this weekend-I’ll cook.', zh: '来吧。', utf16Start: 0, utf16End: 28 },
      { id: 't2:2', en: 'See you.', zh: '再见。', utf16Start: 29, utf16End: 37 }] } },
    questions: { q2: { evidence: { quote: 'this weekend-I’ll cook' } }, q3: { evidence: { quote: 'See you.' } } },
  })
  const splice = { start: oldText.indexOf('-'), before: '-', after: ' – ', oldText, newText }
  const moved = lecture()
  deepStrictEqual(syncListeningText(moved, 't2', splice), [])
  equal(moved.materials.t2.transcript, newText)
  for (const sentence of moved.materials.t2.sentences) equal(newText.slice(sentence.utf16Start, sentence.utf16End), sentence.en)
  deepStrictEqual(moved.materials.t2.sentences.map(sentence => sentence.zh), ['来吧。', '再见。'])
  equal(moved.questions.q2.evidence.quote, 'this weekend – I’ll cook')
  const stale = lecture()
  stale.materials.t2.transcript = 'Another text.'
  equal(syncListeningText(stale, 't2', splice).length, 1, 'another transcript stops the repair')
  deepStrictEqual(syncListeningText({ materials: {} }, 't9', splice), [])
  const cut = lecture()
  cut.questions.q2.evidence.quote = 'this weekend-I’ll stay'
  deepStrictEqual(syncListeningText(cut, 't2', splice), ['q2'], 'a quote that is not in the text stops the repair')
  const twice = lecture()
  twice.materials.t2.transcript += ' Oh, this weekend-I’ll cook'
  deepStrictEqual(syncListeningText(twice, 't2', splice), ['q2'], 'an edited quote that occurs twice stops the repair')
  // The lecture text already carries a listening edit before the mark.
  const edited = lecture()
  edited.materials.t2.transcript = oldText.replace('Come', 'Comes')
  edited.materials.t2.sentences = []
  deepStrictEqual(syncListeningText(edited, 't2', splice), [])
  equal(edited.materials.t2.transcript, newText.replace('Come', 'Comes'))
})

test('the page-wide mark rules set a script only when asked, and only one its lecture can follow (BUB-679)', () => {
  const rules = new Set(['T1.straight-apostrophe', 'T3.time-colon-spacing', 'T3.no-space-after-punctuation'])
  const before = "W: I'm late,sorry. M: It's at 8 : 30. W: I'm off."
  const after = 'W: I’m late, sorry. M: It’s at 8:30. W: I’m off.'
  const review = { schemaVersion: 'source-text-review-v5', targets: [{ jsonPointer: '/listening/transcript/0/text', before, corrections: [], decision: 'keep' }] }
  const plan = transcripts => planReviewTextEdits(review, rules, new Map(), undefined, transcripts && { transcripts }).changes
  deepStrictEqual(plan(), [], 'left alone unless allowed')
  const [change] = plan(() => true)
  equal(change.newText, after)
  const lecture = quote => ({ materials: { t1: { transcript: before, questionIds: ['q1'], sentences: [{ id: 't1:1', en: before, utf16Start: 0, utf16End: before.length }] } }, questions: { q1: { evidence: { quote } } } })
  const follows = quote => lectureFollows({ review, rules, index: 0, segment: { segmentId: 't1' }, lecture: lecture(quote) })
  // 「W: I'm」 stands twice; the place counts, not the words around it.
  const moved = lecture("It's at 8 : 30")
  for (let step = 1; step < change.steps.length; step++) deepStrictEqual(syncListeningText(moved, 't1', textSplice(change.steps[step - 1], change.steps[step])), [])
  deepStrictEqual([moved.materials.t1.transcript, moved.materials.t1.sentences[0].en, moved.questions.q1.evidence.quote], [after, after, 'It’s at 8:30'])
  equal(follows("It's at 8 : 30"), true)
  equal(lectureFollows({ review, rules, index: 0, segment: { segmentId: 't1' }, lecture: { materials: { t1: { ...lecture('').materials.t1, transcript: `${before} Yes.` } }, questions: {} } }), false)
  equal(follows('words the script does not have'), false, 'that script waits, the rest of the paper is repaired')
})

test('two marks in one transcript follow step by step', () => {
  const steps = ['We came-the rain stopped-it was late.', 'We came – the rain stopped-it was late.', 'We came – the rain stopped – it was late.']
  const lecture = { materials: { t1: { transcript: steps[0], questionIds: [], sentences: [{ id: 't1:1', en: steps[0], utf16Start: 0, utf16End: steps[0].length }] } }, questions: {} }
  for (let step = 1; step < steps.length; step++) deepStrictEqual(syncListeningText(lecture, 't1', textSplice(steps[step - 1], steps[step])), [])
  equal(lecture.materials.t1.transcript, steps[2])
  deepStrictEqual(lecture.materials.t1.sentences[0], { id: 't1:1', en: steps[2], utf16Start: 0, utf16End: steps[2].length })
})

test('page-wide mark rules leave listening transcripts alone', () => {
  const target = jsonPointer => ({ jsonPointer, before: 'I don\'t know,he said', corrections: [], decision: 'unchanged' })
  const review = { schemaVersion: 'spelling-review-v5', targets: [target('/listening/transcript/0/text'), target('/groups/0/blocks/0/content/0/text')] }
  const { changes } = planReviewTextEdits(review, new Set(['T1.straight-apostrophe', 'T3.no-space-after-punctuation']))
  deepStrictEqual(changes.map(change => change.jsonPointer), ['/groups/0/blocks/0/content/0/text'])
})

test('a mark edit before a listening edit in the same segment stops the repair', () => {
  const splice = textSplice('It is a fast- moving world and I like it.', 'It is a fast-moving world and I like it.')
  const inserted = start => [{ segmentId: 't1', start, before: '', after: ' really' }]
  equal(listeningEditMoved(inserted(32), 't1', splice), true)
  equal(listeningEditMoved(inserted(splice.start), 't1', splice), true)
  equal(listeningEditMoved(inserted(5), 't1', splice), false)
  equal(listeningEditMoved(inserted(32), 't2', splice), false)
  equal(listeningEditMoved(undefined, 't1', splice), false)
})
