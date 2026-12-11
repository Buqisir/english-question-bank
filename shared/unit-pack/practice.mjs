// 单元包选题（服务端出纸和单元页「练一练」共用一套规矩；Fable 12-10 定「两边用同一个选题函数」）。
// 原写在出纸线程的 server/unit-pack/practice.mjs（BUB-386），单元页线程（BUB-385）挪到 shared/ 并加了 exclude，
// 服务端那边改成从这里转出。只有纯函数，不读盘、不碰库，浏览器里也能跑。
//
// 单元包一键出纸（BUB-386，规格「单元包」一键出纸，Owner 2026-12-10 13:11 PT 同意）：
// 老师在教材单元页勾练法和题数 → 从单元包挑题 → 作为草稿卷内容块（kind = unit-pack-practice）放进草稿卷，走现有打印。
//
// 这里只有纯函数，不读盘、不碰库：
// - selectPracticeEntries(pack, {counts, wordKeys}) 选题，返回引用 [{type, wordKey, sid}]（草稿卷 payload 只存这个）；
// - resolvePracticeEntry(pack, entry) 打印时按引用从当前包现取句子；包重建后取不到就给 null（块里跳过、题号重排）。
// 包由单元页线程的 server/unit-pack/store.mjs 读（QUESTION_BANK_UNIT_PACK_ROOT），已按读者可见性滤过；
// 包格式见 docs/cuts/unit-pack/pack-v1.md。
//
// 三种练法（包里 words[].exercises 的三类）：
//   blank 原句挖空（给首字母）· form 给原形填形式（括号里给原形）· zh 给中文写英文（上一行整句中文，英文句挖空给首字母）
// 选题规矩（Fable 验收 12-10）：按包里词的顺序（高考价值降序）每词轮流取；同一个词在一张纸上最多出现在两道题里；
// 同一句不出两次；默认 挖空 7 / 变形 3 / 中译 3（36 份生产包实排都在一页 A4 内；8/4/4 有 22 个单元排到第二页），
// 再按估算行数保证一页放得下（estimatePrintLines，见下）。

export const UNIT_PRACTICE_KIND = 'unit-pack-practice'
export const UNIT_PRACTICE_TYPES = ['blank', 'form', 'zh']
export const UNIT_PRACTICE_DEFAULT_EDITION = 'pep-2019'
export const UNIT_PRACTICE_DEFAULT_COUNTS = Object.freeze({ blank: 7, form: 3, zh: 3 })
export const UNIT_PRACTICE_MAX_PER_TYPE = 20
export const UNIT_PRACTICE_MAX_ITEMS = 40
export const UNIT_PRACTICE_MAX_PER_WORD = 2
export const UNIT_KEY_PATTERN = /^[a-z][a-z0-9]{0,7}-(?:u[0-9]{1,2}|welcome)$/
export const UNIT_PRACTICE_SID_PATTERN = /^[0-9a-f]{16}$/
// 词键：w:<词条>、t:<教材项>（教材短语带空格，如 t:stir up）。
export const UNIT_PRACTICE_WORD_KEY_PATTERN = /^[a-z]{1,3}:[^\u0000-\u001f]{1,100}$/u

export class UnitPracticeError extends Error {
  constructor(message, status = 400, code = 'UNIT_PRACTICE_INVALID') {
    super(message)
    this.status = status
    this.code = code
  }
}

const invalid = message => new UnitPracticeError(message)

/** 题数：只认三种练法，非负整数，每种 ≤ 20，合计 ≤ 40；没给的用默认（给了 counts 就只按给的，没给的那种算 0）。 */
export function normalizePracticeCounts(raw) {
  if (raw === undefined || raw === null) return { ...UNIT_PRACTICE_DEFAULT_COUNTS }
  if (typeof raw !== 'object' || Array.isArray(raw)) throw invalid('题数无效')
  const counts = {}
  for (const type of UNIT_PRACTICE_TYPES) {
    const value = raw[type] ?? 0
    if (!Number.isInteger(value) || value < 0 || value > UNIT_PRACTICE_MAX_PER_TYPE) throw invalid(`每种练法 0–${UNIT_PRACTICE_MAX_PER_TYPE} 道`)
    counts[type] = value
  }
  const total = UNIT_PRACTICE_TYPES.reduce((sum, type) => sum + counts[type], 0)
  if (total === 0) throw invalid('至少要一道题')
  if (total > UNIT_PRACTICE_MAX_ITEMS) throw invalid(`一张最多 ${UNIT_PRACTICE_MAX_ITEMS} 道`)
  return counts
}

