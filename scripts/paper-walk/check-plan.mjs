// The planner's own rules, read from a pack's plan summaries (BUB-530, R1/R2 as agreed 2026-12-22):
// up to 8 pages all blocks share one tier; line height up to 17 pt goes before the writing boxes, the boxes
// before line height above 17 pt; 0.25 pt may cost at most 50 mm of box (both boxes together).
// `old` is the pack this one replaces, if any: some rules only compare.
//   node scripts/paper-walk/check-plan.mjs <new pack.json> [<old pack.json>]
import { readFileSync } from 'node:fs'
import path from 'node:path'

const RANK = { strict: 0, flex15: 1, flex14: 2 }
const FULL = { application: 65, continuation: 57 }
const FLOOR = { application: 24, continuation: 27 }
const ACCEPTED = { orphanAccepted: '接受了孤行', lowStartAccepted: '接受了页底起篇', clozeStartInfeasible: '完形没能另起一页', applicationGivenTight: '应用文框很矮' }
const less = (a, b) => Object.keys(a).some(key => key in b && a[key] < b[key])
const total = box => Object.values(box).reduce((sum, mm) => sum + mm, 0)
const mm = box => Object.entries(box).map(([kind, height]) => `${kind} ${height}`).join('、')
const signed = value => `${value >= 0 ? '+' : ''}${Math.round(value * 100) / 100}`

/** @returns {{ problems: { class: string, detail: string }[], warnings: string[] }} */
export function checkPlans(plans, old = {}) {
  if (!plans || !Object.keys(plans).length) return { problems: [{ class: '拿不到分页计划', detail: '包里没有计划摘要' }], warnings: [] }
  const problems = [], warnings = []
  const bad = (kind, detail) => problems.push({ class: kind, detail })
  for (const [edition, plan] of Object.entries(plans)) {
    const before = old[edition]
    if (before && plan.pageCount !== before.pageCount) warnings.push(`${edition} ${before.pageCount}→${plan.pageCount} 页`)
    if (before && plan.tier !== before.tier) warnings.push(`${edition} 档 ${before.tier}→${plan.tier}`)
    for (const [flag, text] of Object.entries(ACCEPTED)) if (plan[flag]) warnings.push(`${edition} ${text}（${flag}）`)
  }
  const small = plans.listening8, smallBefore = old.listening8
  if (small?.tier === 'continuous') {
    const lineHeight = small.lineHeightPt[0], box = small.answerBoxHeightsMm, full = !less(box, FULL)
    if (lineHeight > 17 && !full) bad('R1 行距超过 17pt 但框没放满', `${lineHeight}pt，${mm(box)}`)
    if (small.pageCount < 8 && (lineHeight < 17 || !full)) bad('R1 不足 8 页但行距或框没用满', `${small.pageCount} 页，${lineHeight}pt，${mm(box)}`)
    if (smallBefore?.tier === 'continuous') {
      const was = smallBefore.lineHeightPt[0]
      const steps = Math.round((Math.min(lineHeight, 17) - Math.min(was, 17)) / 0.25), gain = total(box) - total(smallBefore.answerBoxHeightsMm)
      // More places to break (a heading kept with its text) may cost line height rightly: listed, not a problem.
      if (steps < 0 && gain < -steps * 50) warnings.push(`R1 行距降了但框增不到 50mm/档：${was}→${lineHeight}pt，框合计 ${signed(gain)}mm，块 ${smallBefore.blocks}→${small.blocks}`)
      if (steps > 0 && -gain > steps * 50) bad('R1 行距升了但框减超过 50mm/档', `${was}→${lineHeight}pt，框合计 ${signed(gain)}mm`)
    }
  }
  const large = plans.listeningComfort, body = plans.noListening8, largeBefore = old.listeningComfort
  if (large && body) {
    const box = large.answerBoxHeightsMm
    if (less(box, body.answerBoxHeightsMm) && large.pageCount < 12) bad('R2 框比原计划小但不到 12 页', `${large.pageCount} 页，${mm(box)}；原计划 ${mm(body.answerBoxHeightsMm)}`)
    if (large.tier in RANK && body.tier in RANK) {
      const aboveFloor = Object.entries(FLOOR).some(([kind, floor]) => (box[kind] ?? 0) > floor)
      if (RANK[large.tier] > RANK[body.tier] && (large.pageCount < 12 || aboveFloor)) bad('R2 降档但没到 12 页或框没到下限', `${body.tier}→${large.tier}，${large.pageCount} 页，${mm(box)}`)
    } else if (large.tier !== body.tier) warnings.push(`有听力大字与无听力大字的档无法比较：${large.tier} / ${body.tier}`)
    if (largeBefore?.pageCount === large.pageCount && large.lineHeightPt[0] < largeBefore.lineHeightPt[0]
      && Object.keys({ ...box, ...largeBefore.answerBoxHeightsMm }).every(kind => box[kind] === largeBefore.answerBoxHeightsMm[kind])) {
      bad('R2 同页数行距降、框没动', `${largeBefore.lineHeightPt[0]}→${large.lineHeightPt[0]}pt`)
    }
  }
  return { problems, warnings }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const plansOf = file => JSON.parse(readFileSync(file, 'utf8')).status?.plans
  console.log(JSON.stringify(checkPlans(plansOf(process.argv[2]), process.argv[3] && process.argv[3] !== '-' ? plansOf(process.argv[3]) : {})))
}
