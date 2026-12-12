// 「再练同类」打分（Spec v2 第一刀）：
//   每段候选材料取它题目里的最高分：3·同设问类型 + 2·同陷阱×陷阱权重 + 1.5·话题 + 0.5·语速相近（差 ≤15%）。
// 排除种子所在的卷、跨卷重复收录的同一段录音；mode=new 排除做过的材料，mode=seen 只在做过的里挑。
// 前几段不来自同一套卷、不是同一个小话题。纯函数，不读文件、不调 AI。
// 底座 A（2026-12-10）：「最弱格加分」——候选题的设问类型是这个人的弱项时加 SCORE.weak × 弱度（弱度 = 1 − 技能分数，
// 由 state.mjs 的 weaknessOf 给）。只调序，不让本来不同类的材料进来。
//
// 话题一项两种算法（BUB-475，方案第四节）：
//   rules   小话题相同 1、话题组相同 0.6、否则 0（旧算法）。
//   vector  两段概要向量减均值后的余弦，按校准值线性折到 0–1（权重 1.5 不变）；挑选时「不能同小话题」
//           换成「和已挑的不太像」（余弦 < distinct），否则三段订餐会被当成重复砍掉两段。
//           种子没有向量就整次退回 rules；候选没有向量时保守折算：同小话题按校准的保守余弦，其余 0。
// 两种算法都按录音簇（原文片段包含度，recordings.mjs）去掉重复收录的同一段录音。
import { createHash } from 'node:crypto'
import { SCORE, STEM_TYPES, TRAP_TYPES, TRAP_WEIGHTS } from '../../shared/listening-rec/taxonomy.mjs'
import { EMBEDDING_DIMENSIONS } from '../../shared/similar/listeningProfile.mjs'

export const materialKey = (paperId, segmentId) => `${paperId}|${segmentId}`

function ruleTopic(a, b) {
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

function dot(matrix, a, b) {
  const offsetA = a * EMBEDDING_DIMENSIONS
  const offsetB = b * EMBEDDING_DIMENSIONS
  let sum = 0
  for (let i = 0; i < EMBEDDING_DIMENSIONS; i += 1) sum += matrix[offsetA + i] * matrix[offsetB + i]
  return sum
}

/** 种子和候选都在快照里有向量时的减均值余弦；否则 null。 */
export function vectorIndexOf(snapshot, material) {
  return snapshot?.vectors?.indexByKey?.get(materialKey(material.paperId, material.segmentId)) ?? null
}

export function scaleTopic(similarity, calibration) {
  const value = (similarity - calibration.topicLow) / (calibration.topicHigh - calibration.topicLow)
  return Math.min(1, Math.max(0, value))
}

/**
 * 这次排序用哪种话题算法。engine = 'vector' 且版本有校准值、种子有向量才用向量，否则 rules。
 * @returns {{ kind: 'rules' } | { kind: 'vector', calibration, matrix, seedIndex }}
 */
export function topicModel(snapshot, own, engine = 'rules') {
  const calibration = snapshot?.vectors?.calibration
  if (engine !== 'vector' || !calibration) return { kind: 'rules' }
  const seedIndex = vectorIndexOf(snapshot, own)
  if (seedIndex == null) return { kind: 'rules' }
  return { kind: 'vector', calibration, matrix: snapshot.vectors.matrix, seedIndex, ranker: calibration.ranker }
}

function topicOf(model, snapshot, own, material) {
  if (model.kind === 'rules') return { value: ruleTopic(own.topic, material.topic), similarity: null, index: null }
  const index = vectorIndexOf(snapshot, material)
  if (index == null) {
    // 候选没有向量：不能拿旧规则的 1 / 0.6 去压有向量的候选。同小话题按校准的保守余弦折算，其余 0。
    const same = own.topic.subtopic && own.topic.subtopic === material.topic.subtopic
    return { value: same ? scaleTopic(model.calibration.fallbackSimilarity, model.calibration) : 0, similarity: null, index: null }
  }
  const similarity = dot(model.matrix, model.seedIndex, index)
  return { value: scaleTopic(similarity, model.calibration), similarity, index }
}

function recordingOf(snapshot, material) {
  return snapshot?.recordingKeys?.get(materialKey(material.paperId, material.segmentId)) ?? material.transcriptKey ?? null
}

/**
 * @param snapshot  from createListeningRecLabelStore().getSnapshot()
 * @param seed      from seedOf()
 * @param options.attempted  Set of materialKey the user has practised
 * @param options.sameTrapOnly  「我的错题」里的「同坑新题」：只要有题和种子掉的是同一类坑的材料
 * @param options.weakness  Map stemType → 弱度 0–1（最弱格加分）
 * @param options.engine  话题算法：'rules'（默认）或 'vector'
 * @returns ordered candidates [{ material, score, reasons, similarity }]; callers keep the first readable ones.
 *   返回数组上挂 ranker（'rules' 或校准值里的 ranker 名），日志用。
 */
export function rankMaterials(snapshot, seed, { mode = 'new', attempted = new Set(), limit = 3, sameTrapOnly = false, weakness = new Map(), engine = 'rules' } = {}) {
  const weak = stemType => SCORE.weak * (weakness.get(stemType) ?? 0)
  const own = seed.material
  const model = topicModel(snapshot, own, engine)
  const ownRecording = recordingOf(snapshot, own)
  const scored = []
  for (const material of snapshot.materials) {
    if (material.paperId === own.paperId) continue
    if (ownRecording && recordingOf(snapshot, material) === ownRecording) continue
    const seen = attempted.has(materialKey(material.paperId, material.segmentId))
    if (mode === 'new' ? seen : !seen) continue
    const { value: topic, similarity, index } = topicOf(model, snapshot, own, material)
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
      scored.push({ material, score, sameStem, sameTrap: true, questionId: trapped[0].questionId, topic, similarity, index })
      continue
    }
    // 设问、陷阱、话题一样都不沾的不推（只剩语速相近不算同类）。
    if (best.sameStem || best.sameTrap || topic > 0) scored.push({ material, ...best, topic, similarity, index })
  }
  // 同分时按种子打散，别总挑字母序靠前的卷。
  const picked = pickDiverse(snapshot, scored, `${own.paperId}|${own.segmentId}`, limit, model,
    candidate => reasonsOf(seed, candidate, candidate.material, model))
  // 不可枚举：数组照旧按元素比较，日志从 ranked.ranker 取。
  Object.defineProperty(picked, 'ranker', { value: model.kind === 'vector' ? model.ranker : 'rules' })
  return picked
}

