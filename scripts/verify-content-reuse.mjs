// BUB-768：备一份卷时，完全相同的内容只算一遍。沿用之前每样文件都要从盘上重新读、和自己留的副本逐字节比，
// 所以算过一遍之后再改坏任何一样，结论或报错都必须和从头算的一字不差。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { crc32 } from 'node:zlib'
import { answerPages, capturePaper, PAPER_ID, questionPages, standInFreeze } from '../test-fixtures/paper-import/repair-whole-v1/fixture.mjs'
import { workshop } from '../test-fixtures/paper-import/repair-whole-v1/run.mjs'
import { buildNck1ReviewProjection, buildNck1SealedReviewProjection, loadNck1ReviewSource, withRetainedReviewEvidence } from '../server/import-review/revisionProjection.mjs'
import { changeSheetWorkerEnv } from '../server/import-review/runChangeSheetWorker.mjs'
import {
  contentKey, contentReuseEnabled, copyOfBytes, fileIdentity, giveBackCopies, reuseByContent, reusedMap, withContentReuse,
} from '../server/paper-canonical/contentReuse.mjs'
import { resolveConfirmedNck1OcrEvidence, withRetainedNck1OcrEvidence } from '../server/paper-import/nck1OcrSourceEvidence.mjs'
import { rasterPdfRegion, withPdfRegionsKept } from '../server/paper-canonical/pdfRegionRaster.mjs'
import { assertSourceReferenceFigureReplay, assertSourceReferencePngDecodes, captureSourceReferenceFigure, decodeSourceReferencePng } from '../server/paper-import/sourceReferenceImages.mjs'
import { canonicalAuthorityReferences } from '../shared/paper-canonical/authority.mjs'
import { compileNck1MaterializationCandidatePreview, importCanonicalCandidate } from '../shared/paper-canonical/compiler.mjs'
import { sha256 } from '../shared/paper-canonical/stable.mjs'
import { identifyImage } from '../server/paper-canonical/nck1MaterializationAdapter.mjs'
import { materializeNck1CanonicalRequest } from '../server/paper-canonical/nck1MaterializationCanonicalRequest.mjs'
import { admitCanonicalPaperImport } from '../server/paper-canonical/publication.mjs'
import { makeFixture } from './verify-nck1-source-materialization.mjs'
import { BASE_ORIGIN } from './change-sheet/base-folder.mjs'
import { prepareOne } from './change-sheet/prepare-one.mjs'
import { listeningReviewSubject, readRetainedListeningReview } from '../server/paper-import/listeningReview.mjs'
import { hydratedEvidenceBase } from './import-pipeline/review.mjs'

