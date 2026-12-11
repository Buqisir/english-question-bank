// Listening topic vectors (BUB-475, Plan「检索、相似篇章与听力推荐算法完善方案」第四节, Owner 2026-12-10 19:14 PT).
//
// One vector per listening material (one recording segment), computed offline from the
// material's one-sentence Chinese summary with the same model and precision as the passage
// vectors (shared/similar/profile.mjs), and stored beside them under their own kind. The server
// only looks the vectors up; no model runs there.
//
// The profile text is the summary alone, with a listening instruction: that is exactly what the
// 30-seed / 396-pair blind evaluation measured (topic score 0.29 → 1.48). Change the text or the
// instruction → bump LISTENING_PROFILE_VERSION, which makes every stored vector stale (rules fallback).
import { createHash } from 'node:crypto'
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL_DTYPE, EMBEDDING_MODEL_ID } from './profile.mjs'

export const LISTENING_VECTORS_SCHEMA_VERSION = 'listening-vectors-v1'
export const LISTENING_PROFILE_VERSION = 'listening-v1'
export const LISTENING_EMBEDDING_VERSION = `qwen3-0.6b-${EMBEDDING_MODEL_DTYPE}@${LISTENING_PROFILE_VERSION}`
// Same instruction on both sides: material-to-material similarity is symmetric.
export const LISTENING_EMBEDDING_INSTRUCTION = 'Instruct: 给定一段高考英语听力材料的内容概要，找出场景和话题相近的听力材料\nQuery: '
export { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL_DTYPE, EMBEDDING_MODEL_ID }

const SEGMENT_ID_PATTERN = /^[a-z0-9][a-z0-9:_-]{0,127}$/

export function isListeningSegmentId(value) {
  return typeof value === 'string' && SEGMENT_ID_PATTERN.test(value)
}

/** Profile text = the material's Chinese summary (listening-analysis-v1 materials[].summaryZh); null without one. */
export function listeningProfileText(material) {
  const summary = String(material?.summaryZh ?? '').trim()
  return summary || null
}

export function listeningProfileHash(profileText) {
  return `sha256:${createHash('sha256').update(`${LISTENING_EMBEDDING_VERSION}\n${profileText}`, 'utf8').digest('hex')}`
}
