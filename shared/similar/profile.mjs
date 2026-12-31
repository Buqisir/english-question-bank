// Similar passages v3 (Spec「相似篇章 v3：向量召回 + 规则重排」, Owner 2026-12-07 「开做吧」).
//
// One place defines the text each group is embedded from ("画像") and the two
// hashes that bind a stored vector to its inputs. The offline embedding script
// (scripts/similar/embed-revision.mjs) and the server loader
// (server/search/similarVectors.mjs) both import this module, so a vector is
// used only while the published summary, topics and genre still produce the
// same profile text. Change anything here → bump PROFILE_VERSION, which
// changes EMBEDDING_VERSION and makes every stored vector stale (rules fallback).
import { createHash } from 'node:crypto'

export const SIMILAR_VECTORS_SCHEMA_VERSION = 'similar-vectors-v1'
export const SIMILAR_VECTORS_FILE_NAME = 'similar-vectors-v1.json'
export const EMBEDDING_MODEL_ID = 'onnx-community/Qwen3-Embedding-0.6B-ONNX'
export const EMBEDDING_MODEL_DTYPE = 'q8'
export const EMBEDDING_DIMENSIONS = 1024
export const PROFILE_VERSION = 'profile-v1'
export const EMBEDDING_VERSION = `qwen3-0.6b-q8@${PROFILE_VERSION}`
// Same instruction on both sides: passage-to-passage similarity is symmetric.
export const EMBEDDING_INSTRUCTION = 'Instruct: 给定一道高考英语题目的内容画像，找出话题和内容相近的题目\nQuery: '

// Families that carry a passage-level similar recipe (writing has no summary yet).
export const SIMILAR_PROFILE_FAMILIES = new Set(['reading', 'cloze', 'seven-choices', 'grammar-fill'])

const TRAILING_PUNCTUATION = /[\s。．.！!？?；;，,、]+$/u

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function lastTopicSegment(label) {
  const parts = String(label || '').split('-').map(part => part.trim()).filter(Boolean)
  return parts.length ? parts[parts.length - 1] : ''
}

/** 中文大意：the group's paragraph summaries in paragraph order, joined by 「。」. */
export function groupSummaryText(summaryGroup) {
  const paragraphs = Array.isArray(summaryGroup?.paragraphs) ? summaryGroup.paragraphs : []
  return paragraphs
    .map(paragraph => String(paragraph?.summary || '').trim().replace(TRAILING_PUNCTUATION, ''))
    .filter(Boolean)
    .join('。')
}

/** Profile text = 中文大意 + 去重小话题 + 体裁. Returns null when the group has no summary. */
export function buildProfileText({ summary, topicLabels = [], genre = '' }) {
  const gist = String(summary || '').trim()
  if (!gist) return null
  const topics = [...new Set(topicLabels.map(lastTopicSegment).filter(Boolean))]
  const parts = [gist]
  if (topics.length) parts.push(`话题：${topics.join('、')}`)
  if (String(genre || '').trim()) parts.push(`体裁：${String(genre).trim()}`)
  return parts.join('。')
}

export function profileHash(profileText) {
  return `sha256:${sha256Hex(`${EMBEDDING_VERSION}\n${profileText}`)}`
}

/**
 * textHash: the English passage reduced to its letters, so the same article
 * reprinted in another paper (different numbering, blanks, punctuation or
 * line breaks) hashes the same. Used for duplicate removal, not similarity.
 */
export function normalizeEnglishForHash(text) {
  return String(text || '').toLowerCase().replace(/[^a-z]+/g, '')
}

export function textHash(text) {
  const normalized = normalizeEnglishForHash(text)
  return normalized.length >= 40 ? `sha256:${sha256Hex(normalized)}` : null
}

/** Plain text of canonical / materialization block trees (same walk as searchSidecars). */
export function blockTreeText(value) {
  if (!value || typeof value !== 'object') return ''
  if (Array.isArray(value)) return value.map(blockTreeText).join(' ')
  if (typeof value.text === 'string') return value.text
  return Object.entries(value)
    .filter(([key]) => !['sourceMap', 'sourceSpanRefs', 'contractRef', 'identity', 'media'].includes(key))
    .map(([, child]) => blockTreeText(child))
    .join(' ')
}

/**
 * Profiles for every supported group of one paper.
 * @param {{paragraphSummaries: object, publicSearchMetadata: object}} input
 * @returns {Map<string, {family, profileText, profileHash}>}
 */
export function buildPaperProfiles({ paragraphSummaries, publicSearchMetadata }) {
  const summaryByGroup = new Map()
  for (const group of paragraphSummaries?.groups || []) {
    if (group?.groupId) summaryByGroup.set(String(group.groupId), groupSummaryText(group))
  }
  const profiles = new Map()
  for (const group of publicSearchMetadata?.groups || []) {
    const groupId = String(group?.groupId || '')
    if (!groupId || !SIMILAR_PROFILE_FAMILIES.has(group.family)) continue
    const profileText = buildProfileText({
      summary: summaryByGroup.get(groupId),
      topicLabels: Array.isArray(group.topicLabels) ? group.topicLabels : [],
      genre: group.genre,
    })
    if (!profileText) continue
    profiles.set(groupId, { family: group.family, profileText, profileHash: profileHash(profileText) })
  }
  return profiles
}