const MB = 1024 * 1024
const plainSha = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`
const scoped = async run => { let stats; const value = await withContentReuse(run, { onStats: found => { stats = found } }); return { value, stats } }
const root = mkdtempSync(path.join(tmpdir(), 'content-reuse-'))
const shop = workshop()
let broken = 0
// 沿用的整卷结论里冻不了的字节数组。
const LOOSE = ['documents.*.bytes', 'listeningInstructionCorrectionBytes', 'ocrSourceBytes.confirmationBytes', 'ocrSourceBytes.evidenceBytes', 'spellingReviewBytes']
  .flatMap(name => [`candidate.sourceInput.${name}`, `sourceInput.${name}`])
  .concat('sourceInput.materializationBytes', 'paragraphSummariesBytes', 'publicSearchMetadataBytes', 'sourceReferencesBytes').sort()

try {
  // 一、校验值。拿来比的是自己留的副本，所以同一块内存就地改一个字节也认得出来。
  {
    const { stats } = await scoped(() => {
      for (const size of [70_000, 2 * MB, 17 * MB]) {
        const bytes = Buffer.alloc(size, 7), before = plainSha(bytes)
        assert.equal(sha256(bytes), before)
        assert.equal(sha256(Buffer.from(bytes)), before)
        for (const at of [0, size >> 1, size - 1]) {
          bytes[at] ^= 1
          assert.equal(sha256(bytes), plainSha(bytes), '同一个 Buffer 就地改了一个字节')
          assert.notEqual(sha256(bytes), before)
          bytes[at] ^= 1
        }
        assert.equal(sha256(bytes.subarray(1)), plainSha(bytes.subarray(1)))
        assert.equal(sha256(bytes), before)
        broken += 3
      }
      // 文件一段一段比：改头、改尾、改两段交界处，少一截，多一截。
      const file = path.join(root, 'big.bin')
      for (const size of [100, 70_000, 3 * MB + 5, 17 * MB]) {
        const good = Buffer.alloc(size, 3)
        const look = bytes => { writeFileSync(file, bytes); assert.deepEqual(fileIdentity(file), { byteLength: bytes.length, sha256: plainSha(bytes) }) }
        look(good); look(good)
        for (const at of [0, size >> 1, Math.min(MB, size) - 1, Math.min(MB, size - 1), size - 1]) { const bad = Buffer.from(good); bad[at] ^= 1; look(bad); look(good); broken += 1 }
        look(good.subarray(1)); look(Buffer.concat([good, Buffer.of(3)])); look(good)
      }
      // 超过上限只会多算，不会算错。
      const many = Array.from({ length: 12 }, (_, index) => Buffer.alloc(9 * MB, index))
      for (const bytes of [...many, ...many]) assert.equal(sha256(bytes), plainSha(bytes))
      // 合用的副本被谁改了，下一个拿到的仍是对的。
      const bytes = Buffer.alloc(MB, 5), first = copyOfBytes(bytes)
      assert.equal(copyOfBytes(bytes), first)
      first[10] = 0
      assert.ok(Buffer.from(bytes).equals(copyOfBytes(bytes)))
      assert.equal(sha256(bytes), plainSha(bytes))
    })
    assert.ok(stats.sha256.reused > 0)
  }

  // 二、结论。
  {
    const { stats } = await scoped(async () => {
      let ran = 0
      const ask = (options, key = () => 'k', make = () => { ran += 1; return { list: [{ at: ran }], bytes: new Uint8Array([1, 2, 3]) } }) => reuseByContent('试', key, make, options)
      const first = ask()
      assert.equal(ask(), first)
      assert.throws(() => { first.list[0].at = 9 }, TypeError)
      assert.throws(() => { first.list.push(1) }, TypeError)
      await null
      first.bytes[0] = 9
      assert.deepEqual(ask().bytes, new Uint8Array([1, 2, 3]), '字节数组冻不了：被改过就重新算')
      assert.equal(ran, 2)
      for (let round = 0; round < 2; round += 1) ask({}, () => null)
      assert.equal(ran, 4, '认不出的输入不沿用')
      for (let round = 0; round < 2; round += 1) ask({ passed: () => false }, () => '没通过')
      assert.equal(ran, 6, '没通过的不记')
      for (let round = 0; round < 2; round += 1) assert.throws(() => ask({}, () => '抛错', () => { ran += 1; throw new Error('坏') }), /坏/u)
      assert.equal(ran, 8)
      const kept = reusedMap('源稿')
      kept.set('甲', { a: {} }); kept.set('乙', { a: {} })
      assert.deepEqual([...kept.keys()], ['乙'])
      assert.throws(() => { kept.get('乙').a.b = 1 }, TypeError)
    })
    assert.deepEqual(stats['试'], { made: 4, reused: 1 })
    for (const odd of [undefined, Number.NaN, Infinity, 1n, () => {}, new Date(0), new Map(), new Set(), Symbol('x'), Buffer.of(1), Object.assign([1], { extra: 1 }), [, 1], { toJSON: () => 1 }]) { // eslint-disable-line no-sparse-arrays
      assert.equal(contentKey({ a: [odd] }), null, String(odd))
    }
    assert.equal(contentKey('x', ['不是字节']), null)
    assert.notEqual(contentKey(['a', null]), contentKey(['a'], [null]))
    assert.notEqual(contentKey('x', [Buffer.of(1), Buffer.of(2)]), contentKey('x', [Buffer.of(2), Buffer.of(1)]))
  }

  // 三、没打开、跑完、报错、两份同时跑：互不沿用，也不留东西。
  {
    let ran = 0
    const count = () => reuseByContent('试', () => 'k', () => { ran += 1; return {} })
    count(); count()
    assert.equal(ran, 2)
    assert.equal(Object.isFrozen(count()), false)
    assert.equal(reusedMap('源稿'), null)
    ran = 0
    let late, release
    const gate = new Promise(resolve => { release = resolve })
    await Promise.all([1, 2].map(() => scoped(async () => { late ||= gate.then(() => { count(); count() }); count(); await null; count() })))
    assert.equal(ran, 2, '两份各算各的')
    release()
    await late
    assert.equal(ran, 4, '跑完以后才跑到的不再沿用')
    await assert.rejects(withContentReuse(() => { count(); throw new Error('备卷出错') }), /备卷出错/u)
    count()
    assert.equal(ran, 6)
  }

  // 封存时原卷逐份编成字写进记录：两份一样大的原卷不能编混。
  {
    const materialization = makeFixture()
    const documents = materialization.documents.map((document, index) => {
      const bytes = Buffer.from('%PDF-1.7 reuse'.padEnd(MB + 100, String(index)))
      Object.assign(document, { sha256: plainSha(bytes), byteLength: bytes.length })
      return { documentId: document.documentId, bytes }
    })
    assert.ok(documents.length > 1)
    const input = { kind: 'nck1-source-materialization', materializationBytes: Buffer.from(JSON.stringify(materialization)), documents, media: [] }
    const seal = () => {
      const { candidate } = importCanonicalCandidate(input)
      const { request } = materializeNck1CanonicalRequest(input, { schemaVersion: 'teacher-confirmation-v1', candidateDigest: candidate.candidateDigest, sourceDigest: candidate.source.sha256, confirmed: true })
      const admitted = admitCanonicalPaperImport({ request, sourceAssetVersion: 1 })
      assert.ok(admitted.ok, JSON.stringify(admitted.diagnostics))
      return plainSha(JSON.stringify(admitted.sealed.manifest))
    }
    const alone = seal()
    const { stats } = await scoped(() => { for (let round = 0; round < 2; round += 1) assert.equal(seal(), alone) })
    assert.ok(stats.base64.made >= 2 && stats.base64.reused >= 2)
  }

  const { directory } = await shop.seal('heard', capturePaper({ questions: questionPages({ listening: true }), answers: answerPages({ listening: true }) }), { recording: {} })
  const restore = path.join(directory, 'signals/review-restore.json')
  writeFileSync(restore, JSON.stringify({ ...JSON.parse(readFileSync(restore, 'utf8')), origin: BASE_ORIGIN }))
  process.env.QUESTION_BANK_IMPORT_OPS_ORIGIN = BASE_ORIGIN
  const filesIn = folder => readdirSync(folder, { recursive: true }).filter(file => statSync(path.join(folder, file)).isFile()).sort()

  // 四、整份卷。
  // 结论写成一串字：每一层、每个字节数组都算进去。
  const written = value => {
    const seen = new Set()
    return plainSha(JSON.stringify(value, (key, item) => {
      if (ArrayBuffer.isView(item)) return plainSha(item)
      if (item instanceof Map) return ['Map', ...item]
      if (typeof item === 'function') return `函数 ${key}`
      if (item?.type === 'Buffer' && Array.isArray(item.data)) return plainSha(Buffer.from(item.data))
      if (item && typeof item === 'object') seen.add(item)
      return item
    }))
  }
  const base = hydratedEvidenceBase(directory)
  const outcome = (folder, options = {}, evidence = base) => {
    try { return written(buildNck1ReviewProjection(folder, options, evidence)) } catch (error) { return `${error.code ?? ''} ${error.message}`.replaceAll(folder, '〔卷〕') }
  }
  const good = outcome(directory)
  assert.match(good, /^sha256:/u)
  {
    const { value: [first, reused], stats } = await scoped(() => [1, 2].map(() => buildNck1ReviewProjection(directory, {}, base)))
    assert.deepEqual(stats.projection, { made: 1, reused: 1 })
    for (const result of [first, reused]) assert.equal(written(result), good)
    // 两次结论共用的每一层都冻住。字节数组冻不了，单独列出来：沿用之前逐个重新核；多一处就要想清楚。
    const layers = value => {
      const found = new Map()
      const walk = (item, at) => {
        if (!item || typeof item !== 'object' || found.has(item)) return
        found.set(item, at)
        if (ArrayBuffer.isView(item)) return
        if (item instanceof Map) for (const [key, child] of item) walk(child, `${at}<${key}>`)
        for (const [key, child] of Object.entries(item)) walk(child, `${at}.${key}`)
      }
      for (const [key, child] of Object.entries(value)) walk(child, key)
      return found
    }
    const before = layers(first), shared = [...layers(reused)].filter(([item]) => before.has(item))
    assert.ok(shared.length > 1000)
    for (const [item, at] of shared) assert.ok(ArrayBuffer.isView(item) || Object.isFrozen(item), `没冻住：${at}`)
    assert.deepEqual([...new Set(shared.filter(([item]) => ArrayBuffer.isView(item)).map(([, at]) => at.replace(/\.\d+(?=\.|$)/gu, '.*')))].sort(), LOOSE)
    await scoped(() => {
      const first = buildNck1ReviewProjection(directory, {}, base)
      first.sourceInput.materializationBytes[100] ^= 1
      assert.equal(outcome(directory), good, '谁把沿用的字节改了，下一次要重新算')
      broken += 1
    })
  }

  // 算过一遍之后，每样文件逐个弄坏：改一个字节、少一截、整份没了；另外多一个文件。放在两份卷之间轮着算。
  const spoilt = path.join(root, 'spoilt')
  cpSync(directory, spoilt, { recursive: true })
  const damages = filesIn(directory).flatMap(file => {
    const bytes = readFileSync(path.join(directory, file)), at = path.join(spoilt, file)
    const middle = Buffer.from(bytes)
    middle[bytes.length >> 1] ^= 1
    return [[`${file} 改一个字节`, () => writeFileSync(at, middle)], [`${file} 少一截`, () => writeFileSync(at, bytes.subarray(0, -2))], [`${file} 没了`, () => rmSync(at)]]
      .map(([label, spoil]) => ({ label, spoil, mend: () => writeFileSync(at, bytes) }))
  })
  for (const file of ['products/extra.pdf', 'signals/extra.json', 'lecture-extra-v1.json']) {
    const at = path.join(spoilt, file)
    damages.push({ label: `多了 ${file}`, spoil: () => writeFileSync(at, '{}'), mend: () => rmSync(at) })
  }
  const fresh = damages.map(({ spoil, mend }) => { spoil(); try { return outcome(spoilt) } finally { mend() } })
  const { stats } = await scoped(() => {
    damages.forEach(({ label, spoil, mend }, index) => {
      assert.equal(outcome(spoilt), good, `${label} 之前`)
      spoil()
      try { for (let round = 0; round < 2; round += 1) assert.equal(outcome(spoilt), fresh[index], label) } finally { mend() }
    })
    assert.equal(outcome(spoilt), good)
  })
  assert.ok(stats.projection.reused >= damages.length)
  broken += damages.length
  assert.ok(fresh.filter(result => result !== good).length > 60, '大半弄坏本来就看得出来')

  // 底稿那一份、底稿的记录、选项变了，也算另一份内容；认不出的选项不沿用。
  {
    const elsewhere = { ...base, directory: path.join(root, 'elsewhere') }
    cpSync(directory, elsewhere.directory, { recursive: true })
    const audio = path.join(elsewhere.directory, 'source/listening-audio.mp3'), sound = readFileSync(audio)
    const cases = [
      ['底稿的录音坏了', () => { const bad = Buffer.from(sound); bad[9] ^= 1; writeFileSync(audio, bad) }, () => writeFileSync(audio, sound), {}, elsewhere],
      ['底稿的记录变了', () => {}, () => {}, {}, { ...base, revision: { ...base.revision, state: 'uploading' } }],
      ['没有底稿', () => {}, () => {}, {}, null],
      ['要求讲评齐全', () => {}, () => {}, { requireAnalyses: true }, base],
      ['候选对不上', () => {}, () => {}, { expectedCandidateDigest: `sha256:${'0'.repeat(64)}` }, base],
    ]
    for (const [label, spoil, mend, options, evidence] of cases) {
      spoil()
      const expected = outcome(directory, options, evidence)
      mend()
      const { stats: found } = await scoped(() => {
        const intact = evidence === elsewhere ? elsewhere : base
        assert.equal(outcome(directory, {}, intact), good)
        spoil()
        try { assert.equal(outcome(directory, options, evidence), expected, label) } finally { mend() }
      })
      assert.ok(!found.projection?.reused, `${label}：整份结论不许沿用`)
      broken += 1
    }
    // 有些东西变了，眼下算出来恰好一样；照样要重新算，不能靠运气。
    const signal = path.join(spoilt, 'signals/listening-base-v1.json'), noted = readFileSync(signal), extra = path.join(spoilt, 'products/extra.pdf')
    const named = name => path.join(spoilt, `signals/named-${name}.json`)
    const next = { ...base, revision: { ...base.revision, finalizedAt: '2026-12-02T00:00:00.000Z' } }
    for (const [label, spoil, mend, again] of [
      ['signals 里改一个字节', () => writeFileSync(signal, Buffer.concat([noted, Buffer.from(' ')])), () => writeFileSync(signal, noted), () => outcome(spoilt)],
      ['signals 里多一个文件', () => writeFileSync(path.join(spoilt, 'signals/extra.json'), '{}'), () => rmSync(path.join(spoilt, 'signals/extra.json')), () => outcome(spoilt)],
      ['products 里多一个文件', () => writeFileSync(extra, 'x'), () => rmSync(extra), () => outcome(spoilt)],
      ['只换了文件名', () => renameSync(named('1'), named('2')), () => rmSync(named('2')), () => outcome(spoilt), () => { writeFileSync(named('1'), '{}'); outcome(spoilt) }],
      ['两个文件的内容对调', () => { writeFileSync(named('1'), '2'); writeFileSync(named('2'), '1') }, () => ['1', '2'].forEach(name => rmSync(named(name))), () => outcome(spoilt), () => { ['1', '2'].forEach(name => writeFileSync(named(name), name)); outcome(spoilt) }],
      ['底稿的记录差一个字段', () => {}, () => {}, () => outcome(spoilt, {}, next)],
      ['按封存过的卷来核', () => {}, () => {}, () => buildNck1SealedReviewProjection(spoilt, base.revision), () => buildNck1ReviewProjection(spoilt, { expectedCandidateDigest: base.revision.candidateDigest }, { ...base, directory: spoilt })],
    ].map(([label, spoil, mend, second, first = () => outcome(spoilt)]) => [label, spoil, mend, [first, second]])) {
      const { stats: found } = await scoped(() => { again[0](); spoil(); try { again[1]() } finally { mend() } })
      assert.deepEqual(found.projection, { made: 2, reused: 0 }, label)
      broken += 1
    }
    // 说一个文件「和封存的那版一样」，要这一版和底稿那一份都对得上封存的校验值；原卷对不上，封存的证据一概不借。
    const clip = 'materialization/listening-audio/playback.mp3', sealed = (folder, from) => withRetainedReviewEvidence(folder, from,
      retained => retained && [clip, 'source/listening-audio.mp3'].map(file => [retained.unchanged(file), Boolean(retained(file))]))
    const both = (first, second) => [[first, first], [second, second]]
    for (const [label, file, expected] of [['单段录音', clip, both(false, true)], ['原始录音', 'source/listening-audio.mp3', both(true, false)], ['原卷', 'source/questions.pdf', null]]) {
      for (const [whose, folder] of [['这一版', spoilt], ['底稿', elsewhere.directory]]) {
        const target = path.join(folder, file), intact = readFileSync(target), bad = Buffer.from(intact)
        bad[bad.length >> 1] ^= 1
        const look = () => {
          assert.deepEqual(sealed(spoilt, elsewhere), both(true, true), `${whose}的${label}没动时`)
          writeFileSync(target, bad)
          try { assert.deepEqual(sealed(spoilt, elsewhere), expected, `${whose}的${label}坏了`) } finally { writeFileSync(target, intact) }
        }
        look()
        await scoped(look)
        broken += 1
      }
    }
    // 听力旧复核带着的证据，底稿那一份坏了也不能借。这一版自己的证据没坏，后面的核对看不出来。
    {
      const loaded = loadNck1ReviewSource(spoilt), { transcript } = loaded.materialization.listening
      const subject = listeningReviewSubject(loaded, importCanonicalCandidate(loaded.sourceInput).candidate)
      const borrowed = () => withRetainedReviewEvidence(spoilt, elsewhere, retained => Boolean(readRetainedListeningReview(spoilt, subject, transcript, retained)))
      const { evidence } = JSON.parse(readFileSync(path.join(spoilt, 'listening-review-v1.json'), 'utf8'))
      assert.ok(evidence.length > 0)
      for (const { path: file } of evidence) {
        const target = path.join(elsewhere.directory, file), intact = readFileSync(target), bad = Buffer.from(intact)
        bad[bad.length >> 1] ^= 1
        const look = () => {
          assert.equal(borrowed(), true)
          writeFileSync(target, bad)
          try { assert.equal(borrowed(), false, `底稿的 ${file} 坏了`) } finally { writeFileSync(target, intact) }
        }
        look()
        await scoped(look)
        broken += 1
      }
    }
    const { stats: unknown } = await scoped(() => { for (let round = 0; round < 2; round += 1) outcome(directory, { someNewOption: undefined }) })
    assert.equal(unknown.projection, undefined, '认不出的选项一律不沿用')
  }

  // 换一版规则、换一张图、借不借底稿核过的原卷画面，都是另一份候选。带图的卷里两张图大小不同。
  {
    const { directory: pictured } = await shop.seal('pictured', capturePaper({ questions: questionPages({ pictures: true }) }))
    const fresh = [directory, pictured].map(folder => {
      const { sourceInput } = loadNck1ReviewSource(folder)
      const candidateOf = ref => { try { const candidate = importCanonicalCandidate(sourceInput, undefined, { materializationAuthorityRef: ref }); return written([candidate, compileNck1MaterializationCandidatePreview(candidate.candidate)]) } catch (error) { return error.message } }
      return { sourceInput, candidateOf, expected: canonicalAuthorityReferences.map(candidateOf) }
    })
    assert.ok(new Set(fresh[0].expected).size > 5, '每版规则算出来的候选不同')
    const { stats: found } = await scoped(() => {
      for (let round = 0; round < 2; round += 1) for (const { candidateOf, expected } of fresh) {
        canonicalAuthorityReferences.forEach((ref, index) => assert.equal(candidateOf(ref), expected[index], `${ref.manifestId} ${ref.manifestVersion}`))
      }
      for (const folder of [pictured, directory, pictured]) assert.match(outcome(folder, {}, null), /^sha256:/u)
    })
    assert.ok(found.identify.made >= 2)
    const { sourceInput } = fresh[0], bytes = name => readFileSync(path.join(directory, `materialization/nck1-ocr-source-${name}-v1.json`))
    const plain = () => importCanonicalCandidate(sourceInput)
    const borrowed = () => withRetainedNck1OcrEvidence(PAPER_ID, bytes('evidence'), bytes('confirmation'), plain, bytes('evidence'))
    for (const [one, two] of [[plain, borrowed], [borrowed, plain]]) {
      const { stats: both } = await scoped(() => { one(); two() })
      assert.deepEqual([both.candidate, both['ocr-evidence']], [{ made: 2, reused: 0 }, { made: 2, reused: 0 }], '借来的结论不能当成自己核过的')
    }
    // 借的是哪一份封存原稿也算：原稿不同，合过的段能不能沿用旧判断就不同。
    const fromSealed = sealed => withRetainedNck1OcrEvidence(PAPER_ID, bytes('evidence'), bytes('confirmation'), plain, sealed)
    const { stats: sealedBoth } = await scoped(() => { fromSealed(bytes('evidence')); fromSealed(bytes('confirmation')); fromSealed(bytes('confirmation')) })
    assert.deepEqual(sealedBoth.candidate, { made: 2, reused: 1 }, '封存原稿换了，候选要重新算')
    // 识别证据、确认稿、原卷、编号要不要留：差一样就另核一遍。
    const read = name => JSON.parse(bytes(name)), evidence = read('evidence'), confirmation = read('confirmation')
    const edited = (value, edit) => { const copy = structuredClone(value); edit(copy); return copy }
    const documents = JSON.parse(new TextDecoder().decode(sourceInput.materializationBytes)).documents
      .map(document => ({ ...document, bytes: sourceInput.documents.find(({ documentId }) => documentId === document.documentId).bytes }))
    const asked = { paperId: PAPER_ID, documents, evidence, confirmation }
    const firstItem = value => value.documents[0].pages[0].orderedItems[1]
    const variants = [asked, { ...asked, confirmation: edited(confirmation, value => { firstItem(value).text += '!' }) }, { ...asked, evidence: edited(evidence, value => { value.documents[0].pages[0].observations[1].text += '!' }) },
      { ...asked, retainItemIds: true }, { ...asked, paperId: 'paper-other' }, { ...asked, documents: documents.map((document, index) => index ? document : { ...document, bytes: Buffer.concat([document.bytes, Buffer.from(' ')]) }) }]
    const answer = input => { try { return written(resolveConfirmedNck1OcrEvidence(input)) } catch (error) { return error.message } }
    const plainly = variants.map(answer)
    assert.equal(resolveConfirmedNck1OcrEvidence(asked).issues.length, 0, JSON.stringify(resolveConfirmedNck1OcrEvidence(asked).issues))
    assert.equal(new Set(plainly).size, variants.length)
    await scoped(() => { variants.forEach((input, index) => { assert.equal(answer(asked), plainly[0]); assert.equal(answer(input), plainly[index], `识别证据第 ${index} 种`) }) })
    const { stats: strange } = await scoped(() => { for (let round = 0; round < 2; round += 1) answer({ ...asked, somethingNew: 1 }) })
    assert.equal(strange['ocr-evidence'], undefined)
    broken += variants.length + 1
  }

  // 五、答案扫描图：存着的图、原卷、位置变了，都要重新画了再比。
  {
    // 两页纸，上面各画几个黑块。
    const drawing = blocks => {
      const page = at => `<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 400]/Contents ${at} 0 R>>`, ink = text => `<</Length ${text.length}>>stream\n${text}\nendstream`
      const parts = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2>>', page(5), page(6), ink(`${blocks} f`), ink('80 290 20 70 re f')]
      let text = '%PDF-1.4\n'
      const places = parts.map((part, index) => { const at = text.length; text += `${index + 1} 0 obj${part}\nendobj\n`; return at })
      const table = text.length
      return Buffer.from(`${text}xref\n0 7\n0000000000 65535 f \n${places.map(at => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 7/Root 1 0 R>>\nstartxref\n${table}\n%%EOF`, 'latin1')
    }
    const documentOf = blocks => { const bytes = drawing(blocks); return { documentId: 'answers', role: 'official_answers', mediaType: 'application/pdf', bytes, sha256: plainSha(bytes) } }
    const document = documentOf('40 300 60 40 re 150 330 30 30 re'), other = documentOf('60 310 60 40 re 170 300 30 30 re')
    const region = { x: 0.05, y: 0.05, width: 0.6, height: 0.3 }
    const figureAt = (raster, place = region, source = document) => ({ raster, source: { documentId: 'answers', documentSha256: source.sha256, locator: { page: 1, region: place } } })
    const raster = captureSourceReferenceFigure({ pdfBytes: document.bytes, page: 1, region })
    const otherRaster = captureSourceReferenceFigure({ pdfBytes: other.bytes, page: 1, region })
    const flipped = Buffer.from(raster.base64, 'base64')
    flipped[flipped.length >> 1] ^= 1
    const verdict = (figure, source = document) => { try { assertSourceReferenceFigureReplay({ figure, document: source }); return '通过' } catch (error) { return `${error.code} ${error.message}` } }
    const cases = [
      ['原样', figureAt(raster), document], ['换成别处的图', figureAt(otherRaster), document], ['原卷换了', figureAt(raster, region, other), other],
      ['位置挪了', figureAt(raster, { ...region, y: 0.2 }), document], ['图坏了一个字节', figureAt({ ...raster, base64: flipped.toString('base64') }), document],
      ['图坏了、校验值也跟着改', figureAt({ ...raster, base64: flipped.toString('base64'), sha256: plainSha(flipped) }), document],
      ['尺寸写错', figureAt({ ...raster, pixelWidth: raster.pixelWidth + 1 }), document],
    ]
    const cut = { pdfBytes: document.bytes, page: 1, region, density: 144 }
    // 只留最近的一页，所以相邻两刀各只差一样：页、位置、清晰度、原卷。
    const cuts = [{ page: 2 }, { region: { ...region, y: 0.2 } }, {}, { density: 100 }, { pdfBytes: other.bytes, density: 100 }], pieces = cuts.map(change => rasterPdfRegion({ ...cut, ...change }))
    assert.equal(new Set(pieces.map(written)).size, cuts.length)
    // 外壳和校验码都对、里面的画面坏了：要真解一遍才看得出来。
    const data = Buffer.from(raster.base64, 'base64'), at = data.indexOf('IDAT'), length = data.readUInt32BE(at - 4)
    data.fill(0xff, at + 10, at + 4 + length)
    data.writeUInt32BE(crc32(data.subarray(at, at + 4 + length)), at + 4 + length)
    const hollow = { ...raster, base64: data.toString('base64'), sha256: plainSha(data) }
    const decodes = picture => { try { assertSourceReferencePngDecodes(picture); return '通过' } catch (error) { return `${error.code} ${error.message}` } }
    assert.match(decodes(hollow), /failed bounded full image decoding/u)
    await scoped(() => { for (const picture of [raster, hollow, raster, hollow]) assert.equal(decodes(picture) === '通过', picture === raster) })
    const sizes = [raster, captureSourceReferenceFigure({ pdfBytes: document.bytes, page: 1, region: { ...region, height: 0.5 } })].map(({ base64 }) => Buffer.from(base64, 'base64'))
    const sized = sizes.map(identifyImage)
    assert.notDeepEqual(...sized)
    await scoped(() => { for (let round = 0; round < 2; round += 1) assert.deepEqual(sizes.map(identifyImage), sized) })
    const expected = cases.map(([, figure, source]) => verdict(figure, source))
    assert.deepEqual(expected.map(text => text === '通过'), [true, false, false, false, false, false, false], JSON.stringify(expected))
    await scoped(() => withPdfRegionsKept(() => {
      cases.forEach(([label, figure, source], index) => { for (const round of [1, 2]) { assert.equal(verdict(figure, source), expected[index], `${label} ${round}`); assert.equal(verdict(cases[0][1]), '通过') } })
      const decoded = decodeSourceReferencePng(raster), pixels = Buffer.from(decoded.pixels)
      decoded.pixels.fill(0)
      assert.ok(decodeSourceReferencePng(raster).pixels.equals(pixels), '拿到的人改了像素，不影响下一个')
      cuts.forEach((change, index) => assert.deepEqual(rasterPdfRegion({ ...cut, ...change }), pieces[index], `从同一页上切 ${index}`))
    }))
    broken += cases.length + cuts.length - 1
  }

  // 六、整张改动单：打开和不打开，备出来的每个文件、退回的代码和原因都一字不差；中途把卷弄坏，照样拦在同一处。
  {
    const word = (context, before, after) => ({ ruleId: 'X1.reviewed-text-edit', detail: { context, edits: [{ before, after }], reason: '对照原卷改', ownerRef: '合成依据' } })
    const SMART = word('one small promise', 'small', 'smart'), NOWHERE = word('no such words on this paper', 'such', 'more'), OTHER = word('use it inone day.', 'inone', 'in one')
    let jobs = 0
    const prepare = async (findings, { spoil, reuse, sheet = {} }) => {
      const home = path.join(root, `job-${jobs += 1}`), job = { sheetFile: path.join(home, 'sheet.json'), baseDirectory: directory, workDirectory: path.join(home, 'work'), pdf: 'now' }
      mkdirSync(home)
      writeFileSync(job.sheetFile, JSON.stringify({ schemaVersion: 'walk-findings-v1', paperId: PAPER_ID, revisionId: base.revision.id,
        findings: findings.map((finding, index) => ({ key: `k${index + 1}`, route: 'repair', ...finding })), ...sheet }))
      const run = () => withPdfRegionsKept(() => prepareOne(job, { freeze: standInFreeze(), spoil }))
      let result
      try { result = await (reuse ? withContentReuse(run) : run()) } catch (error) { result = { failed: `${error.code ?? ''} ${error.message}` } }
      delete result.seconds
      const ready = path.join(job.workDirectory, 'ready')
      const files = result.outcome === 'ready' ? Object.fromEntries(filesIn(ready).map(file => [file, plainSha(readFileSync(path.join(ready, file)))])) : {}
      return JSON.parse(JSON.stringify({ result, files }).replaceAll(home, '〔工作〕').replace(/\/run-\w{6}/gu, '/run'))
    }
    const flip = file => bundle => { const at = path.join(bundle, file), bytes = readFileSync(at); bytes[bytes.length >> 1] ^= 1; writeFileSync(at, bytes) }
    const cases = [
      ['改一个词', [SMART], {}, 'ready'], ['有一条改不成', [SMART, NOWHERE, OTHER], {}, 'ready'], ['全改不成', [NOWHERE], {}, 'returned'],
      ['底稿对不上', [SMART], { sheet: { revisionId: 'rev-00000000-0000-4000-8000-000000000009' } }, 'returned'],
      ...['materialization/listening-audio/playback.mp3', 'source/listening-audio.mp3', 'source/questions.pdf', 'source/answers.pdf', 'analysis-listening.json', 'paragraph-summaries-v1.json',
        'listening-review-evidence/whole-apple.json', 'materialization/nck1-source-materialization-v1.json', 'spelling-review-v1.json'].map(file => [`中途弄坏 ${file}`, [SMART], { spoil: flip(file) }, null]),
    ]
    // 收据里写着时间，两次要落在同一刻才比得了。
    const { now } = Date, RealDate = Date
    globalThis.Date = class extends RealDate { constructor(...given) { super(...(given.length ? given : [1_798_560_000_000])) } static now() { return 1_798_560_000_000 } }
    try {
      for (const [label, findings, options, ended] of cases) {
        const [plain, reused] = [await prepare(findings, { ...options, reuse: false }), await prepare(findings, { ...options, reuse: true })]
        assert.deepEqual(reused, plain, label)
        if (ended) assert.equal(plain.result.outcome, ended, `${label} ${JSON.stringify(plain.result)}`)
        else { assert.notEqual(plain.result.outcome, 'ready', `${label}：本来就该拦`); broken += 1 }
      }
    } finally { globalThis.Date = RealDate; assert.equal(Date.now, now) }
  }

  // 六之二、用完当场还内存，不等垃圾回收：定稿的内存峰值就在沿用结束之后（BUB-767）。
  {
    const held = () => process.memoryUsage().arrayBuffers
    let before, ran = 0
    const keep = () => reuseByContent('留', () => 'k', () => { ran += 1; return {} })
    const fill = () => { for (let at = 0; at < 4; at += 1) { const bytes = Buffer.alloc(12 * MB, at); assert.equal(sha256(bytes), plainSha(bytes)) } }
    giveBackCopies() // 没有打开沿用时什么也不做
    await withContentReuse(async () => {
      fill(); keep()
      before = held()
      // 等 PDF 出完的那段先还副本：结论照留，再遇到同样的内容从头算，仍是对的。
      giveBackCopies()
      assert(before - held() >= 40 * MB, '先还副本之后，它们还占着内存')
      fill(); fill(); keep()
      assert.equal(ran, 1)
      before = held()
    })
    assert(before - held() >= 40 * 1024 * 1024, '沿用结束后，留着的副本还占着内存')
  }

  // 七、只有备卷进程和定稿进程的入口打开它，网站主进程不许把定稿入口引进来。开关写 off 就退回每次从头算，而且带得进备卷的子进程；
  // 定稿的子进程原样带着网站的环境变量，在 verify-import-review-finalize-worker 里从真入口验。
  {
    const repo = path.resolve(import.meta.dirname, '..')
    const code = ['server', 'shared', 'scripts', 'app/src'].flatMap(folder => readdirSync(path.join(repo, folder), { recursive: true })
      .filter(file => /\.(?:mjs|js|ts|tsx)$/u.test(file) && !/node_modules|\.test\.mjs$/u.test(file)).map(file => path.join(folder, file)))
    const using = pattern => code.filter(file => pattern.test(readFileSync(path.join(repo, file), 'utf8'))).sort()
    assert.deepEqual(using(/\bwithContentReuse\b/u), ['scripts/change-sheet/prepare-one.mjs', 'scripts/verify-content-reuse.mjs',
      'server/import-review/finalizeWorker.mjs', 'server/paper-canonical/contentReuse.mjs'])
    assert.deepEqual(using(/(?:from|import)[\s(]*['"][^'"]*\/finalizeWorker\.mjs['"]/u), [], '定稿的计算只能另起进程跑')
    assert.equal(contentReuseEnabled({}), true)
    assert.equal(contentReuseEnabled({ EQB_CONTENT_REUSE: 'off' }), false)
    assert.equal(changeSheetWorkerEnv('/work', { EQB_CONTENT_REUSE: 'off' }).EQB_CONTENT_REUSE, 'off')
  }
  console.log(`PASS 备卷和定稿时同样的内容只算一遍；算过之后弄坏 ${broken} 种，结论和报错都和从头算的一样`)
} finally {
  shop.close()
  rmSync(root, { recursive: true, force: true })
}
