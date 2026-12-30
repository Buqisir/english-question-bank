// 同形词的原形（BUB-561）：found 既是「创立」的词头，又是 find 的过去式。查 found 时词条页要把 find 的常用义也列出来，
// 谁在前按卷子里这个词形判给谁多。结果预先算好放 otter-data/form-bases.json（读词条时不再扫出现记录），
// 由 scripts/paper-dictionary/otter-index/build-form-bases.mjs 生成，verify-otter-index 查它没过期。
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { missingQuotes } from '../../shared/paper-dictionary/halfQuotes.mjs'
import { hasManyBlanks, isBlankPrompt, isCutAtTitle, isErrorCorrectionGroup } from './exampleRules.mjs'
import { readSenseSkipList } from './senseSkipList.mjs'
import { paperSourceOf, paperYearOf } from './paperIds.mjs'
import { readSharedForms } from './sharedForms.mjs'

export const FORM_BASE_SENSE_LIMIT = 3
// be 的系动词、助动词义也是动词用法（being）。
const isVerbUse = sense => /^(?:v|linking v|aux|modal)/u.test(sense.pos ?? '')
// lighter、cooler 是形容词、副词的比较级，不是动词变形：原形一节列形容词、副词义（BUB-596）。
const isDegreeForm = tags => tags.includes('comparative') || tags.includes('superlative')
const isDegreeUse = sense => /^ad[jv]/u.test(sense.pos ?? '')

const dataDirOf = rootDir => path.join(rootDir, 'server', 'paper-dictionary', 'otter-data')
export const formBasesPath = rootDir => path.join(dataDirOf(rootDir), 'form-bases.json')

/** 词形标签 → 学生看得懂的叫法。 */
export function formLabel(tags) {
  const has = tag => tags.includes(tag)
  if (has('past') && has('participle')) return '过去式和过去分词'
  if (has('past')) return '过去式'
  if (has('participle')) return has('present') ? '-ing 形式' : '过去分词'
  if (has('present') && has('singular')) return '第三人称单数'
  if (has('comparative')) return '比较级'
  if (has('superlative')) return '最高级'
  return '变形'
}