/** 包里一个词某种练法的题（按包里的先后）。 */
function exercisesOf(word, type) {
  const list = word?.exercises?.[type]
  return Array.isArray(list) ? list : []
}

/**
 * 选题。wordKeys 给了就只在这些词里挑（顺序仍按包里的高考价值顺序）。
 * 返回 { entries, counts, shortBy, trimmedForPage }：shortBy[type] = 想要几道但包里只够几道时差的数（页面提示「这个单元只够 N 道」）；
 * onePage（默认）时按估算行数保证一页 A4 放得下，放不下去掉的数记在 trimmedForPage（页面提示「一页放不下，少出 N 道」）。
 *
 * 规矩（Fable 第二轮 12-10）：
 * - 一张纸上同一词条组先只出一次（短语和它的中心词算一组：focus 和 focus on），三种练法都轮过一遍还不够数，才允许第二道；
 * - 原句挖空只出答案是词头本身或常规屈折的句子（按教材词表的词性：名词只认复数，动词认三单、过去式、-ing……）；
 *   词性变了的（title n. → titled）归到「用所给词的正确形式填空」，括号里给词头；
 * - 同一句不在一张纸上出两次。
 */
export function selectPracticeEntries(pack, { counts: rawCounts, wordKeys, onePage = true, exclude, headLines = 0 } = {}) {
  // headLines：卷头多占的行（「班级 姓名」行算 1 行），估算时从一页里扣掉。
  const counts = normalizePracticeCounts(rawCounts)
  // exclude：已经出过的句子 id（单元页「换一组」用），这次不再选。
  const excluded = exclude ? new Set([...exclude].map(String)) : null
  const allowed = Array.isArray(wordKeys) && wordKeys.length ? new Set(wordKeys.map(String)) : null
  const allWords = (Array.isArray(pack?.words) ? pack.words : []).filter(word => word && typeof word.key === 'string')
  const words = allWords.filter(word => !word.untested && (!allowed || allowed.has(word.key)))
  const groupOf = wordGroups(allWords)
  const usesByGroup = new Map()
  const usedSids = new Set()
  const picked = []
  const wanted = { ...counts }
  for (let round = 0; round < UNIT_PRACTICE_MAX_PER_WORD; round += 1) {
    for (const type of UNIT_PRACTICE_TYPES) {
      for (const word of words) {
        if (wanted[type] === 0) break
        const group = groupOf.get(word.key) ?? word.key
        if ((usesByGroup.get(group) ?? 0) !== round) continue
        // 这个词能用的题（按包里的先后，即质量顺序）；有不长的（挖空、变形 ≤ 2 行，中译 ≤ 3 行）先用不长的，好让一页放得下。
        const usable = candidatesOf(word, type)
          .filter(item => UNIT_PRACTICE_SID_PATTERN.test(String(item?.sid ?? '')) && !usedSids.has(item.sid) && !excluded?.has(item.sid))
          .map(item => resolvePracticeEntry(pack, { type, wordKey: word.key, sid: item.sid }))
          .filter(item => item && looksLikeSentence(item))
        // 引号不成对的（从长引语里切出来的半句，纸上只见一个 ” 或 “）往后放，实在没有别的才用。
        const short = item => estimatePrintLines(item) <= (type === 'zh' ? 3 : 2)
        const exercise = usable.find(item => short(item) && quotesBalanced(item.text))
          ?? usable.find(item => quotesBalanced(item.text)) ?? usable.find(short) ?? usable[0]
        if (!exercise) continue
        picked.push({ type, wordKey: word.key, sid: exercise.sid, lines: estimatePrintLines(exercise) })
        usedSids.add(exercise.sid)
        usesByGroup.set(group, round + 1)
        wanted[type] -= 1
      }
    }
  }
  const shortBy = Object.fromEntries(UNIT_PRACTICE_TYPES.filter(type => wanted[type] > 0).map(type => [type, wanted[type]]))
  // 纸上按练法分节，每节里照挑出的先后。
  const entries = UNIT_PRACTICE_TYPES.flatMap(type => picked.filter(entry => entry.type === type))
  // 一页 A4 放不下就从题最多的那种练法末尾去掉（每次一道），直到放得下；去掉的记在 trimmedForPage。
  // 这里按估算行数；出纸接口另用真排版量出的高度再裁一次（practiceFit.mjs），估算只当快速预判。
  const fitted = onePage
    ? trimPracticeToPage(entries, { cost: entry => entry.lines, sectionCost: () => 1, budget: UNIT_PRACTICE_PAGE_LINES - (Number(headLines) || 0) })
    : { entries, trimmedForPage: {} }
  const trimmedForPage = fitted.trimmedForPage
  entries.splice(0, entries.length, ...fitted.entries)
  return { entries: entries.map(({ lines, ...entry }) => entry), counts, shortBy, trimmedForPage }
}

