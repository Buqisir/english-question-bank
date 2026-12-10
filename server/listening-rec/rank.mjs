// 「再练同类」打分（Spec v2 第一刀）：
//   每段候选材料取它题目里的最高分：3·同设问类型 + 2·同陷阱×陷阱权重 + 1.5·话题 + 0.5·语速相近（差 ≤15%）。
// 排除种子所在的卷、跨卷重复收录的同一段录音；mode=new 排除做过的材料，mode=seen 只在做过的里挑。
// 前几段不来自同一套卷、不是同一个小话题。纯函数，不读文件、不调 AI。
// 底座 A（2026-12-10）：「最弱格加分」——候选题的设问类型是这个人的弱项时加 SCORE.weak × 弱度（弱度 = 1 − 技能分数，
// 由 state.mjs 的 weaknessOf 给）。只调序，不让本来不同类的材料进来。
import { createHash } from 'node:crypto'
import { SCORE, STEM_TYPES, TRAP_TYPES, TRAP_WEIGHTS } from '../../shared/listening-rec/taxonomy.mjs'

export const materialKey = (paperId, segmentId) => `${paperId}|${segmentId}`

function topicScore(a, b) {
  if (a.subtopic && a.subtopic === b.subtopic) return 1
  if (a.themeGroup && a.themeGroup === b.themeGroup) return 0.6
  return 0
}

function trapWeight(trap) {
  return TRAP_WEIGHTS[trap] ?? 1
}

/** 找到种子题所在的材料和它的标签；选中的错项有陷阱标签才算进来。 */
export function seedOf(snapshot, { paperId, questionId, choice }) {
  const material = snapshot.materials.find(entry => entry.paperId === paperId && entry.questionIds.includes(questionId))
  if (!material) return null
  const question = material.questions.find(entry => entry.questionId === questionId)
  const trap = choice ? snapshot.labels.get(paperId)?.questions[questionId]?.traps[choice] ?? null : null
  return { material, stemType: question.stemType, trap: trap && trap !== 'other' ? trap : null }
}

/**
 * @param snapshot  from createListeningRecLabelStore().getSnapshot()
 * @param seed      from seedOf()
 * @param options.attempted  Set of materialKey the user has practised
 * @param options.sameTrapOnly  「我的错题」里的「同坑新题」：只要有题和种子掉的是同一类坑的材料
 * @param options.weakness  Map stemType → 弱度 0–1（最弱格加分）
 * @returns ordered candidates [{ material, score, reasons }]; callers keep the first readable ones.
 */
export function rankMaterials(snapshot, seed, { mode = 'new', attempted = new Set(), limit = 3, sameTrapOnly = false, weakness = new Map() } = {}) {
  const weak = stemType => SCORE.weak * (weakness.get(stemType) ?? 0)
  const own = seed.material
  const scored = []
  for (const material of snapshot.materials) {
    if (material.paperId === own.paperId) continue
    if (own.transcriptKey && material.transcriptKey === own.transcriptKey) continue
    const seen = attempted.has(materialKey(material.paperId, material.segmentId))
    if (mode === 'new' ? seen : !seen) continue
    const topic = topicScore(own.topic, material.topic)
    const nearRate = own.rate && material.rate && Math.abs(material.rate - own.rate) <= SCORE.rateTolerance * own.rate
    let best = null
    for (const question of material.questions) {
      const sameStem = question.stemType === seed.stemType
      const sameTrap = Boolean(seed.trap && question.traps.has(seed.trap))
      const score = SCORE.stemType * sameStem + SCORE.trap * trapWeight(seed.trap) * sameTrap
        + SCORE.topic * topic + SCORE.rate * Boolean(nearRate) + weak(question.stemType)
      if (!best || score > best.score) best = { score, sameStem, sameTrap, questionId: question.questionId }
    }
    if (sameTrapOnly) {
      // 同坑优先：在同坑的题里取最高分（设问、话题再加分）。
      const trapped = material.questions.filter(question => seed.trap && question.traps.has(seed.trap))
      if (!trapped.length) continue
      const sameStem = trapped.some(question => question.stemType === seed.stemType)
      const score = SCORE.trap + SCORE.stemType * sameStem + SCORE.topic * topic + SCORE.rate * Boolean(nearRate)
        + Math.max(...trapped.map(question => weak(question.stemType)))
      scored.push({ material, score, sameStem, sameTrap: true, questionId: trapped[0].questionId, topic })
      continue
    }
    // 设问、陷阱、话题一样都不沾的不推（只剩语速相近不算同类）。
    if (best.sameStem || best.sameTrap || topic > 0) scored.push({ material, ...best, topic })
  }
  // 同分时按种子打散，别总挑字母序靠前的卷。
  return pickDiverse(scored, `${own.paperId}|${own.segmentId}`, limit, candidate => reasonsOf(seed, candidate, candidate.material))
}

