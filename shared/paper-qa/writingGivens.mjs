// Application-writing givens rule shared by the import data checks and the read-only replay over
// published papers (BUB-558, 2026-12-21). Pure functions over the group's source texts, no I/O.
//
// G1: the notice says part of the answer is printed for the student (「结束语已为你写好」「开头和结尾
// 已给出」「请按如下格式作答」), yet the writing box carries no given text. The BUB-555 answer-sheet
// check found 11 such papers live (5 gaokao, 6 mock): the import found no given block and asserted
// the box was empty without reading the notice. The rule only reads the notice; it never guesses
// what the givens are. They come from the original paper. v3 checks each promised part on its own
// (a box with only a title still misses its first sentence). v4 adds G2 (writingGivenRoles.mjs).

export const WRITING_GIVENS_RULES_VERSION = 'writing-givens-rules-v4'
export const G1_RULE_ID = 'G1.application-givens-promised-missing'

// 「（结束语|题目和首句|开头和结尾）已（经）（为你）写好 / 给出 / 给定」，「按（照）如下 / 以下 / 下面（的）格式」，
// and the English notes some mock papers print.
const PROMISES = [
  // Not 「参考词汇已给出」「图表已给出」: those are prompt aids, not answer-box text.
  /(?<!(?:词汇|单词|词语|提示词?|要点|信息|图表?|表格|材料)[^，。；;\n]{0,2})已(?:经)?(?:为你|为您|给你)?(?:写好|写出|给出|给定|列出|提供)/u,
  /按(?:照)?(?:如下|以下|下面的?|下列)格式|格式如下/u,
  /\b(?:has|have) been (?:written|given|provided|supplied)(?: for you)?\b|\bare given\b/iu,
  /\b(?:in|use) the (?:following|given) (?:format|form)\b/iu,
  /\bas follows\b/iu,
]
// Only the notice is read (指导验收 12-21): a prompt line such as 「已给出的要点」 is not a promise.
// The head starts a paragraph (「注意：」 alone or with its first item) or follows the prompt inside one.
// 「注意」 must end the paragraph or take a colon (not 「注意事项」); English heads are capitalized with a colon.
const NOTICE_HEAD = /(?:^|[\s。；;.])(?:注意\s*(?:[：:]|$)|(?:Notes?|Attention)\s*:)/u

// Sentence breaks: line ends, Chinese stops and semicolons, and an English full stop after a word
// (not 「2. 」 numbering).
const BREAK = /\n|[；。;]|(?<=[A-Za-z)])\.(?=\s)/gu
function sentenceAround(text, index) {
  let start = 0
  let end = text.length
  for (const match of text.matchAll(BREAK)) {
    if (match.index < index) start = match.index + 1
    else { end = match.index + 1; break }
  }
  const head = text.slice(0, index).search(/[：:][^：:]*$/u)
  if (head >= start) start = head + 1
  return text.slice(start, end).trim()
}

/**
 * The notice texts: from the first 注意 / Note(s) head to the end, the head and what precedes it
 * removed. Without a notice head there is nothing to read.
 * @param {string[]} texts
 */
export function noticeTexts(texts) {
  const all = (texts || []).map((raw) => String(raw ?? ''))
  const at = all.findIndex((text) => NOTICE_HEAD.test(text))
  if (at < 0) return []
  const head = NOTICE_HEAD.exec(all[at])
  return [all[at].slice(head.index + head[0].length), ...all.slice(at + 1)]
}

/**
 * The first notice sentence that promises printed givens, or null.
 * @param {string[]} texts the application group's source paragraphs (prompt and notice), in order
 * @returns {{ phrase: string, sentence: string } | null}
 */
export function promisedGivens(texts) {
  const [part] = promisedParts(texts)
  return part ? { phrase: part.phrase, sentence: part.sentence } : null
}

// What a promise names, and which given roles keep it: 开头 is kept by a salutation or a first
// sentence, 结尾 by a closing line or a signature. A promise that names nothing (「请按如下格式作答」)
// is kept by any given text.
const NAMED = [
  { roles: ['title'], label: '题目', pattern: /题目|标题|\btitle\b/iu },
  { roles: ['salutation'], label: '称呼', pattern: /称呼|\bsalutation\b/iu },
  { roles: ['opening', 'salutation'], label: '开头', pattern: /首句|开头|第一句|\b(?:beginning|opening|begins?|first sentence)\b/iu },
  { roles: ['closing', 'signature'], label: '结尾', pattern: /结束语|结尾|末句|最后一句|\b(?:ending|closing|ends?|last sentence)\b/iu },
  { roles: ['signature'], label: '落款', pattern: /落款|署名|\bsignature\b/iu },
]
const ANY_ROLE = ['title', 'salutation', 'opening', 'closing', 'signature']

/** Every promise of the notice, one entry per named part: { phrase, sentence, label, roles }. */
export function promisedParts(texts) {
  const parts = []
  for (const text of noticeTexts(texts)) {
    const sentences = new Set()
    for (const pattern of PROMISES) {
      for (const match of text.matchAll(new RegExp(pattern.source, `${pattern.flags}g`))) {
        const sentence = sentenceAround(text, match.index)
        if (sentences.has(sentence)) continue
        sentences.add(sentence)
        // 「题目自拟，开头已给出」 leaves the title to the student.
        const printed = sentence.split(/[，,]/u).filter((clause) => !/自拟/u.test(clause)).join('，')
        const named = NAMED.filter((entry) => entry.pattern.test(printed))
        for (const { label, roles } of named.length ? named : [{ label: '格式', roles: ANY_ROLE }]) {
          parts.push({ phrase: match[0], sentence, label, roles })
        }
      }
    }
  }
  return parts
}

/**
 * @param {{ texts: string[], givenRoles: string[] }} input
 *   texts: the application group's source paragraphs; givenRoles: roles of the given parts in the
 *   writing box, drawing-area labels not counted.
 * @returns {{ ruleId, level, missing, message, excerpt }[]} at most one finding, naming every missing part
 */
export function checkApplicationGivens({ texts, givenRoles }) {
  const missing = promisedParts(texts).filter((part) => !part.roles.some((role) => givenRoles.includes(role)))
  if (!missing.length) return []
  const labels = [...new Set(missing.map((part) => part.label))].join('、')
  return [{ ruleId: G1_RULE_ID, level: 'fail', missing: labels, excerpt: missing[0].sentence,
    message: `应用文「注意」写了「${missing[0].phrase}」，写作框里却缺：${labels}。照原卷（含答题卡）补上框里印好的文字，不能猜；`
      + '题干写明了题目，或是写信、写邮件且写明了收信人的，用 writing-prompt-givens.mjs 印题目或称呼、落款；'
      + '答题卡没拿到、其余补不了的，框里留空，记 source-as-is，理由写明缺哪几项、查过哪些原材料' }]
}
