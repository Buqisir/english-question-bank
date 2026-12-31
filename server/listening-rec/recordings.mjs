// 同一段录音被不同卷重复收录（真题、模拟卷常见）时认成一段（BUB-475，方案第四节「重复录音去重」）。
// 旧的 transcriptKey 只比原文前 400 个字母完全相同，原文差几个词（改了人名、漏一句）就认不出来。
// 这里按原文 5 词片段的包含度：两段共有的片段占较短那段的 30% 以上（且至少 6 个）就算同一段录音，按连通分量归成一簇。
// 片段用「贴一段英文找原卷」的同一套归一化和片段哈希（shared/passage-locate/fingerprint.mjs），
// 说话人标签用内容指纹模块的规则去掉（shared/content-fingerprint/fingerprint.mjs），不另写一套。
import { stripSpeakerLabels } from '../../shared/content-fingerprint/fingerprint.mjs'
import { shingleHashes, words } from '../../shared/passage-locate/fingerprint.mjs'

// 一段至少要有这么多个片段才参与判断（太短的原文偶然重合的比例高）。
const MIN_SHINGLES = 8
// 出现在太多段里的片段（套话）不进倒排表，既省时间也不会把无关的段连起来。
const MAX_DOCUMENT_FREQUENCY = 24
// 包含度线 0.30（规划线程 12-10 在 mats.json 上看过 0.12–0.31 的对：0.26 以上大多是同一录音的改写，
// 0.19 以下开始有套话撞车）。宁可偏低：误并只少推一段，漏并会把同一段录音当同类再推一次。
export const RECORDING_CONTAINMENT = 0.3
// 共有片段至少这么多个，防短对话在小分母上误并。
export const RECORDING_MIN_SHARED = 6

/** 一段原文的 5 词片段哈希集合（去掉开头的「Text N」和每轮的说话人标签）。 */
export function recordingShingles(transcript) {
  // 原文常是一行到底（「W: … M: …」）：先在每个说话人标签前断行，标签规则只认行首。
  const text = stripSpeakerLabels(String(transcript || '').replace(/^\s*text\s*\d+\b/iu, ' ')
    .replace(/\s+(?=(?:M|W|Man|Woman|Boy|Girl)[ \t]*[:：])/gu, '\n'))
  return new Set(shingleHashes(words(text)))
}

/**
 * @param shingleSets  每段材料的片段集合（下标即材料下标）
 * @returns 每段的录音簇键（簇里下标最小的那段的下标），片段太少的为 null
 */
export function recordingClusters(shingleSets) {
  const steps = recordingClusterSteps(shingleSets)
  for (;;) {
    const step = steps.next()
    if (step.done) return step.value
  }
}

/** 同 recordingClusters，每 STEP_EVERY 段让出一次（labelStore 后台分片建快照用）。
 * 平时没人碰的片段会被换到磁盘，200 段一步要先读回 5 MB，生产上卡 0.3 秒（BUB-650）。 */
const STEP_EVERY = 20
export function* recordingClusterSteps(shingleSets) {
  const parent = shingleSets.map((_, index) => index)
  const find = index => {
    while (parent[index] !== index) {
      parent[index] = parent[parent[index]]
      index = parent[index]
    }
    return index
  }
  const usable = set => set && set.size >= MIN_SHINGLES
  const postings = new Map()
  for (let index = 0; index < shingleSets.length; index += 1) {
    const set = shingleSets[index]
    if (index % STEP_EVERY === 0) yield `recordings:postings:${index}`
    if (!usable(set)) continue
    for (const shingle of set) {
      let list = postings.get(shingle)
      if (!list) postings.set(shingle, list = [])
      list.push(index)
    }
  }
  for (let index = 0; index < shingleSets.length; index += 1) {
    const set = shingleSets[index]
    if (index % STEP_EVERY === 0) yield `recordings:pairs:${index}`
    if (!usable(set)) continue
    const shared = new Map()
    for (const shingle of set) {
      const list = postings.get(shingle)
      if (list.length > MAX_DOCUMENT_FREQUENCY) continue
      for (const other of list) if (other > index) shared.set(other, (shared.get(other) ?? 0) + 1)
    }
    for (const [other, count] of shared) {
      if (count >= RECORDING_MIN_SHARED && count >= RECORDING_CONTAINMENT * Math.min(set.size, shingleSets[other].size)) {
        const a = find(index)
        const b = find(other)
        if (a !== b) parent[Math.max(a, b)] = Math.min(a, b)
      }
    }
  }
  return shingleSets.map((set, index) => (usable(set) ? find(index) : null))
}