function isPhraseWord(word) {
  return Boolean(word.isPhrase) || /\s/.test(String(word.headword ?? ''))
}

/** 词条组：单词自成一组；短语归到它里面出现的、本单元也有的第一个单词（focus on → focus）。 */
function wordGroups(words) {
  const single = new Map()
  for (const word of words) if (!isPhraseWord(word)) single.set(String(word.headword ?? '').toLowerCase(), word.key)
  const groups = new Map()
  for (const word of words) {
    if (!isPhraseWord(word)) { groups.set(word.key, word.key); continue }
    const head = String(word.headword ?? '').toLowerCase().split(/\s+/).find(token => single.has(token))
    groups.set(word.key, head ? single.get(head) : word.key)
  }
  return groups
}

/** 选题时一种练法的候选：挖空只要常规变形的；变形 = 包里的变形题 + 挖空里词性变了的（括号给词头）。 */
function candidatesOf(word, type) {
  if (type === 'blank') return exercisesOf(word, 'blank').filter(item => isRegularForm(item?.answer, word))
  if (type === 'form') {
    const own = exercisesOf(word, 'form')
    const shifted = isPhraseWord(word) ? [] : exercisesOf(word, 'blank').filter(item => !isRegularForm(item?.answer, word))
    return [...own, ...shifted.filter(item => !own.some(other => other?.sid === item.sid))]
  }
  return exercisesOf(word, type)
}

const POS_PATTERN = /\b(n|v|vt|vi|adj|adv|prep|conj|pron|num|art|interj)\./g

/** 教材词表给的词性（textbookItems[].glossZh / textbookGloss 里的 n. v. adj. ……）。没写就是空集。 */
export function textbookPos(word) {
  const glosses = [word.textbookGloss, ...(Array.isArray(word.textbookItems) ? word.textbookItems.map(item => item?.glossZh) : [])]
  const pos = new Set()
  for (const gloss of glosses) {
    for (const match of String(gloss ?? '').matchAll(POS_PATTERN)) pos.add(['vt', 'vi'].includes(match[1]) ? 'v' : match[1])
  }
  return pos
}

function inflections(head, pos) {
  const forms = new Set([head])
  const y = head.endsWith('y') && !/[aeiou]y$/.test(head) ? head.slice(0, -1) : null
  const e = head.endsWith('e') ? head.slice(0, -1) : null
  const last = head.at(-1)
  const plural = () => { forms.add(`${head}s`); forms.add(`${head}es`); if (y) forms.add(`${y}ies`) }
  const verb = () => {
    plural()
    for (const suffix of ['d', 'ed', 'ing']) forms.add(`${head}${suffix}`)
    if (e) forms.add(`${e}ing`)
    if (y) forms.add(`${y}ied`)
    if (/[^aeiou][aeiou][bdgklmnprt]$/.test(head)) { forms.add(`${head}${last}ed`); forms.add(`${head}${last}ing`) }
  }
  const adjective = () => {
    for (const suffix of ['er', 'est', 'r', 'st']) forms.add(`${head}${suffix}`)
    if (y) { forms.add(`${y}ier`); forms.add(`${y}iest`) }
  }
  if (!pos.size) { verb(); adjective(); return forms }
  if (pos.has('n')) plural()
  if (pos.has('v')) verb()
  if (pos.has('adj')) adjective()
  return forms
}

