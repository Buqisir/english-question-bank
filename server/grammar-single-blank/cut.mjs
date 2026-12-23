// 语法填空切单空题（规格「语法单空题库与两个入口」切题规则 cut-1，2026-12-10）。
// 一道单空题 = 原卷里的一个空 + 刚好够用的一段原文：空所在的句子 ∪ 各依据词所在的句子，取连续的一段；
// 靠前文的判断路线（特指 the、指代 it、过去时语境…）定位不到先行依据时带上前一句；片段里别的空填上答案。
// 纯程序、确定性：同样的卷子和讲评切出同样的片段。运行时不调模型；质检（盲做、扩句）在预制环节，结果按指纹另存。
import { analysisSentences } from '../../shared/sentence-analysis/resolveTarget.mjs'
import { normalizeContentText } from '../../shared/content-fingerprint/fingerprint.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { grammarFillAnswerAlternatives } from '../paper-import-ai/analyzeGrammarFill.mjs'
import { americanSpelling } from './spelling.mjs'

export const CUT_RULE_VERSION = 'cut-1'
export const MAX_FRAGMENT_SENTENCES = 3
export const MAX_FRAGMENT_WORDS = 80

// 「靠前文」的判断路线：依据里的先行词 / 时间标志定位不到时带上前一句（规格第 2 条）。只按 route 触发；
// 给了提示词的代词题人称已由提示词给出，不按考点强制（Fable 2026-12-10 12:33 PT 定）。
export const FORCE_CONTEXT_ROUTES = Object.freeze(new Set([
  'the-anaphoric', 'the-shared-context',
  'referential-it', 'substitution-that-those',
  'past-context-cue', 'past-narrative-chain', 'past-perfect-prior-past',
]))
const ANTECEDENT_TYPES = new Set(['antecedent', 'time-marker'])

