import { match, equal, ok, throws, deepStrictEqual, strictEqual } from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { isOwnerEdit } from '../../server/paper-import/spellingReview.mjs'
import { lectureMentions, moveListeningEdits, windowMovedEdits, planReviewTextEdits, reviewedTextEdits, syncListeningText, withdrawListeningEdit } from './lib-text-repair.mjs'
import { lectureFollows, textFindingFixed, textSplice } from './repair-from-walk.mjs'
import { storageAuditIssues, reboundProductManifestBytes } from './review.mjs'
import { productInputDigest } from '../../server/paper-import/frozenProducts.mjs'
import { assertProductManifestKept, sealedReboundManifestSha } from './search-metadata-redo.mjs'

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

test('without a lecture fix the list of PDFs is the sealed one or its one rebind', () => {
  const [sealed, rebound] = ['m', 'rebound'].map(sha => [{ path: 'products/manifest-v1.json', sha256: sha }])
  assertProductManifestKept(sealed, sealed, null)
  assertProductManifestKept(rebound, sealed, 'rebound')
  throws(() => assertProductManifestKept(rebound, sealed, null), /PDF 清单却变了/u)
  throws(() => assertProductManifestKept(rebound, sealed, 'other'), /PDF 清单却变了/u)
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

test('a mark put in at the edge of a sentence belongs to that sentence (BUB-750)', () => {
  const oldText = 'W: No more chaos\nM: I know,” he said. Try to experiment'
  const lecture = () => ({ materials: { t5: { transcript: oldText, questionIds: ['q5'], sentences: [
    { id: 't5:1', en: 'No more chaos', utf16Start: 3, utf16End: 16 }, { id: 't5:2', en: 'I know,” he said.', utf16Start: 20, utf16End: 37 },
    { id: 't5:3', en: 'Try to experiment', utf16Start: 38, utf16End: 55 }] } }, questions: { q5: { evidence: { quote: 'to experiment' } } } })
  const said = (at, after) => {
    const moved = lecture()
    deepStrictEqual(syncListeningText(moved, 't5', { start: at, before: '', after, oldText }), [])
    const { transcript, sentences } = moved.materials.t5
    for (const { en, utf16Start, utf16End } of sentences) equal(transcript.slice(utf16Start, utf16End), en)
    return sentences.map(({ en }) => en)
  }
  deepStrictEqual(said(oldText.length, '.'), ['No more chaos', 'I know,” he said.', 'Try to experiment.'], 'the end of the script')
  deepStrictEqual(said(16, '.'), ['No more chaos.', 'I know,” he said.', 'Try to experiment'], 'the end of a turn')
  deepStrictEqual(said(20, '“'), ['No more chaos', '“I know,” he said.', 'Try to experiment'], 'the start of a sentence')
  deepStrictEqual(said(37, ' '), ['No more chaos', 'I know,” he said.', 'Try to experiment'], 'a space is nobody’s')
})

test('a listening edit that heard wrong is taken back, and the lecture reads as printed (BUB-750)', () => {
  const transcript = 'M: The stone tablet carried news. It carried on.'
  const edit = { segmentId: 't9', start: 20, before: 'carries', after: 'carried' }, other = { ...edit, start: 3, before: 'A', after: 'The' }
  const lecture = () => ({ materials: { t9: { transcript, questionIds: ['q9'], sentences: [{ id: 't9:1', en: 'The stone tablet carried news.', utf16Start: 3, utf16End: 33 }] } },
    questions: { q9: { evidence: { quote: 'tablet carried news' } } } })
  const wanted = { context: 'tablet carried news', before: 'carried', after: 'carries' }
  const review = { listeningEdits: [other, edit] }, document = lecture()
  equal(withdrawListeningEdit(review, document, 't9', wanted), null)
  deepStrictEqual(review.listeningEdits, [other])
  equal(document.materials.t9.sentences[0].en, 'The stone tablet carries news.')
  equal(document.questions.q9.evidence.quote, 'tablet carries news')
  const alone = { listeningEdits: [edit] }
  equal(withdrawListeningEdit(alone, undefined, 't9', wanted), null)
  equal('listeningEdits' in alone, false, 'no empty list is left')
  for (const [edits, change] of [[[other], {}], [[edit, { ...edit, start: 38 }], {}], [[{ ...edit, scope: 'turn' }], {}], [[edit], { context: 'carried' }], [[edit], { context: 'tablet carries' }]]) {
    const kept = { listeningEdits: edits }, untouched = lecture()
    ok(withdrawListeningEdit(kept, untouched, 't9', { ...wanted, ...change }))
    deepStrictEqual([kept.listeningEdits, untouched], [edits, lecture()])
  }
})

test('a lecture that cannot follow a word taken back stays as it was (BUB-750)', () => {
  const transcript = 'M: He carried on. W: Good.'
  const lecture = { materials: { t9: { transcript, questionIds: ['q9'], sentences: [] } }, questions: { q9: { evidence: { quote: 'on. W: Good' } } } }
  const was = structuredClone(lecture), review = { listeningEdits: [{ segmentId: 't9', start: 6, before: 'carries on', after: 'carried on' }] }
  ok(withdrawListeningEdit(review, lecture, 't9', { context: 'He carried on.', before: 'carried on', after: 'carries on' }))
  deepStrictEqual(lecture, was)
  equal(review.listeningEdits.length, 1)
  equal(textFindingFixed({ excerpt: 'He carried on.' }, [{ jsonPointer: '/listening/transcript/8/text', steps: [transcript], edits: [{ withdraws: true, before: 'carried', after: 'carries' }] }]), false)
})

test('a printed note in brackets goes whole or not at all (BUB-750)', () => {
  const script = '/listening/transcript/8/text'
  ok(isOwnerEdit('(Instagram) famous', 'famous', script))
  for (const other of [undefined, '/groups/6/blocks/0/content/0/text', '/listening/questions/3/stem']) equal(isOwnerEdit('(carry) out', 'out', other), false, 'a word given for a blank stays')
  for (const [before, after] of [['(Instagram) famous', 'known'], ['(A) famous', 'famous'], ['(  ) famous', 'famous'], ['(41) famous', 'famous'], ['famous', '(Instagram) famous'], ['(Instagram) (famous', '(famous']]) equal(isOwnerEdit(before, after, script), false)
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

test('a moved listening edit names the window its clip has today', () => {
  const sealed = [{ segmentId: 't1', start: 32, occurrence: { startSeconds: 10, endSeconds: 20 }, startSeconds: 15, endSeconds: 16 }]
  const moved = () => [{ ...structuredClone(sealed[0]), start: 31 }]
  const groups = (...windows) => [{ segmentId: 't1', decision: 'usable', occurrences: windows.map(([startSeconds, endSeconds]) => ({ startSeconds, endSeconds })) }]
  const run = (edits, ...windows) => ({ stopped: windowMovedEdits({ listeningEdits: edits }, sealed, groups(...windows)), window: edits[0].occurrence })
  deepStrictEqual(run(moved(), [9.5, 20.4], [40, 50]), { stopped: [], window: { startSeconds: 9.5, endSeconds: 20.4 } })
  deepStrictEqual(run(moved(), [10, 20], [9, 21]).window, sealed[0].occurrence, 'a window the review still has stays')
  deepStrictEqual(run(structuredClone(sealed), [9.5, 20.4]).window, sealed[0].occurrence, 'an edit that did not move stays')
  deepStrictEqual(run(moved(), [15.5, 20.4]).stopped, ['t1'], 'no window holds what was heard')
})

test('an edit inside words of the same length, and words that stand twice in the script, stop', () => {
  const edits = { listeningEdits: [{ segmentId: 't1', start: 4, before: '', after: 'x' }] }
  equal(moveListeningEdits(edits, 't1', { start: 3, before: '- ', after: ' -' }), false)
  equal(moveListeningEdits(edits, 't1', { start: 4, before: '- ', after: ' -' }), true)
  const oldText = 'Well, thank you so much, see you again then. Hmm. Oh, thank you so much, see you again then.'
  const analysis = { materials: { t1: { transcript: oldText.replace('see', 'meet'), questionIds: [], sentences: [] } }, questions: {} }
  equal(syncListeningText(analysis, 't1', textSplice(oldText, oldText.replace('much,', 'much.'))).length, 1)
})

test('a mark right beside a listening edit is placed by the words on its other side', () => {
  const lecture = transcript => ({ materials: { t1: { transcript, questionIds: [], sentences: [] } }, questions: {} })
  const follow = (oldText, heard, newText) => {
    const analysis = lecture(heard)
    const unresolved = syncListeningText(analysis, 't1', textSplice(oldText, newText))
    return unresolved.length ? null : analysis.materials.t1.transcript
  }
  // Heard 「Yeah」 where the script prints 「Ye」 (2024 全国甲卷).
  equal(follow('Not smart. Ye, It can be scary. Did you', 'Not smart. Yeah, It can be scary. Did you', 'Not smart. Ye, it can be scary. Did you'),
    'Not smart. Yeah, it can be scary. Did you')
  // A heard 「and 」 behind the full stop, and in front of 「My」.
  const [printed, heard] = ['It is probably my top one. My sons love blue earth.', 'It is probably my top one. and My sons love blue earth.']
  equal(follow(printed, heard, printed.replace('one.', 'one,')), heard.replace('one.', 'one,'))
  equal(follow(printed, heard, printed.replace('My sons', 'my sons')), heard.replace('My sons', 'my sons'))
  // The other side stands twice: nothing says which one was meant.
  const [twice, twiceHeard] = ['Ye, It can be a scary thing now. No, It can be a scary thing now.', 'Yeah, It can be a scary thing now. No, It can be a scary thing now.']
  equal(follow(twice, twiceHeard, twice.replace('Ye, It', 'Ye, it')), null)
  // Words put in could go before or after the heard 「and 」.
  equal(follow(printed, heard, printed.replace('one. My', 'one. All my').replace('All my', 'All My')), null)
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

test('a listening edit behind a mark edit in the same segment moves with its words; one beside it stops the repair', () => {
  const splice = textSplice('It is a fast- moving world and I like it.', 'It is a fast-moving world and I like it.')
  const moved = (start, more, listeningInsertions) => { const edits = [{ segmentId: 't1', start, before: '', after: ' really', ...more }]; return [moveListeningEdits({ listeningEdits: edits, listeningInsertions }, 't1', splice), edits[0].start] }
  deepStrictEqual(moved(32), [true, 31])
  deepStrictEqual(moved(5), [true, 5])
  deepStrictEqual(moved(32, { segmentId: 't2' }), [true, 32])
  deepStrictEqual(moved(32, { scope: 'turn' }), [true, 32])
  deepStrictEqual(moved(splice.start), [false, splice.start])
  deepStrictEqual(moved(splice.start - 4, { before: 'fast' }), [false, splice.start - 4])
  deepStrictEqual(moved(32, {}, [{ segmentId: 't1' }]), [false, 32], '补过整句的段，更正的位置把那一句也算在内')
  deepStrictEqual(moved(32, {}, [{ segmentId: 't2' }]), [true, 31])
  equal(moveListeningEdits({}, 't1', splice), true)
})