// 英美拼写不算变形（教材 behaviour，真题 behavior）：比较前两边都折成美式。
function americanSpelling(token) {
  return token.replace(/our/g, 'or').replace(/is(e|es|ed|ing|ation)$/, 'iz$1').replace(/ys(e|es|ed|ing)$/, 'yz$1')
    .replace(/([^aeiou])tre(s)?$/, '$1ter$2')
}

/** 答案是不是词头本身或按教材词性的常规屈折（短语只看第一个词，后面的词要原样）。 */
export function isRegularForm(answer, word) {
  const a = String(answer ?? '').trim().toLowerCase().split(/\s+/).map(americanSpelling)
  const h = String(word?.headword ?? '').trim().toLowerCase().split(/\s+/).map(americanSpelling)
  if (!a[0] || !h[0]) return false
  if (isPhraseWord(word)) {
    if (a.length !== h.length || a.slice(1).join(' ') !== h.slice(1).join(' ')) return false
    return inflections(h[0], new Set(['v'])).has(a[0])
  }
  return a.length === 1 && inflections(h[0], textbookPos(word)).has(a[0])
}

// 一页 A4 能放的行数（卷名之外）和每行大约的字数：2026-12-11 用 36 份生产包按真精排校准（每行字数按 1,107 道题实测行数拟合；
// 29 行时 8/4/4、20/10/10、只出一种练法都排在一页内）。
export const UNIT_PRACTICE_PAGE_LINES = 29
const EN_CHARS_PER_LINE = 95
const ZH_CHARS_PER_LINE = 42

/** 一道题印出来大约几行：英文句（加注、空、提示词算进去）+ 中译题多一行中文。 */
export function estimatePrintLines(item) {
  const extra = item.notes.reduce((sum, note) => sum + note.glossZh.length * 2 + 3, 0)
    + (item.type === 'form' ? String(item.base ?? '').length + 3 : 0) + 6 + (item.adapted ? 6 : 0)
  const enLines = Math.ceil((Array.from(item.text).length + extra + (item.type === 'zh' ? 4 : 3)) / EN_CHARS_PER_LINE)
  return enLines + (item.type === 'zh' ? Math.ceil((Array.from(item.zh ?? '').length + 3) / ZH_CHARS_PER_LINE) : 0)
}

function codePoints(text) {
  return Array.from(String(text ?? ''))
}

function validSpan(chars, span) {
  const start = Number(span?.start)
  const end = Number(span?.end)
  return Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end > start && end <= chars.length
}

/**
 * 打印用：一条引用 → 一道题（现取），取不到（词、题、句子没了，或句子对不上答案）给 null。
 * 句子优先用题里自带的 text / target / notes / source（pack-v1 补的字段），没有再到本词 contexts 里按 sid 找。
 */
