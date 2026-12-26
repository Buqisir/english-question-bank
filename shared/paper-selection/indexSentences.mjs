import { splitSentences } from './segmentation.mjs'

// 獭獭词典索引用的切句（BUB-603）。在 splitSentences 的结果上只并不拆：Intl.Segmenter 会在 Mr.、Frank J.、
// U. S. 后面断开，也会把「“What?” ‖ she asked」、听力原文的印刷折行切成两句，短语和例句都只剩半句。
// 按索引里的句序回切一块原文，用 sentencesByRule 加那一块存的规则（重建完以前，库里还有旧规则的块）。生词本锚点、划选翻译、句子指纹仍用 splitSentences，
// 两边句序可能不同，跨边只能比块内位置。引号里的几句不并。
/** 切句规则的编号，跟着块存。改了并句规则要换编号、升 OTTER_MATCHER_VERSION，placeMoves.mjs 按它换算判过的位置。 */
export const INDEX_SENTENCE_RULE = 'index-1'

const TITLE_END = /(?:^|[^\p{L}])(?:Mr|Mrs|Ms|Dr|Prof|St|Mt)\.\s*$/u
const INITIAL_NEXT = /^\s*\p{Lu}\./u // U. ‖ S.，J. ‖ K.
const LABEL_NEXT = /^\s*\p{L}+[:：]/u // Texas, U.S. ‖ Capacity: 102,512
const SINGLE_LETTER_END = /(?:^|[^\p{L}°])\p{Lu}\.\s*$/u
const DOTTED_END = /(?:^|[^\p{L}])(?:\p{Lu}\.){2,}\s*$/u // U.S. ‖ Fish and Wildlife Service
const NAME_INITIAL_END = /(?:^|[^\p{L}])(\p{Lu}[\p{L}’'-]+)\s+(?:\p{Lu}\.\s*)+$/u // Frank J. ‖ Infurna
const SPACED_INITIALS_END = /(?:^|[^\p{L}])(?:\p{Lu}\.\s*){2,}$/u // B. B. ‖ King
// 大写字母是编号、不是名字缩写：Type B.、Gen Z.
const LABELS = new Set(['Type', 'Gen', 'Generation', 'Person', 'Caveman', 'Vitamin', 'Plan', 'Grade', 'Class', 'Team', 'Group', 'Section',
  'Part', 'Figure', 'Table', 'Paragraph', 'Text', 'Option', 'Step', 'Level', 'Hepatitis', 'And', 'Or'])
// 缩写后面是这些词，多半是新的一句（in the U.S. ‖ Their recovery）。
const OPENERS = new Set(['a', 'about', 'according', 'after', 'all', 'also', 'although', 'an', 'and', 'another', 'any', 'as', 'at', 'because',
  'before', 'both', 'but', 'by', 'call', 'can', 'could', 'despite', 'did', 'do', 'does', 'during', 'each', 'even', 'every', 'finally', 'first',
  'for', 'from', 'he', 'her', 'here', 'his', 'how', 'however', 'i', 'if', 'in', 'instead', 'is', 'it', 'its', 'later', 'many', 'more', 'most',
  'much', 'my', 'no', 'not', 'now', 'of', 'on', 'once', 'one', 'or', 'our', 'over', 'she', 'since', 'so', 'some', 'still', 'such', 'that', 'the',
  'their', 'then', 'there', 'these', 'they', 'this', 'those', 'though', 'through', 'thus', 'to', 'today', 'two', 'under', 'until', 'we', 'what',
  'when', 'where', 'whether', 'which', 'while', 'who', 'why', 'will', 'with', 'without', 'would', 'yet', 'you', 'your',
  'americans', 'children', 'doctors', 'experts', 'parents', 'people', 'research', 'researchers', 'scientists', 'students', 'studies', 'teachers'])

const opensSentence = text => OPENERS.has(/^[^\p{L}]*([\p{L}]+)/u.exec(text)?.[1].toLowerCase() ?? '')

function continues(previous, next) {
  if (/^\s*\p{Ll}(?!\.)/u.test(next)) return true // 「a.」「b.」是步骤编号
  if (TITLE_END.test(previous)) return !opensSentence(next)
  if (SINGLE_LETTER_END.test(previous) && INITIAL_NEXT.test(next)) return true
  if (!/^[\s“"‘']*\p{Lu}/u.test(next) || opensSentence(next) || LABEL_NEXT.test(next)) return false
  const name = NAME_INITIAL_END.exec(previous)?.[1]
  return DOTTED_END.test(previous) || SPACED_INITIALS_END.test(previous) || (name !== undefined && !LABELS.has(name))
}

/** 和 splitSentences 同一形状：[{ start, end, text }]，UTF-16，首尾相接盖满全文。 */
export function indexSentences(text) {
  const sentences = []
  for (const piece of splitSentences(text)) {
    const previous = sentences.at(-1)
    if (previous && continues(previous.text, piece.text)) {
      previous.end = piece.end
      previous.text = text.slice(previous.start, previous.end)
    } else sentences.push(piece)
  }
  return sentences
}

/** 按一块自己的切句规则切（block.sentence_rule）。没有编号的是还没重建的旧块、git 旧数据，句序是 splitSentences 的。 */
export function sentencesByRule(text, rule) {
  if (!rule) return splitSentences(text)
  if (rule === INDEX_SENTENCE_RULE) return indexSentences(text)
  throw new Error(`unknown sentence rule ${rule}`)
}