/** 来源：form-snapshot.json 是生产索引一次只读快照（词形 → 义项 → 判过的次数、按词形的出现次数、候选例句），随仓库走，生成结果可复算。 */
export const formSnapshotPath = rootDir => path.join(dataDirOf(rootDir), 'form-snapshot.json')
// 原形是虚词（be）的不逐处判义，次数和候选都不可靠：列哪几个义项、各配哪一句由内容线程定，写在这里。
// 别的词形也可以写：自动挑的句子不贴切时（found「找到」），用这里给那个义项定的一句。
export const formPicksPath = rootDir => path.join(dataDirOf(rootDir), 'form-example-picks.json')

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const wordOf = form => new RegExp(`(?<![\\p{L}\\p{M}])${form}(?![\\p{L}\\p{M}])`, 'iu')
// 单看读不顺的开头（And that’s what mattered…、They could…）往后排；长度越接近 60 个字符越靠前。
const LEANING = /^["“‘]?(?:and|but|so|or|because|it|they|he|she|this|that|these|those)\b/iu
// 挖了两个以上空的句子最后才用（先于真题、模拟之分）。
// 引号只剩一半或不成对的（页面会补，但多半是从对话中间切开的）、写作给的段首提示也往后排。
const exampleKey = ({ tier, text }) => {
  const quotes = missingQuotes(text)
  const odd = quotes.before || quotes.after || text.split('“').length !== text.split('”').length
  return [hasManyBlanks(text) ? 1 : 0, tier === 'gaokao' ? 0 : 1, Math.abs(text.length - 60) + (LEANING.test(text) ? 60 : 0) + (odd ? 60 : 0)
    + (/^Paragraph \d/u.test(text) ? 200 : 0)]
}
const compareKeys = (a, b) => a.map((value, at) => value - b[at]).find(Boolean) ?? 0

/** 快照的查询结果（form-snapshot-query.mjs 每行一个 JSON）→ form-snapshot.json 的内容。 */
export function formSnapshotFrom(lines, takenAt) {
  const forms = {}
  const at = row => (forms[row.form] ??= { judged: {}, counts: {}, examples: [] })
  for (const row of lines) {
    // 同形词头是这次才立的，取数时还没进匹配：它一次都没判到，不是卷子里没有这个意思。
    if (row.k === 'new') at(row).newOwn = true
    else if (row.k === 'judged') at(row).judged[row.sense] = row.n
    // 一份卷一条：[次数, 题组数]。按卷存，卷子转正或撤下后次数跟着读者看得到的卷走，不用重取快照。
    else if (row.k === 'count') (at(row).counts[row.entry] ??= {})[row.paper] = [row.n, row.groups]
    else if (row.k === 'example') {
      const { k: _k, form: _form, before, after, ...example } = row
      // 短文改错的错句、被 Mrs. 切断的句子、语法填空括号里的提示词不当例句，和词条例句同一条规则。
      if (isErrorCorrectionGroup(row.group) || isCutAtTitle(row.text, before, after)
        || isBlankPrompt(row.text, row.start, row.end)) continue
      at(row).examples.push(example)
    } else throw new Error(`看不懂的一行：${JSON.stringify(row).slice(0, 120)}`)
  }
  return { version: 1, note: '生产词典索引一次只读快照，由 build-form-bases.mjs --snapshot 写入，不手改；查询在 form-snapshot-query.mjs。', takenAt, forms }
}

/**
 * 词条页先列原形还是词头自己：卷子里判给原形的多就先列原形（found → find）。词头刚立、还没判过（newOwn）时次数不能比，先列词头。
 * 从这个原形分出来的词头（heated、painting）自己的意思先列，原形多出一倍以上才反过来（BUB-789）。
 */
export const listsBaseFirst = ({ sole, newOwn, judged }, derived = false) => sole === true || (!newOwn && judged.base > judged.own * (derived ? 2 : 1))

/** 撤下的义项按 moves 算到去处；去处为空的不算。 */
function readSnapshot(rootDir) {
  const { moves = {} } = readJson(path.join(dataDirOf(rootDir), 'sense-moves.json'))
  const liveId = senseId => (Object.hasOwn(moves, senseId) ? moves[senseId] : senseId)
  return new Map(Object.entries(readJson(formSnapshotPath(rootDir)).forms).map(([form, { judged, counts, examples, newOwn }]) => {
    const senses = new Map()
    for (const [senseId, n] of Object.entries(judged)) if (liveId(senseId)) senses.set(liveId(senseId), (senses.get(liveId(senseId)) ?? 0) + n)
    return [form, { newOwn, judged: senses, counts, examples: examples.map(item => ({ ...item, sense: liveId(item.sense) })) }]
  }))
}

/** 有原形一节的词形 → [同形词头, …原形]：shared-forms.json 的 forms，加上 sole 里归原形、又有同形词头的
 *（saw、felt）：卷子里这个写法平时都是原形，查词时原形在前。快照查询也按这份名单取。 */
export function formRows(rootDir) {
  const { forms, sole } = readSharedForms(rootDir)
  const soleRows = [...sole].flatMap(([form, [baseId]]) => {
    const file = path.join(dataDirOf(rootDir), 'entries', `w-${form}.json`)
    const ownId = `w:${form}`
    return ownId !== baseId && existsSync(file) && readJson(file).headword === form ? [[form, [ownId, baseId]]] : []
  })
  return [...forms, ...soleRows].sort(([a], [b]) => (a < b ? -1 : 1))
}

export function buildFormBases(rootDir) {
  const { sole } = readSharedForms(rootDir)
  const snapshot = readSnapshot(rootDir)
  const { forms: picks, baseFirst = [] } = readJson(formPicksPath(rootDir))
  // 新立的词头判过、快照重取以后就按次数排，名单里的词要一起拿掉，不留一份管不着的名单。
  for (const form of baseFirst) if (!snapshot.get(form)?.newOwn) throw new Error(`${form}：词头已经进过匹配，从 form-example-picks.json 的 baseFirst 里去掉`)
  const skipped = new Set(readSenseSkipList(rootDir).ids)
  const readEntry = id => readJson(path.join(dataDirOf(rootDir), 'entries', `${id.replace(':', '-')}.json`))
  const out = {}
  for (const [form, [ownId, ...baseIds]] of formRows(rootDir)) {
    const { judged: senseCounts, counts, examples, newOwn } = snapshot.get(form) ?? { judged: new Map(), counts: {}, examples: [] }
    const total = entryId => [...senseCounts].reduce((sum, [senseId, n]) => sum + (senseId.startsWith(`${entryId}#`) ? n : 0), 0)
    const [base] = baseIds.map(id => ({ id, n: total(id) })).sort((a, b) => b.n - a.n)
    const entry = readEntry(base.id)
    const tags = entry.forms.filter(item => item.form.toLowerCase() === form).flatMap(item => item.tags ?? [])
    const uses = entry.senses.filter(isDegreeForm(tags) ? isDegreeUse : isVerbUse)
    let senses
    let chosen
    if (skipped.has(base.id)) {
      if (!picks[form]) throw new Error(`${form}：原形 ${base.id} 在虚词名单里，要在 form-example-picks.json 里定义项和例句`)
      senses = Object.keys(picks[form])
      chosen = picks[form]
    } else {
      // 动词变形只列动词义，比较级只列形容词、副词义；这个词形自己判过的义项在前，其余按真题、模拟次数。
      // 这个词形一次没判到的义项不列（不然只能配别的变形的句子）；一个都没有时（amazed）不出这一节，页面只留一行「看 amaze 的全部意思」。
      const score = sense => [senseCounts.get(sense.senseId) ?? 0, sense.folded ? 0 : 1, sense.counts.gaokao, sense.counts.mock]
      const live = uses.filter(sense => !sense.folded || senseCounts.has(sense.senseId))
      const ranked = (live.length ? live : uses).map(sense => ({ sense, key: score(sense) })).sort((a, b) => compareKeys(b.key, a.key))
      senses = ranked.filter(({ key }) => key[0] > 0).slice(0, FORM_BASE_SENSE_LIMIT).map(({ sense }) => sense.senseId)
      chosen = Object.fromEntries(senses.flatMap(senseId => {
        const [best] = picks[form]?.[senseId] ? [picks[form][senseId]] : examples.filter(item => item.sense === senseId && wordOf(form).test(item.text)).sort((a, b) => compareKeys(exampleKey(a), exampleKey(b)))
        return best ? [[senseId, best]] : []
      }))
      // 只剩一个义项、又没有能放的本词形例句（frightened）：整节不出，也只留那一行链接。词条自带的例句也算，页面会退回去用它。
      const hasOwn = senseId => chosen[senseId] || uses.find(sense => sense.senseId === senseId).examples
        .some(({ text, source }) => wordOf(form).test(text) && !isErrorCorrectionGroup(source?.groupId))
      if (senses.length === 1 && !hasOwn(senses[0])) senses = []
    }
    out[form] = { ownId, entryId: base.id, label: formLabel(tags), judged: { own: total(ownId), base: base.n },
      ...sole.has(form) ? { sole: true } : {}, // 从原形分出来的词头（heated）旧判跟着搬过来，已经数得到，按次数排；一次都没数到的才算新立。
      ...newOwn && !total(ownId) && !baseFirst.includes(form) ? { newOwn: true } : {}, senses,
      // 次数只数写成这个词形的原形，不是整个原形（being 页不写 be 的次数）。
      ...(counts[base.id] && { counts: counts[base.id] }),
      examples: Object.fromEntries(Object.entries(chosen).map(([senseId, { paper, title, group, paragraph, sentence, start, end, text }]) =>
        [senseId, { paper, title, group, paragraph, sentence, start, end, text }])) }
  }
  return out
}

/** 徽章用的次数：只算这个读者看得到的卷；单位和整个词条的徽章一样，真题数卷，模拟数篇（题组）。 */
export function formCounts(papers, isHidden) {
  const counts = { real: 0, papers: 0, mock: 0, mockGroups: 0, byYear: {} }
  for (const [paperId, [n, groups]] of Object.entries(papers)) {
    if (isHidden(paperId)) continue
    if (paperSourceOf(paperId) === 'mock') {
      counts.mock += n
      counts.mockGroups += groups
      continue
    }
    const year = paperYearOf(paperId)
    counts.real += n
    counts.papers += 1
    if (year) counts.byYear[year] = (counts.byYear[year] ?? 0) + n
  }
  return counts
}

export function readFormBases(dataDir) {
  try {
    return JSON.parse(readFileSync(path.join(dataDir, 'form-bases.json'), 'utf8')).forms ?? {}
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw error
  }
}