export function resolvePracticeEntry(pack, entry) {
  if (!pack || !entry || !UNIT_PRACTICE_TYPES.includes(entry.type)) return null
  const word = (Array.isArray(pack.words) ? pack.words : []).find(item => item?.key === entry.wordKey)
  if (!word || word.untested) return null
  let exercise = exercisesOf(word, entry.type).find(item => item?.sid === entry.sid)
  // 词性变了的挖空句归到变形题：括号里给词头（title → titled）。
  if (!exercise && entry.type === 'form' && !isPhraseWord(word)) {
    const shifted = exercisesOf(word, 'blank').find(item => item?.sid === entry.sid)
    if (shifted && !isRegularForm(shifted.answer, word)) exercise = { ...shifted, base: word.headword }
  }
  if (!exercise) return null
  const context = (Array.isArray(word.contexts) ? word.contexts : []).find(item => item?.sid === entry.sid) ?? null
  const text = typeof exercise.text === 'string' && exercise.text ? exercise.text : context?.text
  if (typeof text !== 'string' || !text) return null
  const chars = codePoints(text)
  const answer = String(exercise.answer ?? '').trim()
  if (!answer) return null
  // 目标词位置：题里自带的、句子是同一句时用 context 的；都没有就按答案在句中找（只认唯一一处整词）。
  let target = exercise.target ?? (context && context.text === text ? context.target : null)
  if (!validSpan(chars, target)) target = locateAnswer(chars, answer)
  if (!target) return null
  const surface = chars.slice(target.start, target.end).join('')
  if (surface.toLowerCase() !== answer.toLowerCase()) return null
  const notesSource = Array.isArray(exercise.notes) ? exercise.notes : (context && context.text === text ? context.notes : [])
  // 中译题上一行已有整句中文：不再加我们的注，只留原卷自带的括号注（在句子原文里）。
  const notes = entry.type === 'zh' ? [] : (Array.isArray(notesSource) ? notesSource : [])
    .filter(note => validSpan(chars, note) && note.glossZh && (note.end <= target.start || note.start >= target.end))
    .map(note => ({ start: note.start, end: note.end, glossZh: String(note.glossZh) }))
  const label = exercise.label ?? (context && context.text === text ? context.label : undefined)
  const source = exercise.source ?? context?.source ?? null
  const original = exercise.original ?? (context && context.text === text ? context.original : null)
  const resolved = {
    type: entry.type,
    wordKey: word.key,
    headword: word.headword,
    sid: entry.sid,
    text,
    target: { start: target.start, end: target.end },
    answer,
    firstLetter: String(exercise.firstLetter ?? answer[0] ?? ''),
    // 短语每个词给一个首字母和一个空（focused on → f___ o___）。
    firstLetters: Array.isArray(exercise.firstLetters) && exercise.firstLetters.length === answer.split(/\s+/).length
      ? exercise.firstLetters.map(String) : answer.split(/\s+/).map(part => part[0] ?? ''),
    notes,
    adapted: label === '改编',
    sourceTitle: sourceTitle(source),
    sourceTier: source?.tier ?? null,
    originalText: original?.text ?? null,
  }
  if (entry.type === 'form') {
    if (!exercise.base) return null
    resolved.base = String(exercise.base)
  }
  if (entry.type === 'zh') {
    if (!exercise.zh) return null
    resolved.zh = String(exercise.zh)
  }
  return resolved
}

// 兜底：包里还没有「完整句」筛选时，不选小标题、奖项清单这类不成句的片段（Fable 12-10 第三轮）。包更新后以包为准。
const FINITE_HINTS = new Set(('am is are was were be been being has have had do does did can could will would shall should may might must '
  + 'went came made took got gave said saw felt thought found told became left kept began knew brought put let set ran sat stood '
  + 'grew wrote spoke heard held met paid sent spent built bought taught caught chose fell flew forgot hid led lost meant read rode '
  + 'rose sang slept sold won wore understood ate drew drove broke').split(' '))
const SUBJECT_PRONOUNS = new Set('i he she we they you it there who'.split(' '))

/**
 * 一页放不下就从题最多的那种练法末尾去掉（每次一道），直到 Σcost(题) + Σ每节 sectionCost(练法) ≤ budget。
 * 至少留一道。返回 { entries（按原先后）, trimmedForPage: {练法: 去掉几道} }。
 */
export function trimPracticeToPage(input, { cost, sectionCost, budget }) {
  const entries = [...input]
  const trimmedForPage = {}
  const total = () => entries.reduce((sum, entry) => sum + cost(entry), 0)
    + [...new Set(entries.map(entry => entry.type))].reduce((sum, type) => sum + sectionCost(type), 0)
  while (entries.length > 1 && total() > budget) {
    const byType = UNIT_PRACTICE_TYPES.map(type => [type, entries.filter(entry => entry.type === type).length])
      .sort((a, b) => b[1] - a[1])
    const type = byType[0][0]
    const index = entries.map(entry => entry.type).lastIndexOf(type)
    entries.splice(index, 1)
    trimmedForPage[type] = (trimmedForPage[type] ?? 0) + 1
  }
  return { entries, trimmedForPage }
}

/**
 * 像不像一个完整句（只拦有把握的三种，宁漏勿错）：
 * - 冒号前只有 ≤ 4 个词且没有谓语迹象：「First Prize: …」「Paragraph 2: …」这类标签、清单；
 * - 大写词占六成以上且没有谓语迹象：标题；
 * - 句首就是挖空、答案是 -ed/-ing、其余部分没有谓语迹象：「Suggested bus routes between …」这类小标题。
 */
