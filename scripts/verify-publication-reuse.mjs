// BUB-755：一次发布里同样的内容只整套核一遍。沿用结论之前每样文件都要重新读、重新算校验值，
// 所以核过一遍之后再改坏任何一样，都必须和整套核对一样拦下、报同样的错。
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { importCanonicalCandidate } from '../shared/paper-canonical/compiler.mjs'
import { digestJson, sha256 } from '../shared/paper-canonical/stable.mjs'
import { materializeNck1CanonicalRequest } from '../server/paper-canonical/nck1MaterializationCanonicalRequest.mjs'
import { admitCanonicalPaperImport, validateCanonicalPublicationBundle } from '../server/paper-canonical/publication.mjs'
import { publicationReuseEnabled, withPublicationReuse } from '../server/paper-canonical/publicationReuse.mjs'
import { SOURCE_CAPTURE_ARTIFACT_PATH, SOURCE_CAPTURE_AT_REST_PATH, detachSourceCaptureBytes } from '../server/paper-canonical/sourceCaptureAtRest.mjs'
import { makeFixture } from './verify-nck1-source-materialization.mjs'

const audio = new TextEncoder().encode('fixture audio')
function seal(sourceAssetVersion) {
  const materialization = makeFixture({ listening: true })
  const documents = materialization.documents.map((document, index) => {
    const bytes = new TextEncoder().encode('%PDF-1.7 reuse'.padEnd(100, String(index)))
    Object.assign(document, { sha256: sha256(bytes), byteLength: bytes.byteLength })
    return { documentId: document.documentId, bytes }
  })
  const input = { kind: 'nck1-source-materialization', materializationBytes: new TextEncoder().encode(JSON.stringify(materialization)), documents, media: [],
    listeningAudio: { relativePath: 'listening/playback.mp3', sha256: sha256(audio), byteLength: audio.byteLength, durationSeconds: 300, mediaType: 'audio/mpeg' } }
  const { candidate, issues } = importCanonicalCandidate(input)
  assert.deepEqual(issues, [])
  const { request } = materializeNck1CanonicalRequest(input, { schemaVersion: 'teacher-confirmation-v1',
    candidateDigest: candidate.candidateDigest, sourceDigest: candidate.source.sha256, confirmed: true })
  const admitted = admitCanonicalPaperImport({ request, sourceAssetVersion, listeningAudioBytes: audio })
  assert.ok(admitted.ok, JSON.stringify(admitted.diagnostics))
  return admitted.sealed
}
const sealed = seal(1)
const { manifest, sourceAsset } = sealed
const audioPath = manifest.listeningAudio.relativePath
// 两种放法：原卷记录整份放，或拆开放（线上版本目录里是拆开的）。
const whole = { ...sealed.artifacts, ...sealed.sourceEvidence, [audioPath]: audio }
const atRest = detachSourceCaptureBytes(whole[SOURCE_CAPTURE_ARTIFACT_PATH], sealed.sourceEvidence)
assert.ok(atRest)
const { [SOURCE_CAPTURE_ARTIFACT_PATH]: _whole, ...detached } = { ...whole, [SOURCE_CAPTURE_AT_REST_PATH]: atRest }
const content = files => ({ manifest, sourceAsset, readArtifact: file => files[file] ?? null })
const outcome = input => { try { validateCanonicalPublicationBundle(input); return '通过' } catch (error) { return error.code || error.message } }
const flip = bytes => { const copy = new Uint8Array(bytes); copy[copy.length >> 1] ^= 1; return copy }
const scoped = async run => { let stats; const value = await withPublicationReuse(run, { onStats: found => { stats = found } }); return { value, stats } }

// 不打开就和以前一样；打开后第二遍起沿用，结论和整套核出来的一字不差，也改不动。
const plain = validateCanonicalPublicationBundle(content(whole))
{
  const read = []
  const { value, stats } = await scoped(async () => {
    const first = validateCanonicalPublicationBundle(content(whole))
    await null
    const reused = validateCanonicalPublicationBundle({ ...content(whole), manifest: structuredClone(manifest),
      readArtifact: file => { read.push(file); return whole[file] ?? null } })
    validateCanonicalPublicationBundle(content(detached))
    return [first, reused]
  })
  assert.deepEqual(stats, { full: 1, reused: 2 })
  for (const result of value) assert.deepEqual(result, plain)
  // 沿用的结论里每一层都冻住；字节数组冻不了，单独列出来，多一处就要想清楚。
  const loose = []
  const seen = new Set()
  const walk = (item, at) => {
    if (!item || typeof item !== 'object' || seen.has(item)) return
    seen.add(item)
    if (ArrayBuffer.isView(item)) return void loose.push(at)
    assert.ok(Object.isFrozen(item), `没冻住：${at}`)
    if (item instanceof Map) for (const [key, child] of item) walk(child, `${at}<${key}>`)
    for (const [key, child] of Object.entries(item)) walk(child, `${at}.${key}`)
  }
  for (const [key, child] of Object.entries(value[1])) if (key !== 'manifest') walk(child, key)
  assert.ok(seen.size > 1000)
  assert.deepEqual(loose, [])
  assert.throws(() => { value[1].projected.nodes[0].kind = 'x' }, TypeError)
  assert.throws(() => { value[1].groups[0].identity.groupId = 'x' }, TypeError)
  assert.throws(() => { value[0].sourceCapture.documents.push({}) }, TypeError)
  assert.deepEqual([...new Set(read)].sort(), Object.keys(whole).sort(), '沿用之前，正文、证据、原卷记录和录音都要重读')
}