// 空位标记的写法：__56__、_____56_____、56._____、两侧双空格的 56（旧卷）。题号后的句点属于标记，不算句末。
const MARKER = /_{2,}[  ]*(\d{1,3})[  ]*_{2,}|(?<![\p{L}\p{N}])(\d{1,3})[  ]*[.．][  ]*_{2,}|(?<=[  ]{2})(\d{1,3})(?=[  ]{2})/gu
// 紧跟在空后的括号提示词（半角或全角括号），只认英文词；括号里的中文注释是原文，保留。
const HINT_AFTER = /^[  ]*[(（][  ]*([A-Za-z][A-Za-z' -]{0,40}?)[  ]*[)）]/u

// 弯直撇号算同一个字（people’s = people's）：只统一写法，不删标点，不做词形还原。
const ANSWER_FORM = text => String(text ?? '').trim().replace(/\s+/g, ' ').replace(/[‘’ʼ′`´]/g, "'").toLowerCase()

/** 冻结的四步归一化（trim → 合并空白 → 小写 → 按 / 拆），外加撇号统一、英美拼写当同一答案：作答是否命中参考答案。不做词形还原。 */
export function matchesGrammarFillAnswer(response, answers) {
  return answerMatchKind(response, answers) !== null
}

/** 作答怎样命中：'exact' 原样命中；'spelling' 只差英美拼写（判对）；null 没命中。 */
export function answerMatchKind(response, answers) {
  const given = ANSWER_FORM(response)
  if (!given) return null
  if (answers.some(answer => ANSWER_FORM(answer) === given)) return 'exact'
  const american = americanSpelling(given)
  return answers.some(answer => americanSpelling(ANSWER_FORM(answer)) === american) ? 'spelling' : null
}

/** 答案表的一格 → 可接受答案列表（按现有规则用斜杠拆分，括号里的另一种写法也算）。 */
export function answerAlternatives(answerKey) {
  // 答案表里偶有用逗号、分号分隔的并列答案（「When, As」）；语法填空的答案本身不含逗号。
  const branches = String(answerKey ?? '').split(/[,，;；]/).flatMap(part => grammarFillAnswerAlternatives(part))
  return [...new Set(branches.map(value => value.trim()).filter(Boolean))]
}

// 词里括号标出的可省字母（fuel(l)ed、description(s)，也有印成 fuel(l) ed 的），以及词间可省的词（are (being) told）：两种写法都算对。
// 只认下面这几个；were(are)、is (are) made 是另一种答案，仍按 answerAlternatives 拆。
const OPTIONAL_LETTERS = /(?<=\p{L})\((?:(s|es|d|ed)\)|([lptrmnue])\)(?:(?=\p{L})| (?=(?:ed|ing|er)\b)))/iu
const OPTIONAL_WORD = /(?<=\p{L} )\((being|been|to|that|should)\) (?=\p{L})/iu
const TRAILING_ANSWER = /^(.*\S)\s+\(([^()]+)\)\s*$/u

function optionalForms(text) {
  for (const [pattern, kept] of [[OPTIONAL_LETTERS, '$1$2'], [OPTIONAL_WORD, '$1 ']]) {
    if (pattern.test(text)) return [text.replace(pattern, ''), text.replace(pattern, kept)].flatMap(form => optionalForms(form) ?? [form])
  }
  return null
}

/** 判对用的可接受写法。题目指纹仍用 answerAlternatives 的原值，补写法不换题目 id。 */
export function acceptedAnswerForms(answerKey) {
  const forms = String(answerKey ?? '').split(/[,，;；/]/).flatMap(part => {
    // 「fuel(l)ed (has fueled)」：末尾那个括号是另一种答案，先拆下来再展开前面的。
    const [, head, other] = TRAILING_ANSWER.exec(part) ?? []
    const headForms = head && optionalForms(head)
    return headForms ? [...headForms, other] : optionalForms(part) ?? answerAlternatives(part)
  })
  return [...new Set(forms.map(form => form.trim()).filter(Boolean))]
}

function codePointToUnit(text, codePoint) {
  let units = 0
  let points = 0
  for (const char of text) {
    if (points === codePoint) return units
    units += char.length
    points += 1
  }
  return points === codePoint ? units : -1
}

/**
 * 一段原文 → 补全文（别的空填答案）+ 每个空在补全文里的位置 + 原文到补全文的位置换算。
 * answerOf(blankNo) 返回填进去的答案（首选写法），没有就返回 ''。
 */
export function completeParagraph(text, answerOf) {
  const blanks = []
  const pieces = []
  let cursor = 0
  let out = ''
  const shifts = [] // [原文位置, 补全文位置]：原文 cursor 之后到下一个标记之前，两者一一对应
  MARKER.lastIndex = 0
  for (let match; (match = MARKER.exec(text));) {
    const blankNo = Number(match[1] ?? match[2] ?? match[3])
    const markerStart = match.index
    let markerEnd = match.index + match[0].length
    // 双空格写法的标记两侧空格留在原文里；这里只吃掉数字本身。
    const hint = HINT_AFTER.exec(text.slice(markerEnd))
    const hintText = hint ? hint[1].trim() : null
    if (hint) markerEnd += hint[0].length
    shifts.push([cursor, out.length])
    out += text.slice(cursor, markerStart)
    const answer = answerOf(blankNo) || ''
    const previous = out.at(-1) ?? ''
    const next = text[markerEnd] ?? ''
    const prefix = /[\p{L}\p{N}]/u.test(previous) && /^[\p{L}\p{N}]/u.test(answer) ? ' ' : ''
    const postfix = /[\p{L}\p{N}]$/u.test(answer) && /[\p{L}\p{N}]/u.test(next) ? ' ' : ''
    out += prefix
    const start = out.length
    out += answer
    blanks.push({ blankNo, start, end: out.length, hintText, sourceStart: markerStart, sourceEnd: markerEnd })
    out += postfix
    pieces.push([markerStart, markerEnd])
    cursor = markerEnd
  }
  shifts.push([cursor, out.length])
  out += text.slice(cursor)
  /** 原文 UTF-16 位置 → 补全文位置；落在标记里的返回 -1。 */
  const toCompleted = position => {
    if (pieces.some(([from, to]) => position > from && position < to)) return -1
    let mapped = -1
    for (const [source, completed] of shifts) if (source <= position) mapped = completed + (position - source)
    return mapped
  }
  return { text: out, blanks, toCompleted }
}

function allOccurrences(haystack, needle) {
  const found = []
  if (!needle) return found
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + 1)) found.push(at)
  return found
}

const looseText = text => String(text ?? '').replace(/[   ]/g, ' ').replace(/[‘’]/g, "'").replace(/[“”]/g, '"')

/** 在补全文里找依据词，返回所有出现处（宽松：不同空白、弯直引号算一样，位置仍是原位置）。 */
function locateSignal(paragraphText, signal) {
  const exact = allOccurrences(paragraphText, signal)
  if (exact.length) return exact.map(start => ({ start, end: start + signal.length }))
  const loose = looseText(paragraphText)
  const needle = looseText(signal).replace(/\s+/g, ' ').trim()
  if (!needle) return []
  // 把连续空白折成一个，同时记下折后位置 → 原位置。
  let folded = ''
  const origin = []
  for (let index = 0; index < loose.length; index += 1) {
    if (/\s/.test(loose[index]) && /\s/.test(loose[index - 1] ?? '')) continue
    origin.push(index)
    folded += /\s/.test(loose[index]) ? ' ' : loose[index]
  }
  return allOccurrences(folded, needle).map(at => ({ start: origin[at], end: origin[at + needle.length - 1] + 1 }))
}

// 共享断句器会在「B. C., people」这类缩写里断开；英语句子不会以小写字母或逗号分号开头，
// 也不会在两个单字母缩写（B. C. / A. D. / U. S.）之间断，这两种情况接回去。
const CONTINUES = /^\s*(?:[\p{Ll},;:)\]}]|\p{L}\.(?=[\s,;:]|$))/u
const ENDS_WITH_INITIAL = /(?:^|[^\p{L}])\p{L}\.\s*$/u
export function blankSentences(text) {
  const out = []
  // 引号里的几句按句断开（Fable 12:52 PT）：共享断句会把引号里连着的几句并成一句，题面偏长；
  // 双引号换成等长空格再断句，位置不变。依据在引号里别的句子时，并集规则照样把那句带上。
  for (const sentence of analysisSentences(text.replace(/[“”"]/g, ' '))) {
    if (!sentence.text.trim()) continue
    const previous = out.at(-1)
    const next = text.slice(sentence.start, sentence.end)
    if (previous && (CONTINUES.test(next) && (/^\s*[\p{Ll},;:)\]}]/u.test(next) || ENDS_WITH_INITIAL.test(text.slice(previous.start, previous.end))))) {
      previous.end = sentence.end
      continue
    }
    out.push({ start: sentence.start, end: sentence.end })
  }
  // 下一句的开引号断句时会留在上一句末尾（「said Mrs. Brown. “」）：挪回下一句开头。
  for (let index = 0; index + 1 < out.length; index += 1) {
    const opener = /(^|\s)[“"]\s*$/.exec(text.slice(out[index].start, out[index].end))
    if (!opener) continue
    const at = out[index].start + opener.index + opener[1].length
    if (at <= out[index].start) continue
    out[index].end = at
    out[index + 1].start = at
  }
  return out
}

const PAST_PREDICATE = /\b(?:was|were|had|did|went|came|saw|took|made|said|told|got|gave|found|thought|began|became|left|felt|knew|brought|bought|ran|wrote|sat|stood|kept|held|met|paid|grew|won|lost|spent|built|taught|caught|fell|chose|spoke|broke|drove|ate|drank|flew|forgot|heard|meant|sent|sold|led|lay|rose|threw|wore|understood|[a-z]{2,}ed)\b/i
const OPENERS = /[\s(\[{“‘"'—–-]$/u
const CLOSERS = /^[.,;:!?)\]}”’"'…—–]/u

/** 题面三段：前文末尾和后文开头的空白规整成「最多一个空格」，后文以标点开头时不留空格（Fable 12:33 PT）。 */
function shapeStem(before, hint, after) {
  let head = tidy(before).replace(/^\s+/, '')
  let tail = tidy(after).replace(/\s+$/, '')
  const headSpace = /\s$/.test(head) || (head && !OPENERS.test(head))
  head = head.replace(/\s+$/, '')
  if (head && headSpace && !/[(\[{“‘]$/u.test(head)) head += ' '
  tail = tail.replace(/^[ \t]+/, '')
  if (tail && !CLOSERS.test(tail) && !tail.startsWith('\n')) tail = ` ${tail}`
  ;[head, tail] = dropStrayQuotes(head, tail)
  return { before: head, hint: hint ?? null, after: tail }
}

/** 片段首尾没配对的引号删掉（引号里的句子按句断开后会落单），中间的不动（Fable 12:56 PT）。 */
function dropStrayQuotes(head, tail) {
  const count = (text, mark) => text.split(mark).length - 1
  const whole = () => `${head}${tail}`
  // 开头的开引号：后面先碰到下一个开引号、或根本没有闭引号，才算落单。
  if (/^“/.test(head)) {
    const rest = whole().slice(1)
    const close = rest.indexOf('”')
    const open = rest.indexOf('“')
    if (close < 0 || (open >= 0 && open < close)) head = head.slice(1).replace(/^\s+/, '')
  }
  // 末尾的闭引号：前面先碰到上一个闭引号、或根本没有开引号，才算落单。
  if (/”\s*$/.test(tail)) {
    const text = whole().replace(/\s*”\s*$/, '')
    const open = text.lastIndexOf('“')
    const close = text.lastIndexOf('”')
    if (open < 0 || close > open) tail = tail.replace(/\s*”\s*$/, '')
  }
  if (count(whole(), '"') % 2 === 1) {
    if (/^"/.test(head)) head = head.slice(1).replace(/^\s+/, '')
    else if (/"\s*$/.test(tail)) tail = tail.replace(/\s*"\s*$/, '')
  }
  return [head, tail]
}

const wordCount = text => (String(text).match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) ?? []).length
const tidy = text => String(text).replace(/[ \t]/g, ' ').replace(/ {2,}/g, ' ').replace(/ *\n */g, '\n')

/** 片段的内容指纹（16 位十六进制）：规范化后的「前文 ␟ 提示词 ␟ 后文 ␟ 答案」。规则版本不进指纹，改规则靠重切。 */
export function singleBlankFingerprint({ before, after, hint, answers }) {
  const body = [normalizeContentText(before), normalizeContentText(hint ?? ''), normalizeContentText(after),
    ...[...answers].map(ANSWER_FORM).sort()].join('\u001f')
  return sha256(`grammar-single-blank-v1\n${body}`).slice('sha256:'.length, 'sha256:'.length + 16)
}

/**
 * 切一组语法填空。
 * @param {object} input
 * @param {string} input.paperId
 * @param {string} input.groupId
 * @param {Array<{paragraphId: string, text: string}>} input.paragraphs  原卷段落（带空位标记）
 * @param {Array<{questionId: string, blankNo: number, answerKey: string|null, analysis: object|null,
 *   evidenceRanges?: Array<{paragraphId: string, start: number, end: number, quote?: string}>}>} input.blanks
 *   answerKey = 答案表原文；analysis = 讲评里这个空的条目；evidenceRanges = 新版讲评 answer-evidence 的原文精确位置（码点）。
 * @param {Map<string, number|'passage'|'blank-sentence'|'nearest-evidence'>} [input.expand]
 *   质检定的宽度：按 questionId 向前多带几句、只要本句、本句加最近一句依据，或直接标需整篇。
 * @returns {{items: object[], excluded: Array<{questionId: string, blankNo: number, reason: string}>}}
 */
export function cutGrammarFillGroup({ paperId, groupId, paragraphs, blanks, expand = new Map() }) {
  const byNo = new Map(blanks.map(blank => [blank.blankNo, blank]))
  const fillOf = blankNo => answerAlternatives(byNo.get(blankNo)?.answerKey ?? '')[0] ?? ''
  const completed = paragraphs.map(paragraph => ({ ...paragraph, ...completeParagraph(paragraph.text, fillOf) }))
  // 全篇句子表（跨段连续编号）。
  const sentences = []
  completed.forEach((paragraph, paragraphIndex) => {
    for (const sentence of blankSentences(paragraph.text)) sentences.push({ paragraphIndex, ...sentence })
  })
  const sentenceAt = (paragraphIndex, position) => sentences.findIndex(sentence => sentence.paragraphIndex === paragraphIndex
    && position >= sentence.start && position < sentence.end)
  const blankPlace = new Map()
  completed.forEach((paragraph, paragraphIndex) => {
    for (const blank of paragraph.blanks) {
      if (!blankPlace.has(blank.blankNo)) blankPlace.set(blank.blankNo, { paragraphIndex, ...blank, duplicate: false })
      else blankPlace.get(blank.blankNo).duplicate = true
    }
  })

  const items = []
  const excluded = []
  const exclude = (blank, reason) => excluded.push({ questionId: blank.questionId, blankNo: blank.blankNo, reason })
  for (const blank of blanks) {
    const answers = answerAlternatives(blank.answerKey ?? '')
    const analysis = blank.analysis
    if (!answers.length) { exclude(blank, 'answer-missing'); continue }
    if (!analysis) { exclude(blank, 'analysis-missing'); continue }
    if (!answerAlternatives(analysis.answer).some(answer => matchesGrammarFillAnswer(answer, answers))
      && ANSWER_FORM(analysis.answer) !== ANSWER_FORM(blank.answerKey)) {
      exclude(blank, 'answer-mismatch')
      continue
    }
    const place = blankPlace.get(blank.blankNo)
    if (!place || place.duplicate) { exclude(blank, place ? 'marker-duplicate' : 'marker-missing'); continue }
    const target = sentenceAt(place.paragraphIndex, place.start)
    if (target < 0) { exclude(blank, 'sentence-missing'); continue }

    // 依据所在句：优先用精确位置，没有就在补全文里找依据词，取离空最近的一处。
    const evidence = []
    let unlocated = false
    const ranges = Array.isArray(blank.evidenceRanges) ? blank.evidenceRanges : []
    const rangeEvidence = ranges.map(range => {
      const paragraphIndex = completed.findIndex(paragraph => paragraph.paragraphId === range.paragraphId)
      if (paragraphIndex < 0) return null
      const source = paragraphs[paragraphIndex].text
      const startUnit = codePointToUnit(source, range.start)
      const endUnit = codePointToUnit(source, range.end)
      const start = completed[paragraphIndex].toCompleted(startUnit)
      const end = completed[paragraphIndex].toCompleted(endUnit)
      if (startUnit < 0 || endUnit < 0 || start < 0 || end < 0) return null
      return { paragraphIndex, start, end }
    })
    for (const item of analysis.evidence ?? []) {
      const signal = String(item?.signalText ?? '').trim()
      if (item?.signalSide && item.signalSide !== 'passage') {
        evidence.push({ type: item.type, text: signal, relation: item.relation ?? null, sentence: null, place: null })
        continue
      }
      let best = null
      // 新版讲评：精确位置的引文与依据词一致时直接用。
      for (const [index, range] of ranges.entries()) {
        const located = rangeEvidence[index]
        if (!located || !range.quote || looseText(range.quote).trim() !== looseText(signal)) continue
        best = located
      }
      if (!best) {
        for (const [paragraphIndex, paragraph] of completed.entries()) {
          for (const hit of locateSignal(paragraph.text, signal)) {
            // 依据词不能是这个空自己填进去的答案。
            if (paragraphIndex === place.paragraphIndex && hit.start < place.end && hit.end > place.start) continue
            const distance = Math.abs(sentenceAt(paragraphIndex, hit.start) - target) * 100000
              + (paragraphIndex === place.paragraphIndex ? Math.abs(hit.start - place.start) : 50000)
            if (!best || distance < best.distance) best = { paragraphIndex, ...hit, distance }
          }
        }
      }
      if (!best) { unlocated = true; break }
      evidence.push({ type: item.type, text: signal, relation: item.relation ?? null,
        sentence: sentenceAt(best.paragraphIndex, best.start), place: best })
    }
    if (unlocated) { exclude(blank, 'evidence-unlocated'); continue }

    let first = target
    let last = target
    for (const item of evidence) {
      if (item.sentence === null || item.sentence < 0) continue
      first = Math.min(first, item.sentence)
      last = Math.max(last, item.sentence)
    }
    const route = analysis.similarityProfile?.route ?? null
    const forced = FORCE_CONTEXT_ROUTES.has(route)
    const anchored = evidence.some(item => ANTECEDENT_TYPES.has(item.type) && item.sentence !== null && item.sentence >= 0)
    let forcedContext = false
    if (forced && !anchored && first === target && target > 0) { first = target - 1; forcedContext = true }

    const pick = (from, to) => {
      const parts = []
      for (let index = from; index <= to; index += 1) {
        const sentence = sentences[index]
        const text = completed[sentence.paragraphIndex].text
        const previous = sentences[index - 1]
        if (index > from) parts.push(previous.paragraphIndex === sentence.paragraphIndex ? text.slice(previous.end, sentence.start) : '\n')
        parts.push({ sentence, text: text.slice(sentence.start, sentence.end) })
      }
      return parts
    }
    const hint = analysis.hint ?? place.hintText ?? null
    const stemOf = (from, to) => {
      let before = ''
      let after = ''
      let seen = false
      for (const part of pick(from, to)) {
        if (typeof part === 'string') { if (seen) after += part; else before += part; continue }
        const { sentence, text } = part
        if (sentence.paragraphIndex === place.paragraphIndex && place.start >= sentence.start && place.start < sentence.end) {
          before += text.slice(0, place.start - sentence.start)
          after += text.slice(place.end - sentence.start)
          seen = true
        } else if (seen) after += text
        else before += text
      }
      return shapeStem(before, hint, after)
    }
    // past-narrative-chain：片段里除了空以外至少要有一个过去时谓语，没有就带前一句（Fable 12:33 PT）。
    if (route === 'past-narrative-chain' && first > 0) {
      const probe = stemOf(first, last)
      if (!PAST_PREDICATE.test(`${probe.before} ${probe.after}`)) { first -= 1; forcedContext = true }
    }
    const base = { first, last }
    const expansion = expand.get(blank.questionId) ?? 0
    // 质检定的宽度：向前多带几句（数字）、只要本句（blank-sentence）、本句加最近一句依据（nearest-evidence）。
    const nearest = () => {
      let best = null
      for (const item of evidence) {
        if (item.sentence === null || item.sentence < 0 || item.sentence === target) continue
        if (best === null || Math.abs(item.sentence - target) < Math.abs(best - target)) best = item.sentence
      }
      return best === null ? { first: target, last: target } : { first: Math.min(best, target), last: Math.max(best, target) }
    }
    if (expansion === 'blank-sentence') { first = target; last = target }
    else if (expansion === 'nearest-evidence') ({ first, last } = nearest())
    else if (Number.isSafeInteger(expansion) && expansion > 0) first = Math.max(0, first - expansion)

    const baseStem = stemOf(base.first, base.last)
    const stem = stemOf(first, last)
    const sentenceCount = last - first + 1
    const measure = range => {
      const shaped = stemOf(range.first, range.last)
      return { sentences: range.last - range.first + 1, words: wordCount(`${shaped.before} ${shaped.after}`) + 1 }
    }
    const tooWide = range => { const size = measure(range); return size.sentences > MAX_FRAGMENT_SENTENCES || size.words > MAX_FRAGMENT_WORDS }
    const words = measure({ first, last }).words
    let contextKind = sentenceCount === 1 ? 'single' : 'context'
    if (expansion === 'passage' || tooWide({ first, last })) contextKind = 'passage'
    // 先窄后宽：基础片段超长时，把「只要本句」「本句加最近一句依据」两种窄宽度也算出来，交给盲做挑（Fable 12:33 PT）。
    const narrow = []
    if (tooWide(base)) {
      for (const [scope, range] of [['blank-sentence', { first: target, last: target }], ['nearest-evidence', nearest()]]) {
        if (tooWide(range) || narrow.some(entry => entry.first === range.first && entry.last === range.last)) continue
        narrow.push({ scope, ...range })
      }
    }
    // 依据词在片段里的位置（前文 / 后文里的 UTF-16 区间），给讲评高亮用。
    const fragmentStart = sentences[first]
    const locate = item => {
      if (!item.place || item.sentence < first || item.sentence > last) return null
      const inBefore = item.place.paragraphIndex < place.paragraphIndex
        || (item.place.paragraphIndex === place.paragraphIndex && item.place.end <= place.start)
      const hits = locateSignal(inBefore ? stem.before : stem.after, item.text)
      if (!hits.length) return null
      // 同一片段里出现多次时取离空最近的。
      const hit = inBefore ? hits.at(-1) : hits[0]
      return { part: inBefore ? 'before' : 'after', start: hit.start, end: hit.end }
    }
    items.push({
      itemId: `${paperId}:${groupId}:${blank.blankNo}`,
      paperId,
      groupId,
      questionId: blank.questionId,
      blankNo: blank.blankNo,
      fingerprint: singleBlankFingerprint({ ...baseStem, hint, answers }),
      cutRule: CUT_RULE_VERSION,
      stem,
      answers: acceptedAnswerForms(blank.answerKey),
      facetKey: analysis.facetKey ?? null,
      route,
      features: Array.isArray(analysis.similarityProfile?.features) ? analysis.similarityProfile.features : [],
      reason: analysis.reason ?? null,
      evidence: evidence.map(item => ({ type: item.type ?? null, text: item.text, relation: item.relation, at: locate(item) })),
      sentenceCount,
      wordCount: words,
      contextKind,
      forcedContext,
      expandedBy: expansion,
      narrow: narrow.map(entry => ({ scope: entry.scope, sentenceCount: entry.last - entry.first + 1, stem: stemOf(entry.first, entry.last) })),
      fragmentStartsParagraph: fragmentStart.start === 0,
    })
  }
  return { items, excluded }
}