export function looksLikeSentence(item) {
  const chars = Array.from(String(item?.text ?? ''))
  const text = chars.join('')
  const start = item?.target?.start ?? 0
  const end = item?.target?.end ?? 0
  const lower = value => (value.match(/[A-Za-z][A-Za-z'’]*/g) ?? []).map(word => word.toLowerCase().replace(/[’']s$/, ''))
  const finite = value => lower(value).some(word => FINITE_HINTS.has(word) || SUBJECT_PRONOUNS.has(word)
    || (word.length > 3 && /ed$/.test(word)) || /n[’']t$/.test(word))
  const rest = chars.slice(0, start).join('') + ' ' + chars.slice(end).join('')
  const colon = text.indexOf(':')
  if (colon >= 0) {
    const head = text.slice(0, colon)
    if (head.trim().split(/\s+/).length <= 4 && !finite(head)) return false
  }
  const words = text.match(/[A-Za-z\u00c0-\u024f][A-Za-z\u00c0-\u024f'’-]*/g) ?? []
  const capitalized = words.slice(1).filter(word => /^[A-Z\u00c0-\u00de]/.test(word) && word !== 'I').length
  if (words.length > 2 && capitalized > (words.length - 1) * 0.6 && !finite(rest)) return false
  const answer = String(item?.answer ?? '')
  if (start === 0 && /(?:ed|ing)$/i.test(answer) && !finite(rest)) return false
  return true
}

/** 弯双引号成对：开引号和关引号一样多，且任何前缀里关的不多于开的。 */
export function quotesBalanced(text) {
  let depth = 0
  for (const ch of String(text ?? '')) {
    if (ch === '\u201c') depth += 1
    else if (ch === '\u201d') { depth -= 1; if (depth < 0) return false }
  }
  return depth === 0
}

function locateAnswer(chars, answer) {
  const text = chars.join('')
  const escaped = answer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const matches = [...text.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu'))]
  if (matches.length !== 1) return null
  const start = codePoints(text.slice(0, matches[0].index)).length
  return { start, end: start + codePoints(answer).length }
}

/** 出处名：卷的短名（全站 shortPaperTitle 的结果，包里已经存好），没有就「年份 高考真题 / 模拟卷」。不露 paperId。 */
export function sourceTitle(source) {
  if (!source) return ''
  const title = String(source.shortTitle || source.title || '').trim()
  if (title && !/^paper-/.test(title)) return title
  if (source.year) return `${source.year} ${source.tier === 'mock' ? '模拟卷' : '高考真题'}`
  return ''
}

/** 草稿卷 payload 校验：只留认得的字段。 */
export function normalizePracticePayload(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw invalid('payload 无效')
  const unitKey = String(payload.unitKey ?? '')
  if (!UNIT_KEY_PATTERN.test(unitKey)) throw invalid('单元无效')
  if (!Array.isArray(payload.entries) || payload.entries.length === 0) throw invalid('至少要一道题')
  if (payload.entries.length > UNIT_PRACTICE_MAX_ITEMS) throw invalid(`一张最多 ${UNIT_PRACTICE_MAX_ITEMS} 道`)
  const seen = new Set()
  const entries = []
  for (const raw of payload.entries) {
    const type = raw?.type
    const wordKey = String(raw?.wordKey ?? '')
    const sid = String(raw?.sid ?? '')
    if (!UNIT_PRACTICE_TYPES.includes(type)) throw invalid('练法无效')
    if (!UNIT_PRACTICE_WORD_KEY_PATTERN.test(wordKey)) throw invalid('词无效')
    if (!UNIT_PRACTICE_SID_PATTERN.test(sid)) throw invalid('句子 id 无效')
    const key = `${type}|${sid}`
    if (seen.has(key)) continue
    seen.add(key)
    entries.push({ type, wordKey, sid })
  }
  const edition = String(payload.edition ?? UNIT_PRACTICE_DEFAULT_EDITION)
  if (!/^[a-z0-9-]{1,32}$/.test(edition)) throw invalid('教材版本无效')
  // 答案默认不印在学生卷后面（答案是单独的 PDF；发给学生不露答案）；老师勾「答案印在背面」才印。
  // 卷名下的「班级 ____ 姓名 ____」默认印（Owner 2026-12-11）；老师在面板里关掉才不印。
  return { unitKey, edition, entries, answersAtEnd: payload.answersAtEnd === true, nameLine: payload.nameLine !== false }
}
