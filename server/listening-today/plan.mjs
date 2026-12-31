// 今日听力（听力题本后续规划 E 部分，Owner 2026-12-10 同意）：每天固定三项，做完就结束。
//   ① 1 段没做过的新材料，挑最弱的设问类型；② 2 句到期的听写（单词复习的 FSRS 排程，见 routes.mjs）；
//   ③ 1 段做过、最近错过的材料，从作答开始重听（原文在核对后才出现）。
// 不打卡、不显示红点、不发提醒、不追加。
// 纯函数：只看「今天开始之前」的作答，所以一天之内结果不变，做完的那项按今天的作答标成已完成，不会被换掉。
// 参考：Anki 每日上限与新旧卡分开（deck options），Pelánek 掌握度先用近期加权计数，样本不够不下结论。
import { createHash } from 'node:crypto'
import { STEM_TYPES } from '../../shared/listening-rec/taxonomy.mjs'
import { materialKey, rankMaterials } from '../listening-rec/rank.mjs'

const DAY_MS = 24 * 60 * 60 * 1000
/** 一个设问类型至少做过这么多题，才拿来判断「最弱」。 */
export const WEAK_MIN_ANSWERS = 3
/** 近期加权：两周前的一次作答只算一半。 */
const HALF_LIFE_DAYS = 14
/** 重听的材料至少隔一天，刚做完的第二天不马上重听。 */
const REPLAY_MIN_GAP_DAYS = 1

const hash = text => createHash('sha256').update(text).digest('hex')

/**
 * 每个设问类型的近期加权正确率（拉普拉斯平滑），只用今天之前、有对错的作答。
 * @returns Map<stemType, { answers, correct, score }>
 */
export function stemTypeSkills(snapshot, history, dayStart) {
  const before = Date.parse(dayStart)
  const skills = new Map()
  for (const row of history) {
    const at = Date.parse(row.attemptedAt)
    if (!(at < before) || row.correct === null || row.correct === undefined) continue
    const stemType = snapshot.labels.get(row.paperId)?.questions[row.questionId]?.stemType
    if (!stemType) continue
    const weight = 0.5 ** ((before - at) / DAY_MS / HALF_LIFE_DAYS)
    const skill = skills.get(stemType) ?? { answers: 0, correct: 0, weight: 0, weightedCorrect: 0 }
    skill.answers += 1
    skill.correct += row.correct ? 1 : 0
    skill.weight += weight
    skill.weightedCorrect += row.correct ? weight : 0
    skills.set(stemType, skill)
  }
  for (const skill of skills.values()) skill.score = (skill.weightedCorrect + 1) / (skill.weight + 2)
  return skills
}

/** 样本够的设问类型里分数最低的；并列按今天的日子打散。没有就 null。 */
export function weakestStemType(skills, dayKey) {
  let best = null
  for (const [stemType, skill] of skills) {
    if (skill.answers < WEAK_MIN_ANSWERS) continue
    const tie = hash(`${dayKey}|${stemType}`)
    if (!best || skill.score < best.score || (skill.score === best.score && tie < best.tie)) best = { stemType, score: skill.score, tie }
  }
  return best && { id: best.stemType, label: STEM_TYPES[best.stemType], score: best.score }
}

/** 每题今天之前的最近一次作答。 */
function latestBefore(history, dayStart) {
  const before = Date.parse(dayStart)
  const latest = new Map()
  for (const row of history) {
    if (!(Date.parse(row.attemptedAt) < before)) continue
    const key = `${row.paperId}|${row.questionId}`
    const seen = latest.get(key)
    if (!seen || row.attemptedAt > seen.attemptedAt) latest.set(key, row)
  }
  return [...latest.values()]
}

function materialRef(material, reason) {
  return {
    paperId: material.paperId, segmentId: material.segmentId, groupId: material.groupId,
    questionId: material.questionIds[0], paperTitle: material.paperTitle,
    questionNumbers: material.questionIds.map(id => Number(id.split(':').at(-1))),
    topic: material.topic, reason,
  }
}

/**
 * @param snapshot   listeningRecLabelStore.getSnapshot()
 * @param history    [{ paperId, segmentId, groupId, questionId, correct: 0|1|null, attemptedAt, source }]，这个学习者全部作答
 * @param dayStart   学习者当地今天 0 点（ISO）
 * @param dayKey     学习者当地日期 YYYY-MM-DD，用来在并列时稳定打散
 * @param readable   (paperId) => boolean，当前账号读得到、且标签和发布版本一致
 * @returns { weakest, fresh, replay }；fresh / replay 为 null 表示今天没有可挑的
 */