/** 排序后挑：前几段不来自同一套卷、不是同一个小话题、不是同一段录音。 */
function pickDiverse(scored, salt, limit, reasons) {
  const tie = material => createHash('md5').update(`${salt}|${material.paperId}|${material.segmentId}`).digest('hex')
  scored.sort((a, b) => b.score - a.score || (tie(a.material) < tie(b.material) ? -1 : 1))
  const picked = []
  const papers = new Set()
  const subtopics = new Set()
  const transcripts = new Set()
  for (const candidate of scored) {
    const { material } = candidate
    if (papers.has(material.paperId)) continue
    if (material.topic.subtopic && subtopics.has(material.topic.subtopic)) continue
    if (material.transcriptKey && transcripts.has(material.transcriptKey)) continue
    papers.add(material.paperId)
    if (material.topic.subtopic) subtopics.add(material.topic.subtopic)
    if (material.transcriptKey) transcripts.add(material.transcriptKey)
    picked.push({ material, score: candidate.score, questionId: candidate.questionId, reasons: reasons(candidate) })
    // 调用方还要过一遍“当前账号能不能读”，多给一些备选。
    if (picked.length >= limit * 4) break
  }
  return picked
}

/**
 * 不带种子题、按设问类型练新题（今日听力「最弱项」、技能条「练这一类新题」）：
 * 有这一类题的材料；陷阱是这个人弱项的加分（trapWeakness: Map trap → 弱度），再按话题、卷子打散。
 * mode=new 排除做过的，mode=seen 只在做过的里挑。
 */
export function rankByStemType(snapshot, stemType, { mode = 'new', attempted = new Set(), limit = 3, trapWeakness = new Map(), salt = '' } = {}) {
  const scored = []
  for (const material of snapshot.materials) {
    const seen = attempted.has(materialKey(material.paperId, material.segmentId))
    if (mode === 'new' ? seen : !seen) continue
    const matching = material.questions.filter(question => question.stemType === stemType)
    if (!matching.length) continue
    let best = null
    for (const question of matching) {
      const trapBonus = Math.max(0, ...[...question.traps].map(trap => (trapWeakness.get(trap) ?? 0) * trapWeight(trap)))
      const score = SCORE.stemType + SCORE.weak * trapBonus
      if (!best || score > best.score) best = { score, questionId: question.questionId }
    }
    scored.push({ material, ...best, sameStem: true, sameTrap: false, topic: 0 })
  }
  return pickDiverse(scored, `stem|${stemType}|${salt}`, limit,
    () => [{ kind: 'stemType', label: `问「${STEM_TYPES[stemType]}」` }])
}

function reasonsOf(seed, candidate, material) {
  const reasons = []
  if (candidate.sameStem) reasons.push({ kind: 'stemType', label: `同样问「${STEM_TYPES[seed.stemType]}」` })
  if (candidate.sameTrap) reasons.push({ kind: 'trap', label: `同样的坑「${TRAP_TYPES[seed.trap]}」` })
  if (candidate.topic === 1 && material.topic.subtopic) reasons.push({ kind: 'topic', label: `同话题「${material.topic.subtopic}」` })
  else if (candidate.topic > 0 && material.topic.themeGroup) reasons.push({ kind: 'topic', label: `相近话题「${material.topic.themeGroup}」` })
  return reasons
}