// 核过一遍之后逐个弄坏：改一个字节、少一截、整份没了。报错必须和不沿用时完全相同，而且不能留下可沿用的结论。
let broken = 0
async function mustStop(label, damaged, good = content(whole)) {
  const expected = outcome(damaged)
  assert.notEqual(expected, '通过', `${label}：整套核对本来就该拦`)
  const { value, stats } = await scoped(async () => [outcome(good), outcome(good), outcome(damaged), outcome(damaged), outcome(good)])
  assert.deepEqual(value, ['通过', '通过', expected, expected, '通过'], label)
  assert.ok(stats.reused >= 1, label)
  broken += 1
}
for (const [name, files] of [['整份放', whole], ['拆开放', detached]]) {
  for (const [file, bytes] of Object.entries(files)) {
    for (const [how, value] of [['改一个字节', flip(bytes)], ['少一截', bytes.slice(0, -2)], ['没了', undefined]]) {
      await mustStop(`${name} ${file} ${how}`, content({ ...files, [file]: value }), content(files))
    }
  }
}
for (const bytes of [flip(sourceAsset), sourceAsset.slice(1), null]) await mustStop('原卷字节', { ...content(whole), sourceAsset: bytes })
for (const [key, value] of Object.entries({ sourceAssetVersion: 9, paperId: 'paper-other', listeningAudio: null, artifacts: [], sourceEvidence: undefined })) {
  await mustStop(`清单 ${key}`, { ...content(whole), manifest: { ...manifest, [key]: value } })
}

// 内容改了、文件里自己写的 digest 照旧，清单也重封得天衣无缝：只认读到的字节，所以照样拦。
const capture = manifest.artifacts.find(artifact => artifact.role === 'source_capture')
for (const [label, edit] of Object.entries({
  '原卷长度': value => { value.documents[0].byteLength += 1 },
  '原卷内容': value => { value.documents[0].encodedBytes = 'QUJD' },
  '出处指向': value => { value.sourceSpans[0].documentDigest = `sha256:${'0'.repeat(64)}` },
  '答案': value => { value.assertions[0].answer = 'Z' },
})) {
  const forged = JSON.parse(new TextDecoder().decode(whole[SOURCE_CAPTURE_ARTIFACT_PATH]))
  edit(forged)
  const bytes = new TextEncoder().encode(JSON.stringify(forged))
  const { publicationDigest: _digest, ...base } = { ...manifest, artifacts: manifest.artifacts.map(artifact =>
    artifact === capture ? { ...artifact, byteLength: bytes.byteLength, sha256: sha256(bytes) } : artifact) }
  await mustStop(`伪造${label}`, { ...content({ ...whole, [SOURCE_CAPTURE_ARTIFACT_PATH]: bytes }),
    manifest: { ...base, publicationDigest: digestJson(base) } })
}

// 校验值算不进去的键（值是 undefined）也不能混过去。
await mustStop('清单多一个空键', { ...content(whole), manifest: { ...manifest, extraKey: undefined } })

// 换一版就是另一份内容，要重新整套核；跑完或报错以后不留东西；两次发布互不沿用。
{
  const next = seal(2)
  const other = { ...content({ ...next.artifacts, ...next.sourceEvidence, [audioPath]: audio }), manifest: next.manifest, sourceAsset: next.sourceAsset }
  const { stats } = await scoped(() => { for (const input of [content(whole), other, content(whole), other]) assert.equal(outcome(input), '通过') })
  assert.deepEqual(stats, { full: 2, reused: 2 })
  let late, release
  const gate = new Promise(resolve => { release = resolve })
  const parallel = await Promise.all([1, 2].map(() => scoped(async () => {
    late ||= gate.then(() => validateCanonicalPublicationBundle(content(whole)))
    await null
    return outcome(content(whole))
  })))
  for (const item of parallel) assert.deepEqual(item, { value: '通过', stats: { full: 1, reused: 0 } })
  release()
  assert.equal(Object.isFrozen((await late).groups), false, '发布结束后才跑到的核对不再沿用')
  await assert.rejects(withPublicationReuse(() => { throw new Error('发布出错') }), /发布出错/)
}

// 只有发布进程打开它；网站进程和别的代码都不许打开。开关写 off 就退回每次整套核。
{
  const root = path.resolve(import.meta.dirname, '..')
  const users = ['server', 'shared'].flatMap(dir => readdirSync(path.join(root, dir), { recursive: true })
    .filter(file => /\.mjs$/.test(file) && !/node_modules|\.test\.mjs$/.test(file)).map(file => path.join(dir, file)))
    .filter(file => /\bwithPublicationReuse\b/.test(readFileSync(path.join(root, file), 'utf8')))
  assert.deepEqual(users.sort(), ['server/import-review/promotionWorker.mjs', 'server/paper-canonical/publicationReuse.mjs'])
  assert.equal(publicationReuseEnabled({}), true)
  assert.equal(publicationReuseEnabled({ EQB_PUBLICATION_REUSE: 'off' }), false)
}
console.log(`PASS 同样的内容一次发布只整套核一遍；核过之后弄坏 ${broken} 种都和整套核对一样拦下`)