export function planToday({ snapshot, history, dayStart, dayKey, userKey = '', readable = () => true }) {
  const before = Date.parse(dayStart)
  const attemptedBefore = new Set(history.filter(row => Date.parse(row.attemptedAt) < before)
    .map(row => materialKey(row.paperId, row.segmentId)))
  const todayKeys = new Set(history.filter(row => Date.parse(row.attemptedAt) >= before)
    .map(row => materialKey(row.paperId, row.segmentId)))
  const skills = stemTypeSkills(snapshot, history, dayStart)
  const weakest = weakestStemType(skills, dayKey)
  const latest = latestBefore(history, dayStart)
  const byKey = new Map(snapshot.materials.map(material => [materialKey(material.paperId, material.segmentId), material]))

  // ① 新材料：拿最弱类型里最近一道错题当种子，走「再练同类」的打分（只要没做过的）。
  let fresh = null
  if (weakest) {
    const seeds = latest.filter(row => row.correct === 0
      && snapshot.labels.get(row.paperId)?.questions[row.questionId]?.stemType === weakest.id)
      .sort((a, b) => (a.attemptedAt < b.attemptedAt ? 1 : -1))
    for (const row of seeds) {
      const material = snapshot.materials.find(entry => entry.paperId === row.paperId && entry.questionIds.includes(row.questionId))
      if (!material) continue
      const trap = row.choice ? snapshot.labels.get(row.paperId)?.questions[row.questionId]?.traps[row.choice] ?? null : null
      const seed = { material, stemType: weakest.id, trap: trap && trap !== 'other' ? trap : null }
      const picked = rankMaterials(snapshot, seed, { mode: 'new', attempted: attemptedBefore, limit: 3 })
        .find(candidate => readable(candidate.material.paperId))
      if (picked) {
        fresh = materialRef(picked.material, { kind: 'weakest', stemType: weakest })
        break
      }
    }
  }
  // 没有种子（作答还少、错题没标签）：在没做过的材料里按日子挑一段；有最弱类型时先找含这一类题的。
  if (!fresh) {
    const unseen = snapshot.materials.filter(material => !attemptedBefore.has(materialKey(material.paperId, material.segmentId))
      && readable(material.paperId))
    const typed = weakest ? unseen.filter(material => material.questions.some(question => question.stemType === weakest.id)) : []
    const pool = typed.length ? typed : unseen
    const pick = pool.map(material => ({ material, tie: hash(`${dayKey}|${userKey}|${material.paperId}|${material.segmentId}`) }))
      .sort((a, b) => (a.tie < b.tie ? -1 : 1))[0]?.material
    if (pick) fresh = materialRef(pick, typed.length ? { kind: 'weakest', stemType: weakest } : { kind: 'explore' })
  }

  // ③ 重听：今天之前最近一次还错着、且隔了至少一天的材料里，最近错的那段；都没有就挑最久没练的一段。
  let replay = null
  const lastByMaterial = new Map()
  for (const row of latest) {
    const key = materialKey(row.paperId, row.segmentId)
    const entry = lastByMaterial.get(key) ?? { last: row.attemptedAt, wrongAt: null, row }
    if (row.attemptedAt > entry.last) entry.last = row.attemptedAt
    if (row.correct === 0 && (!entry.wrongAt || row.attemptedAt > entry.wrongAt)) entry.wrongAt = row.attemptedAt
    lastByMaterial.set(key, entry)
  }
  const spaced = [...lastByMaterial.entries()].filter(([key, entry]) => key !== (fresh && materialKey(fresh.paperId, fresh.segmentId))
    && before - Date.parse(entry.last) >= REPLAY_MIN_GAP_DAYS * DAY_MS && readable(entry.row.paperId))
  const wrong = spaced.filter(([, entry]) => entry.wrongAt).sort((a, b) => (a[1].wrongAt < b[1].wrongAt ? 1 : -1))
  const oldest = [...spaced].sort((a, b) => (a[1].last < b[1].last ? -1 : 1))
  const [replayKey, replayEntry] = wrong[0] ?? oldest[0] ?? []
  if (replayKey) {
    const material = byKey.get(replayKey)
    const { row } = replayEntry
    replay = material ? materialRef(material, { kind: replayEntry.wrongAt ? 'wrong' : 'oldest', lastAt: replayEntry.last })
      : {
        // 没有推荐标签的卷也能重听：按作答记的段和题打开（走「我的错题」的取段接口）。
        paperId: row.paperId, segmentId: row.segmentId, groupId: row.groupId, questionId: row.questionId,
        paperTitle: null, questionNumbers: null, topic: null,
        reason: { kind: replayEntry.wrongAt ? 'wrong' : 'oldest', lastAt: replayEntry.last },
      }
  }

  const done = ref => Boolean(ref && todayKeys.has(materialKey(ref.paperId, ref.segmentId)))
  return {
    weakest,
    fresh: fresh && { ...fresh, done: done(fresh) },
    replay: replay && { ...replay, done: done(replay) },
  }
}

/** 学习者当地日期和当天 0 点。时区不认识时按 UTC。 */
export function localDay(now, timeZone) {
  let zone = 'UTC'
  try {
    // 只认 IANA 名字的样子（America/Los_Angeles），超长或怪字符直接按 UTC。
    if (timeZone && timeZone.length <= 64 && /^[A-Za-z0-9_+\-/]+$/.test(timeZone)) { new Intl.DateTimeFormat('en-US', { timeZone }).format(now); zone = timeZone }
  } catch { /* 不认识的时区按 UTC */ }
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(now).map(part => [part.type, part.value]))
  const dayKey = `${parts.year}-${parts.month}-${parts.day}`
  const sinceMidnight = ((Number(parts.hour) * 60 + Number(parts.minute)) * 60 + Number(parts.second)) * 1000 + now.getUTCMilliseconds()
  return { dayKey, dayStart: new Date(now.getTime() - sinceMidnight).toISOString(), timeZone: zone }
}
