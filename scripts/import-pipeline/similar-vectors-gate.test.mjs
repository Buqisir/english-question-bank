import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { assertSimilarVectorsReady } from './fast-import.mjs'
import { EMBEDDING_VERSION, SIMILAR_VECTORS_FILE_NAME, buildPaperProfiles } from '../../shared/similar/profile.mjs'

test('a production push needs vectors bound to this Candidate and to the current profiles', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-similar-gate-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const fast = path.join(dir, 'fast'), paperDir = path.join(dir, 'paper')
  mkdirSync(fast); mkdirSync(paperDir)
  const ctx = { paperId: 'paper-gate', fast, paperDir }
  const candidateDigest = `sha256:${'b'.repeat(64)}`
  const summaries = (text) => writeFileSync(path.join(paperDir, 'paragraph-summaries-v1.json'), JSON.stringify({ candidateDigest,
    groups: [{ groupId: 'g:reading-a', paragraphs: [{ paragraphId: 'p1', summary: text }] }] }))
  const metadata = { candidateDigest, groups: [{ groupId: 'g:reading-a', family: 'reading', topicLabels: ['人与自然-环境保护'], genre: '说明' },
    { groupId: 'g:writing', family: 'application-writing', topicLabels: ['人与社会-学校生活'], genre: '应用' }] }
  writeFileSync(path.join(paperDir, 'public-search-metadata-v1.json'), JSON.stringify(metadata))
  summaries('介绍城市屋顶养蜂。')
  const hashOf = () => buildPaperProfiles({ paragraphSummaries: JSON.parse(readFileSync(path.join(paperDir, 'paragraph-summaries-v1.json'))), publicSearchMetadata: metadata }).get('g:reading-a').profileHash
  const vectors = (value) => writeFileSync(path.join(fast, SIMILAR_VECTORS_FILE_NAME), JSON.stringify(value))
  const current = (groups = { 'g:reading-a': { profileHash: hashOf() } }) => ({ embeddingVersion: EMBEDDING_VERSION, paperId: 'paper-gate', candidateDigest, groups })
  assert.throws(() => assertSimilarVectorsReady(ctx), /没有向量文件.*npm ci --prefix scripts\/similar/u)
  vectors({ ...current(), embeddingVersion: 'qwen3-0.6b-q8@profile-v0' })
  assert.throws(() => assertSimilarVectorsReady(ctx), /不是当前的/u)
  vectors({ ...current(), candidateDigest: `sha256:${'c'.repeat(64)}` })
  assert.throws(() => assertSimilarVectorsReady(ctx), /不是本卷当前 Candidate/u)
  vectors(current())
  assert.doesNotThrow(() => assertSimilarVectorsReady(ctx))
  // A rewritten summary keeps the Candidate but changes the profile: old vectors must not pass.
  const old = current()
  summaries('介绍城市屋顶养蜂与社区花园。')
  vectors(old)
  assert.throws(() => assertSimilarVectorsReady(ctx), /对不上（g:reading-a）/u)
  vectors(current({ 'g:reading-a': { profileHash: hashOf() }, 'g:gone': { profileHash: 'x' } }))
  assert.throws(() => assertSimilarVectorsReady(ctx), /对不上（g:gone）/u)
  writeFileSync(path.join(paperDir, 'public-search-metadata-v1.json'), JSON.stringify({ ...metadata, candidateDigest: `sha256:${'d'.repeat(64)}` }))
  assert.throws(() => assertSimilarVectorsReady(ctx), /Candidate 不一致/u)
})

test('push-similar-vectors PUTs the file bytes to the paper route with the agent credential', async (t) => {
  const { createServer } = await import('node:http')
  const { spawn } = await import('node:child_process')
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-similar-upload-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, SIMILAR_VECTORS_FILE_NAME)
  const bytes = JSON.stringify({ schemaVersion: 'similar-vectors-v1', embeddingVersion: EMBEDDING_VERSION, paperId: 'paper-up', groups: {} })
  writeFileSync(file, bytes)
  const seen = []
  const server = createServer((request, response) => {
    let body = ''
    request.on('data', chunk => { body += chunk })
    request.on('end', () => {
      seen.push({ method: request.method, url: request.url, authorization: request.headers.authorization, type: request.headers['content-type'], body })
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true, paperId: 'paper-up', groups: 0, embeddingVersion: EMBEDDING_VERSION }))
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const origin = `http://127.0.0.1:${server.address().port}`
  const child = spawn(process.execPath, [path.join(import.meta.dirname, 'review.mjs'), 'push-similar-vectors', 'paper-up', '--file', file], {
    env: { ...process.env, QUESTION_BANK_IMPORT_OPS_ORIGIN: origin, QUESTION_BANK_IMPORT_OPS_AGENT_TOKEN: 'test-token' }, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = '', err = ''
  child.stdout.on('data', chunk => { out += chunk }); child.stderr.on('data', chunk => { err += chunk })
  const code = await new Promise(resolve => child.on('close', resolve))
  assert.equal(code, 0, err)
  assert.deepEqual(seen, [{ method: 'PUT', url: '/api/similar-vectors/paper-up', authorization: 'Bearer test-token', type: 'application/json', body: bytes }])
  assert.equal(JSON.parse(out.trim().split('\n').at(-1)).status, 'similar_vectors_uploaded')
})
