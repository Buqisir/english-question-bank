import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { assertSimilarVectorsReady } from './fast-import.mjs'
import { EMBEDDING_VERSION, SIMILAR_VECTORS_FILE_NAME } from '../../shared/similar/profile.mjs'

test('a production push needs current similar vectors bound to this Candidate', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-similar-gate-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const fast = path.join(dir, 'fast'), paperDir = path.join(dir, 'paper')
  mkdirSync(fast); mkdirSync(paperDir)
  const ctx = { paperId: 'paper-gate', fast, paperDir }
  const candidateDigest = `sha256:${'b'.repeat(64)}`
  writeFileSync(path.join(paperDir, 'paragraph-summaries-v1.json'), JSON.stringify({ candidateDigest }))
  const vectors = (value) => writeFileSync(path.join(fast, SIMILAR_VECTORS_FILE_NAME), JSON.stringify(value))
  assert.throws(() => assertSimilarVectorsReady(ctx), /没有向量文件.*npm ci --prefix scripts\/similar/u)
  vectors({ embeddingVersion: 'qwen3-0.6b-q8@profile-v0', paperId: 'paper-gate', candidateDigest })
  assert.throws(() => assertSimilarVectorsReady(ctx), /不是当前的/u)
  vectors({ embeddingVersion: EMBEDDING_VERSION, paperId: 'paper-gate', candidateDigest: `sha256:${'c'.repeat(64)}` })
  assert.throws(() => assertSimilarVectorsReady(ctx), /不是本卷当前 Candidate/u)
  vectors({ embeddingVersion: EMBEDDING_VERSION, paperId: 'paper-gate', candidateDigest, groups: {} })
  assert.doesNotThrow(() => assertSimilarVectorsReady(ctx))
})
