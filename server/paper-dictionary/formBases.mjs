// 同形词的原形（BUB-561）：found 既是「创立」的词头，又是 find 的过去式。查 found 时词条页要把 find 的常用义也列出来，
// 谁在前按卷子里这个词形判给谁多。结果预先算好放 otter-data/form-bases.json（读词条时不再扫出现记录），
// 由 scripts/paper-dictionary/otter-index/build-form-bases.mjs 生成，verify-otter-index 查它没过期。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { readSharedForms } from './sharedForms.mjs'

export const FORM_BASE_SENSE_LIMIT = 3
// be 的系动词、助动词义也是动词用法（being）。
const isVerbUse = sense => /^(?:v|linking v|aux|modal)/u.test(sense.pos ?? '')

const dataDirOf = rootDir => path.join(rootDir, 'server', 'paper-dictionary', 'otter-data')
export const formBasesPath = rootDir => path.join(dataDirOf(rootDir), 'form-bases.json')

/** 词形标签 → 学生看得懂的叫法。 */
export function formLabel(tags) {
  const has = tag => tags.includes(tag)
  if (has('past') && has('participle')) return '过去式和过去分词'
  if (has('past')) return '过去式'
  if (has('participle')) return has('present') ? '-ing 形式' : '过去分词'
  if (has('present') && has('singular')) return '第三人称单数'
  return '变形'
}

/** 判义次数的来源：form-judgments.json 是生产索引一次只读计数（词形 → 义项 → 次数），随仓库走，生成结果可复算。 */
export const formJudgmentsPath = rootDir => path.join(dataDirOf(rootDir), 'form-judgments.json')

/** 撤下的义项按 moves 算到去处；去处为空的不算。 */
function judgedByForm(rootDir) {
  const { moves = {} } = JSON.parse(readFileSync(path.join(dataDirOf(rootDir), 'sense-moves.json'), 'utf8'))
  const { forms } = JSON.parse(readFileSync(formJudgmentsPath(rootDir), 'utf8'))
  return new Map(Object.entries(forms).map(([form, senses]) => {
    const counts = new Map()
    for (const [senseId, n] of Object.entries(senses)) {
      const target = Object.hasOwn(moves, senseId) ? moves[senseId] : senseId
      if (target) counts.set(target, (counts.get(target) ?? 0) + n)
    }
    return [form, counts]
  }))
}

export function buildFormBases(rootDir) {
  const { forms } = readSharedForms(rootDir)
  const judged = judgedByForm(rootDir)
  const readEntry = id => JSON.parse(readFileSync(path.join(dataDirOf(rootDir), 'entries', `${id.replace(':', '-')}.json`), 'utf8'))
  const out = {}
  for (const [form, [ownId, ...baseIds]] of [...forms].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const senseCounts = judged.get(form) ?? new Map()
    const total = entryId => [...senseCounts].reduce((sum, [senseId, n]) => sum + (senseId.startsWith(`${entryId}#`) ? n : 0), 0)
    const [base] = baseIds.map(id => ({ id, n: total(id) })).sort((a, b) => b.n - a.n)
    const entry = readEntry(base.id)
    const tags = entry.forms.filter(item => item.form.toLowerCase() === form).flatMap(item => item.tags ?? [])
    // 同形的都是动词变形，只列动词义；这个词形自己判过的义项在前，其余按真题、模拟次数。
    const score = sense => [senseCounts.get(sense.senseId) ?? 0, sense.folded ? 0 : 1, sense.counts.gaokao, sense.counts.mock]
    const verbs = entry.senses.filter(isVerbUse)
    const live = verbs.filter(sense => !sense.folded || senseCounts.has(sense.senseId))
    const senses = (live.length ? live : verbs).map(sense => ({ sense, key: score(sense) }))
      .sort((a, b) => b.key.map((value, at) => value - a.key[at]).find(Boolean) ?? 0)
      .slice(0, FORM_BASE_SENSE_LIMIT).map(({ sense }) => sense.senseId)
    if (senses.length) out[form] = { ownId, entryId: base.id, label: formLabel(tags), judged: { own: total(ownId), base: base.n }, senses }
  }
  return out
}

export function readFormBases(dataDir) {
  try {
    return JSON.parse(readFileSync(path.join(dataDir, 'form-bases.json'), 'utf8')).forms ?? {}
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw error
  }
}