/**
 * 排序后挑：前几段不来自同一套卷、不是同一段录音（录音簇），也不太像——
 * rules 下是「不同小话题」；vector 下是「和已挑的余弦 < distinct」，没有向量的一方退回「不同小话题」。
 */
function pickDiverse(snapshot, scored, salt, limit, model, reasons) {
  const tie = material => createHash('md5').update(`${salt}|${material.paperId}|${material.segmentId}`).digest('hex')
  scored.sort((a, b) => b.score - a.score || (tie(a.material) < tie(b.material) ? -1 : 1))
  const picked = []
  const papers = new Set()
  const subtopics = new Set()
  const recordings = new Set()
  const tooAlike = candidate => {
    if (model.kind === 'rules') return Boolean(candidate.material.topic.subtopic && subtopics.has(candidate.material.topic.subtopic))
    return picked.some(chosen => (chosen.index != null && candidate.index != null
      ? dot(model.matrix, chosen.index, candidate.index) >= model.calibration.distinct
      : Boolean(candidate.material.topic.subtopic && candidate.material.topic.subtopic === chosen.material.topic.subtopic)))
  }
  for (const candidate of scored) {
    const { material } = candidate
    if (papers.has(material.paperId)) continue
    if (tooAlike(candidate)) continue
    const recording = recordingOf(snapshot, material)
    if (recording && recordings.has(recording)) continue
    papers.add(material.paperId)
    if (material.topic.subtopic) subtopics.add(material.topic.subtopic)
    if (recording) recordings.add(recording)
    picked.push({
      material, score: candidate.score, questionId: candidate.questionId, index: candidate.index ?? null,
      similarity: candidate.similarity == null ? null : Math.round(candidate.similarity * 10000) / 10000,
      reasons: reasons(candidate),
    })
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
  return pickDiverse(snapshot, scored, `stem|${stemType}|${salt}`, limit, { kind: 'rules' },
    () => [{ kind: 'stemType', label: `问「${STEM_TYPES[stemType]}」` }])
}

function reasonsOf(seed, candidate, material, model) {
  const reasons = []
  if (candidate.sameStem) reasons.push({ kind: 'stemType', label: `同样问「${STEM_TYPES[seed.stemType]}」` })
  if (candidate.sameTrap) reasons.push({ kind: 'trap', label: `同样的坑「${TRAP_TYPES[seed.trap]}」` })
  const sameSubtopic = material.topic.subtopic && material.topic.subtopic === seed.material.topic.subtopic
  if (model.kind === 'vector') {
    // 小话题相同照旧「同话题」；否则够像才写「场景相近」（沿用现有的理由标签，不加新界面）。
    if (sameSubtopic && candidate.topic > 0) reasons.push({ kind: 'topic', label: `同话题「${material.topic.subtopic}」` })
    else if (candidate.similarity != null && candidate.similarity >= model.calibration.strong) reasons.push({ kind: 'topic', label: '场景相近' })
    return reasons
  }
  if (candidate.topic === 1 && material.topic.subtopic) reasons.push({ kind: 'topic', label: `同话题「${material.topic.subtopic}」` })
  else if (candidate.topic > 0 && material.topic.themeGroup) reasons.push({ kind: 'topic', label: `相近话题「${material.topic.themeGroup}」` })
  return reasons
}
