// Application-writing givens rule shared by the import data checks and the read-only replay over
// published papers (BUB-558, 2026-12-21). Pure functions over the group's source texts, no I/O.
//
// G1: the notice says part of the answer is printed for the student (「结束语已为你写好」「开头和结尾
// 已给出」「请按如下格式作答」), yet the writing box carries no given text. The BUB-555 answer-sheet
// check found 11 such papers live (5 gaokao, 6 mock): the import found no given block and asserted
// the box was empty without reading the notice. The rule only reads the notice; it never guesses
// what the givens are. They come from the original paper.

export const WRITING_GIVENS_RULES_VERSION = 'writing-givens-rules-v2'
export const G1_RULE_ID = 'G1.application-givens-promised-missing'

// 「（结束语|题目和首句|开头和结尾）已（经）（为你）写好 / 给出 / 给定」，「按（照）如下 / 以下 / 下面（的）格式」，
// and the English notes some mock papers print.
const PROMISES = [
  /已(?:经)?(?:为你|为您|给你)?(?:写好|给出|给定|列出|提供)/u,
  /按(?:照)?(?:如下|以下|下面的?|下列)格式/u,
  /\b(?:has|have) been (?:written|given|provided|supplied)(?: for you)?\b/iu,
  /\b(?:in|use) the (?:following|given) (?:format|form)\b/iu,
  /\bas follows\b/iu,
]
// Only the notice is read (指导验收 12-21): a prompt line such as 「已给出的要点」 is not a promise.
// The head starts a paragraph (「注意：」 alone or with its first item) or follows the prompt inside one.
const NOTICE_HEAD = /(?:^|[\s。；;])(?:注意|Notes?\b|Attention\b)\s*[：:]?/iu

function sentenceAround(text, index) {
  const start = Math.max(text.lastIndexOf('\n', index), ...['；', '。', ';', '：', ':'].map((mark) => text.lastIndexOf(mark, index - 1))) + 1
  const ends = ['\n', '；', '。', ';'].map((mark) => text.indexOf(mark, index)).filter((at) => at >= 0)
  return text.slice(start, ends.length ? Math.min(...ends) + 1 : text.length).trim()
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
  for (const text of noticeTexts(texts)) {
    for (const pattern of PROMISES) {
      const match = pattern.exec(text)
      if (match) return { phrase: match[0], sentence: sentenceAround(text, match.index) }
    }
  }
  return null
}

/**
 * @param {{ texts: string[], givenCount: number }} input
 *   texts: the application group's source paragraphs; givenCount: given parts in the writing box
 *   (title, salutation, opening, closing, signature), drawing-area labels not counted.
 * @returns {{ ruleId, level, message, excerpt }[]}
 */
export function checkApplicationGivens({ texts, givenCount }) {
  if (givenCount > 0) return []
  const promise = promisedGivens(texts)
  if (!promise) return []
  return [{
    ruleId: G1_RULE_ID,
    level: 'fail',
    message: `应用文「注意」写了「${promise.phrase}」，写作框里却没有给定内容：照原卷（含答题卡）补上框里印好的文字（标题、称呼、开头、结尾、落款），不能猜；给定内容常只印在答题卡上，原材料里确实找不到就报 Owner；记 source-as-is 时 reason 要写明缺什么（例如「缺答题卡，题目和首句未知」），不能只写已确认`,
    excerpt: promise.sentence,
  }]
}
