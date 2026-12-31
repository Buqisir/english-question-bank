// Golden-paper text rules shared by import QA (Candidate effective text, frozen PDF text)
// and the online walk-through (page innerText, online PDF text). Pure functions: the same
// input always gives the same findings, so both sides judge a paper identically.
// Standard: docs/product/exam-paper-format-standards.md §6–7 (golden reference paper).
//
// A finding is { ruleId, level, index, length, excerpt, message }.
//   level: 'fail' (排版失败 or worse) | 'candidate' (an Agent or the Owner decides).
// index/length are UTF-16 offsets into the checked text.

import { looksLikeTitle } from './dataText.mjs'

export const GOLDEN_TEXT_RULES_VERSION = 'golden-text-rules-v10'

const LATIN = 'A-Za-z'
const CJK = '\\u3400-\\u9fff'

// BUB-597: retyped source papers print a dash as a bare hyphen with a space on one side or none
// (「rain-your umbrella」, 「boy -his」). No compound word ends in one of these words, so a single
// hyphen before one is a dash (「nano-and microplastic」 lacks a space instead; both are wrong).
const DASH_BEFORE = 'and|but|nor|if|unless|although|though|because|which|whose|where|when|while|including|especially|perhaps|he|she|we|they|your|his|her|their|our|this|that|these|those|the|a|had|has|was|were|should|would|could|not|sure|again'
const CONTRACTION = '(?:I|you|he|she|it|we|they|that|there)’(?:s|m|d|ll|re|ve)'
// Second parts of compounds whose first part is a plural (hands-on, decades-long, values-driven).
const AFTER_PLURAL = 'on|off|up|by|old|long|free|only|based|focused|driven|related|oriented|style|type|wide|mad|loving|productivity|injury|old-fashioned'
// What may follow a suspended hyphen (「high- and low-skill」, 「first- then second-year」).
const SUSPENDED = 'and|or|to|nor|but|versus|vs|through|then|rather|as|by|instead'
// Not inside a longer compound (state-of-the-art), an address or a name such as Barcelona-Real.
const WORD_START = `(?<![${LATIN}0-9’'./@_-])`
const WORD_END = `(?![${LATIN}0-9’'/@_-]|\\.[${LATIN}])`

// Pairs and spots the hyphen patterns must leave alone: set phrases, a stutter in a dialogue
// (「We-we」), a compound wrapped after an earlier hyphen (「forget-⏎me-not」),
// a grade (「a B- average」), and a suffix or letter under discussion (「words ending -ing」).
const HYPHEN_PAIR_OK = new Set(['what-if', 'as-if', 'why-not', 'he-she', 'either-or'])
function hyphenIsFine(text, match) {
  const at = match.index + match[0].indexOf('-')
  const leftText = text.slice(Math.max(0, at - 40), at)
  const left = /([A-Za-z0-9’]+) ?$/u.exec(leftText)?.[1] ?? ''
  const right = /^-+ ?([A-Za-z’]+)/u.exec(text.slice(at, at + 40))?.[1] ?? ''
  const pair = `${left}-${right}`.toLowerCase()
  if (/^(i|we|he|she|they|you|it|the|a|well|no|yes)-\1$/u.test(pair) || HYPHEN_PAIR_OK.has(pair)) return true
  if (/-\n[A-Za-z]+$/u.test(leftText)) return true
  if (/^[A-F]$/u.test(left) && text[at + 1] === ' ') return true
  return / $/u.test(leftText) && /^(?:an?|the|with|in|ending|suffix|and|or)$/iu.test(left)
}

// 「Chapter 3: 10 Ways」, 「Day 1: 10 a.m.」 and the score 「21 : 15」 look like a time. Only one with a word that says
// so counts: at/from/to before it, or a.m./p.m./o'clock after it when its minutes cannot be an hour (01–12).
const HOUR = String.raw`(?:[01]?\d|2[0-3])`
const COLON = '(?: : ?|: )'
const TIME_WORD = String.raw`(?<![A-Za-z'’])(?:at|from|to|till|until|about|around|before|after|since|between) `
const TIME_START = String.raw`(?<![\d:.,$£€¥+−±-]|\d ?: )`
const TIME_END = String.raw`(?! ?: ?\d|[.,]?\d)`
const AFTER_WORD = String.raw`[0-5]\d${TIME_END}`
const WITH_HALF_DAY = String.raw`(?:00|1[3-9]|[2-5]\d) ?(?:[ap]\.?m\b|o['’]clock\b)`
// Hours of opening, 「8: 10-16: 00」: two times and a dash are not a score, even with no a.m. or p.m.
const MINUTES = String.raw`[0-5]\d(?!\d)`
const CLOCK = `${HOUR} ?: ?${MINUTES}`
const DASH = ' ?[-–—] ?'
/** The whole time, or both of a range, with the word that says it is one. */
export const SPACED_CLOCK_TIME = new RegExp(`(?:${TIME_WORD})?${TIME_START}${CLOCK}${DASH}${CLOCK}|${TIME_WORD}${HOUR}${COLON}${AFTER_WORD}|${TIME_START}${HOUR}${COLON}${WITH_HALF_DAY}`, 'giu')
/** Its colon and the spaces only. */
const SPACED_CLOCK_COLON = new RegExp(`(?<=${TIME_WORD}${HOUR})${COLON}(?=${AFTER_WORD})|(?<=${TIME_START}${HOUR})${COLON}(?=${WITH_HALF_DAY})`
  + `|(?<=${TIME_START}${HOUR})${COLON}(?=${MINUTES}${DASH}${CLOCK})|(?<=${CLOCK}${DASH}${HOUR})${COLON}(?=${MINUTES})`, 'giu')
// 「the Song Dynasty(960—1279)」. Optional letters (「actor(s)」, 「model(l)ing」, 「child(ren)」) stay joined.
export const BRACKET_WITHOUT_SPACE = new RegExp(`(?<=[${LATIN}]{3}[,.!?]?)\\((?!(?:es|ed|ing|al|ly|ren|men|\\d{1,2}|Q\\d+)\\))(?=[${LATIN}0-9][^()]*[${LATIN}0-9+%₀-₉)][^()]*\\)(?![${LATIN}]))`, 'gu')
const SPACE_AFTER_CURRENCY = /(?<=[$£€¥]) +(?=\d)/gu
const SPACE_BEFORE_PERCENT = /(?<=\d) +(?=%)/gu
// 「his/ her」. A slash with a space on both sides (a line of verse, two long phrases) is left alone,
// and so is the slash that closes a phonetic, 「/ˈhæpi/ adj.」, 「/ˈaɪs kriːm/ noun」.
const UNEVEN_SLASH = /(?<=[A-Za-z]{2})(?<!\/\S*|\/[^/\n]*[\u0250-\u02ff][^/\n]*)(?:\/ | \/)(?=[A-Za-z]{2})/gu

// Each rule: id, level, pattern (global), message; optional `rendered` (only valid on text as
// it is rendered: the renderer normalizes full-width gloss brackets, so raw data would misfire).
const TEXT_RULES = [
  { id: 'T1.straight-double-quote', level: 'fail', pattern: /"/gu,
    message: '直双引号，金样用弯引号 “ ”' },
  { id: 'T1.straight-apostrophe', level: 'fail', pattern: new RegExp(`(?<=[${LATIN}])'|'(?=[${LATIN}])`, 'gu'),
    message: '直撇号或直单引号，金样用 ’ ‘' },
  { id: 'T2.hyphen-as-dash', level: 'fail', pattern: new RegExp(`(?<=[${LATIN},.!?;:”’]) -{1,2} (?=[${LATIN}0-9“‘])|(?<=[${LATIN}])--(?=[${LATIN}])`, 'gu'),
    message: '连字符当破折号，金样破折号是「 – 」' },
  { id: 'T2.hyphen-joined-dash', level: 'fail',
    pattern: new RegExp(`(?<=${WORD_START}[${LATIN}][${LATIN}’]+)-(?=(?:(?:${DASH_BEFORE})|${CONTRACTION})${WORD_END})|(?<=${WORD_START}(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten))-(?=(?:and|or|to)${WORD_END})|(?<=）|[${CJK}]\\)) ?-{1,2} (?=[${LATIN}])`, 'gu'),
    message: '连字符和虚词粘在一起：多半是破折号「 – 」印成了连字符，或并列省略（nano- and）缺空格' },
  { id: 'T2.hyphen-joined-dash-suspect', level: 'candidate',
    // A space only before the hyphen, a hyphen right after a closing mark, a plural before the
    // hyphen, or an article or 「is」 before it (「the-sea」): a person decides from the sentence.
    pattern: new RegExp(`(?<=[${LATIN}]|\\d|[,;:.!?”’)]) -(?=[${LATIN}]{2}|(?:I[ ’]|a )|“)|(?<=${WORD_START}[${LATIN}]*[a-z])-(?=I [a-z])|(?<=\\d)- (?=[A-Z])|(?<=[!?”])- ?(?=[${LATIN}“](?!tyle\\b|ype\\b|ike\\b))|(?<=${WORD_START}[${LATIN}]{3,}[^aiosu\\W\\d_]s)-(?=(?!(?:${AFTER_PLURAL})\\b)[a-z]+${WORD_END})|(?<=${WORD_START}(?:[Tt]he|an|is))-(?=[${LATIN}]+${WORD_END})|(?<=[a-z]-is)-(?=now\\b)|(?<=${WORD_START}(?!either|three|four|five|six|seven|eight|nine|ten)[${LATIN}]{4,})-(?=or${WORD_END})`, 'gu'),
    message: '疑似破折号印成了连字符，或词间多了连字符，对照原卷和句意' },
  { id: 'T3.space-after-hyphen', level: 'fail',
    // 「high- and low-skill」 is a suspended compound and keeps its space.
    pattern: new RegExp(`(?<=[${LATIN}])- (?=(?!(?:${SUSPENDED})\\b)[${LATIN}])|(?<=\\d)- (?=(?!(?:${SUSPENDED})\\b)[a-z])`, 'gu'),
    message: '连字符后多空格：复合词应连写（self-fulfilling）；句意是插入语时改成破折号「 – 」' },
  { id: 'T2.em-dash-in-english', level: 'fail', pattern: new RegExp(`(?<=[${LATIN},.!?”’]) ?— ?(?=[${LATIN}“‘]|\\s*$)`, 'gmu'),
    message: '英文里用了 em-dash，金样是前后各一空格的 en-dash「 – 」' },
  { id: 'T2.en-dash-spacing', level: 'fail', pattern: new RegExp(`(?<=[${LATIN}])–|–(?=[${LATIN}])`, 'gu'),
    message: 'en-dash 前后缺空格' },
  { id: 'T3.no-space-after-punctuation', level: 'fail',
    // `e.g.`, `i.e.`, `a.m.`, `U.S.` keep their inner periods; only a lowercase/closing letter
    // followed by a capitalized word after a period, or any letter after , ; ! ? counts.
    pattern: new RegExp(`(?<=[a-z)”’])[,;!?](?=[${LATIN}])|(?<=[a-z]{2}|[a-z${CJK}][)”’]|\\b(?:Mr|Ms|Dr|No))\\.(?=[A-Z][a-z]|I\\b)`, 'gu'),
    message: '英文标点后缺空格' },
  { id: 'T3.no-space-after-closing-quote', level: 'candidate',
    // 「readers’understanding」, 「“Yes”she said」. After any other letter the library has only names and borrowed
    // words (Tai’erzhuang, Ar’reiona, mo’opuna).
    pattern: new RegExp(`(?<=[${LATIN}]{2}s)[’'](?=[a-z]{3})|(?<=[${LATIN},.!?])”(?=[${LATIN}])`, 'gu'),
    message: '疑似复数所有格或后引号后缺空格，例如「readers’understanding」' },
  { id: 'T3.space-inside-currency', level: 'fail', pattern: /(?<=[£$€¥]\d{1,6})\. (?=\d{2}\b)/gu,
    message: '金额小数点后多空格，例如「£9. 15」' },
  { id: 'T3.space-inside-thousands', level: 'fail', pattern: /(?<=\b\d{1,3}), (?=\d{3}\b(?![,.]?\d))/gu,
    message: '千分位里多空格，例如「800, 000」；本来是两个数的不改' },
  { id: 'T3.space-inside-address', level: 'fail',
    // 「Volunteer. gov」, 「name@nps. gov」, 「zoom. us/j/」.
    pattern: /(?<=[A-Za-z]{2})\. (?=(?:gov|com|org|net|edu)(?![A-Za-z])|[a-z]{2}\/)|(?<=@[A-Za-z0-9-]+)\. (?=[a-z]{2,3}(?![A-Za-z]))/gu,
    message: '网址或邮箱的点后多空格' },
  { id: 'T3.no-space-before-opening-quote', level: 'fail', pattern: new RegExp(`(?<=[${LATIN}][,.;:!?])“(?=[${LATIN}_])`, 'gu'),
    message: '标点和后面的前引号之间缺空格，例如「he said,“Yes」' },
  { id: 'T3.space-inside-quotes', level: 'fail', pattern: new RegExp(`(?<=“) (?=[${LATIN}])|(?<=[${LATIN}][,.!?]) (?=”)`, 'gu'),
    message: '引号内侧多空格，例如「“Sold. ”」' },
  { id: 'T3.no-space-before-bracket', level: 'fail', pattern: BRACKET_WITHOUT_SPACE,
    message: '英文括号前缺空格，例如「large language model(LLM)」' },
  { id: 'T3.doubled-stop', level: 'fail',
    // 「5 p.m..」, 「so..」, 「questions,.」. Three dots or more are an ellipsis.
    pattern: /(?<=[A-Za-z0-9”’)] ?)(?:\.\.(?!\.)|,\.(?!\d)|,,|;;)/gu,
    message: '标点重复或省略号不全，例如「5 p.m..」「so..」' },
  { id: 'T7.capital-after-comma', level: 'candidate',
    // 「falling down, It was」. He and Then may be surnames, so a person decides.
    pattern: /(?<=[a-z]{2}), (?=(?:He|She|It|We|They|If|As|Then|But|And|There|Her|His|Nevertheless|However|Therefore|Moreover|Besides|Not|This|These|What)(?: [a-z]|, ))/gu,
    message: '疑似逗号后面另起了一句（He、Then 可能是人的姓）' },
  { id: 'T7.capital-mid-sentence', level: 'candidate',
    // 「so he left They were tired」, 「the reason Why」. A title keeps its capitals, so the next word must be small.
    pattern: /(?<=(?<![A-Za-z’'-])[a-z]{2,} )(?:The|It|He|She|They|We|You|This|These|Those|When|While|If|As|But|And|So|However|Then|There|After|Before|What|Why|His|Her|Their|Our|My)(?= [a-z]{2,})/gu,
    message: '疑似句中突然大写，或前一句漏了句号，对照原卷' },
  { id: 'T7.question-with-period', level: 'candidate',
    pattern: new RegExp(`(?<=^|[.?!”] |“)(?:(?:(?:What|Which|How)(?! to\\b)(?: [a-z]+){0,2}|Why|When|Where|Who) (?:do|does|did|can|could|would|should|will) (?:you|we|they|he|she|it|I|the|this|that|your|[A-Z][a-z]+)\\b|(?:Do|Does|Did|Can|Could|Would|Will|Are|Is|Has) (?:you|we|they|he|she|it|I)\\b)(?:[^.?!“”\\n]|(?<=\\b(?:Mr|Mrs|Ms|Dr|Prof|St|Mt))\\.)*(?<!\\b(?:Mr|Mrs|Ms|Dr|Prof|St|Mt|[A-Z]))\\.(?= [A-Z“]|”|$)`, 'gmu'),
    message: '疑似问句用句号结尾' },
  { id: 'T3.comma-before-unit', level: 'candidate',
    // 「625, metres」.
    pattern: /(?<=\d),(?= (?:metres?|meters?|kilometres?|kilometers?|km|miles?|feet|inches|years?|percent|tons?|tonnes?|pounds|dollars|kilograms?|kg)\b)/gu,
    message: '疑似数字和单位之间多了逗号，例如「625, metres」' },
  { id: 'T3.point-for-thousands', level: 'candidate',
    // 「1.500 years」. A measured decimal (「1.609 kilometers」) is right, so only round hundreds count.
    pattern: /(?<![\d.])\d{1,3}(\.)\d00(?= [a-z]{3,})/gu,
    message: '疑似千分位逗号印成了小数点，例如「1.500 years」' },
  { id: 'T6.pounds-with-capital-i', level: 'fail', pattern: /(?<![\p{L}\d])Ibs?(?![\p{L}])/gu,
    message: '磅的缩写 lb 印成了大写 I，应为「lbs」' },
  { id: 'T7.capital-after-quoted-comma', level: 'fail', pattern: /(?<=[a-z],” )(?=(?:He|She|It|We|They) [a-z])/gu,
    message: '引语以逗号结尾，后面的 He、She、It 改小写；是姓 He 的不改' },
  { id: 'T3.uneven-ampersand', level: 'fail', pattern: /(?<=[A-Za-z0-9])(?:& | &)(?=[A-Za-z0-9])/gu,
    message: '& 两边空格不齐，例如「Breathe& Think」' },
  { id: 'T3.apostrophe-gap', level: 'fail', pattern: /(?<=[A-Za-z0-9])['’] s\b/gu,
    message: '撇号和 s 之间多了空格，例如「50’ s」' },
  { id: 'T3.year-comma-join', level: 'fail', pattern: /\b(?:19|20)\d\d,(?=\d{1,2}-)/gu,
    message: '年份后面的逗号少空格，例如「1901,19-year-old」' },
  { id: 'T7.missing-stop-after-quote', level: 'candidate',
    pattern: /(?<=[a-z]{2})(?=” (?:It|He|She|They|We|This|Soon|Then|But|When|As|After|Another) [a-z])/gu,
    message: '疑似引语结尾漏了句号，例如「the Hero’s Route” It was」' },
  { id: 'T7.stop-before-said', level: 'fail',
    // 「them or us.” says Michael」. 「Maria. Tora adds」 has no quote mark, and 「…,” he said. “」 has a comma.
    pattern: /(?<=[a-z0-9)])\.(?=” (?:says?|said|explains?|explained|adds?|added)\b)/gu,
    message: '引语后面接 says、said，引号里的句号应是逗号；句号属于 p.m. 这类缩写时，在后面加逗号' },
  { id: 'T7.stop-before-name-said', level: 'candidate',
    pattern: /(?<=[a-z0-9)])\.(?=” (?:He|She|I|(?:(?:Mr|Mrs|Ms|Dr|Prof)\.? )?[A-Z][a-z]+) (?:says|said|explains|explained|added)(?! that\b)[^“”]{0,30}\.)/gu,
    message: '疑似引语后面接「某人 said」，引号里的句号应是逗号' },
  { id: 'T3.space-before-punctuation', level: 'fail',
    // "the __47__ ." – a space before a closing English mark (also after a blank's number).
    // A spaced ellipsis 「But . . . it」 is how some books print it.
    pattern: new RegExp(`(?<=[${LATIN}0-9_]) +(?!\\. \\. \\.)[.,;!?](?=\\s|$|[”’)])`, 'gmu'),
    message: '英文标点前多了空格（如空后「47 .」）' },
  { id: 'T3.option-label-spacing', level: 'fail', pattern: /(?<=^|[ \t]{2,})[A-G][.．](?=[A-Za-z“‘])/gmu,
    message: '选项字母后缺空格，例如「A.Students’」' },
  { id: 'T3.time-colon-spacing', level: 'fail', pattern: SPACED_CLOCK_COLON,
    message: '时间冒号两侧多空格，例如「8 : 30」' },
  { id: 'T3.space-after-currency', level: 'fail', pattern: SPACE_AFTER_CURRENCY,
    message: '货币符号和数字之间多了空格，例如「$ 300」' },
  { id: 'T3.space-before-percent', level: 'fail', pattern: SPACE_BEFORE_PERCENT,
    message: '数字和 % 之间多了空格，例如「20 % off」' },
  { id: 'T3.uneven-slash', level: 'fail', pattern: UNEVEN_SLASH,
    message: '斜杠一边多了空格，例如「his/ her」' },
  { id: 'T3.no-space-after-percent', level: 'fail', pattern: new RegExp(`%(?=[${LATIN}])`, 'gu'),
    message: '% 后缺空格' },
  { id: 'T3.bullet-spacing', level: 'fail', pattern: /(?<=^|\s)[●•▪◆](?=\S)/gmu,
    message: '项目符号后缺空格' },
  { id: 'T4.mixed-gloss-brackets', level: 'fail',
    pattern: new RegExp(`\\([${CJK}][^()（）\\n]{0,20}）|（[${CJK}][^()（）\\n]{0,20}\\)`, 'gu'),
    message: '中文注释半角、全角括号混成一对' },
  { id: 'T5.section-heading-spacing', level: 'fail',
    pattern: /(?<=^[ \t]*第[一二三四五六七八九十]+(?:部分|节))(?=\S)/gmu,
    message: '「第X部分 / 第X节」后缺半角空格（标准 §4）' },
  { id: 'T5.section-heading-number-spacing', level: 'fail',
    // One finding per heading line, however many digit/Chinese boundaries it has.
    pattern: /^[ \t]*第[一二三四五六七八九十]+节[^\n]*?(?:[\u3400-\u9fff]\d|\d[\u3400-\u9fff])[^\n]*/gmu,
    message: '节标题里数字与中文之间缺半角空格（标准 §4）' },
  { id: 'T4.gloss-bracket-spacing', level: 'fail',
    pattern: new RegExp(`(?<=[${LATIN}])\\((?=[${CJK}])|(?<=[${CJK}])\\)(?=[${LATIN}])`, 'gu'),
    message: '中文注释半角括号外侧缺空格，金样「word (中文) word」' },
  { id: 'T4.full-width-gloss-bracket', level: 'fail', rendered: true,
    pattern: new RegExp(`(?<=[a-z])（(?=[${CJK}])`, 'gu'),
    message: '英文后的中文注释用了全角括号，金样用半角' },
  { id: 'T6.chinese-punctuation-in-english', level: 'fail',
    pattern: new RegExp(`(?<=[${LATIN}])[，。；：？！](?= ?[${LATIN}])`, 'gu'),
    message: '英文句子里混入中文标点' },
  { id: 'T6.invisible-character', level: 'fail', pattern: /[\u200b-\u200d\u2060\ufeff\u00ad]/gu,
    message: '不可见字符（零宽、软连字符）' },
  { id: 'T6.nbsp', level: 'candidate', pattern: /\u00a0/gu,
    message: '不换行空格' },
  { id: 'T6.ligature', level: 'fail', pattern: /[\ufb00-\ufb06]/gu,
    message: 'OCR 连字（如 ﬁ），应为普通字母' },
  { id: 'T6.mixed-script-word', level: 'fail',
    pattern: /(?<=[A-Za-z])[\u0370-\u03ff\u0400-\u04ff]|[\u0370-\u03ff\u0400-\u04ff](?=[A-Za-z])/gu,
    message: '英文单词里夹了希腊或西里尔同形字母' },
  { id: 'T7.doubled-word', level: 'candidate', pattern: /\b([A-Za-z]{2,}) \1\b/giu,
    message: '叠词（例如 the the），确认是否原文如此' },
]

// Web and email addresses keep their own punctuation (「www.StephenJonThompson.com」, 「?v=」, 「%E4」).
// A host ends before a new sentence (「www.a.com.Then」) and an address before a comma (「www.a.com,which」).
const HOST = '[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*?\\.(?:com|org|net|edu|gov|info|co|cn|uk|us|io|int|eu|au|ca)(?:\\.(?:cn|uk|au|nz|jp|hk))?(?![A-Za-z0-9-])'
const ADDRESS = new RegExp(`[A-Za-z0-9._%+-]+@${HOST}|(?:https?://)?${HOST}(?:/[A-Za-z0-9._~%/+-]*)?(?:\\?[A-Za-z0-9_.-]+=[A-Za-z0-9._~%/+=&;-]*)?(?:#[A-Za-z0-9_-]+)?`, 'gu')
export function addressSpans(text) {
  return [...String(text ?? '').matchAll(ADDRESS)].map((match) => ({ start: match.index, end: match.index + match[0].length }))
}
export const insideAddress = (spans, index) => spans.some(({ start, end }) => start <= index && index < end)

// 「at 7, 200 people」, 「Room 12, 300 Main Street」 and 「May 12, 300 people」 are two numbers, and closing that space
// makes a wrong one. Only three zeros, a currency sign or a word such as 「more than」 says it is one number.
function isSpacedThousand(text, comma) {
  return /^, 000/u.test(text.slice(comma)) || /[£$€¥] ?\d+$/u.test(text.slice(0, comma))
    || /(?<!\bat )\b(?:about|over|than|nearly|almost|last|approximately|roughly) \d+$/iu.test(text.slice(0, comma))
}

// Words where a doubled form is ordinary English.
const DOUBLE_OK = new Set(['that', 'had', 'is', 'do', 'bye', 'very', 'so', 'no', 'knock', 'well', 'ha', 'oh'])

function excerptAt(text, index, length, pad = 16) {
  return text.slice(Math.max(0, index - pad), index + length + pad).replace(/\s+/gu, ' ')
}

export function checkGoldenText(text, { rendered = true, pairQuotes = true } = {}) {
  const findings = []
  const value = String(text ?? '')
  const addresses = addressSpans(value)
  for (const rule of TEXT_RULES) {
    if (rule.rendered && !rendered) continue
    for (const match of value.matchAll(rule.pattern)) {
      // Doubled capitalized words are names (Walla Walla, Baden-Baden style), not typos.
      if (rule.id === 'T7.doubled-word' && (DOUBLE_OK.has(match[1].toLowerCase())
        || match[0].split(' ').every((word) => /^[A-Z]/u.test(word)))) continue
      if (rule.id.startsWith('T3.') && insideAddress(addresses, match.index)) continue
      if (rule.id === 'T3.no-space-before-bracket' && /^\S+$/u.test(value.trim())) continue
      if (/hyphen-joined|after-hyphen/u.test(rule.id) && hyphenIsFine(value, match)) continue
      const length = Math.max(1, match[0].length)
      const twoNumbers = rule.id === 'T3.space-inside-thousands' && !isSpacedThousand(value, match.index)
      // 「Ji-a」 may be a name: a person decides. 「New York-a city」 stays a dash.
      const maybeName = rule.id === 'T2.hyphen-joined-dash' && /(?<![A-Za-z])[A-Z][a-z]{1,2}$/u.test(value.slice(0, match.index))
        && /^-a\b/u.test(value.slice(match.index))
      findings.push({ ruleId: maybeName ? `${rule.id}-suspect` : rule.id, level: maybeName || twoNumbers ? 'candidate' : rule.level, index: match.index, length,
        excerpt: excerptAt(value, match.index, length), message: rule.message })
    }
  }
  if (pairQuotes) findings.push(...unbalancedQuotes(value))
  return findings.sort((a, b) => a.index - b.index || a.ruleId.localeCompare(b.ruleId))
}

// Curly double quotes must pair within one paragraph. A quote running over several paragraphs
// legitimately repeats the opening mark, so this is only a candidate.
export function unbalancedQuotes(paragraph) {
  const open = (paragraph.match(/“/gu) || []).length
  const close = (paragraph.match(/”/gu) || []).length
  if (open === close) return []
  const index = Math.max(0, paragraph.search(open > close ? /“/u : /”/u))
  return [{ ruleId: 'T7.unbalanced-quotes', level: 'candidate', index, length: 1,
    excerpt: excerptAt(paragraph, index, 1), message: `弯双引号不成对（“ ${open} 个，” ${close} 个）` }]
}

// A quote mark facing the wrong way: a second “ before the first one closed, or a ” that nothing opened
// (「the” speaking. “」). One stored paragraph at a time; a quote that began in an earlier paragraph also
// shows up here, so a person decides. Minutes and seconds (4’33”) are no quotes.
export function checkQuoteDirection(paragraph) {
  const text = String(paragraph ?? '')
  if (text.includes('"')) return []
  let open = false
  for (const mark of text.matchAll(/[“”]/gu)) {
    if (mark[0] === '”' && /\d[’′]\d{1,2}$/u.test(text.slice(0, mark.index))) continue
    const opens = mark[0] === '“'
    if (opens === open) {
      return [{ ruleId: 'T7.quote-direction', level: 'candidate', index: mark.index, length: 1, excerpt: excerptAt(text, mark.index, 1, 24),
        message: '疑似引号方向印反或缺一半，对照原卷；引语跨段的不用改' }]
    }
    open = opens
  }
  return []
}

// One half of a bracket pair in one passage, however its paragraphs were cut. 「1) 」, 「a) 」 and 「:)」 open nothing.
export function checkBrackets(paragraph) {
  const text = String(paragraph ?? '')
  const open = []
  const stray = []
  for (const mark of text.matchAll(/[()（）]/gu)) {
    if (/[(（]/u.test(mark[0])) open.push(mark.index)
    else if (open.length) open.pop()
    else if (!/(?:^|[\s,;，；。])(?:\d{1,2}|[A-Za-z]|[ivx]+)$|[:;]-?$/u.test(text.slice(0, mark.index))) stray.push(mark.index)
  }
  const index = [...open, ...stray].sort((a, b) => a - b)[0]
  return index === undefined ? [] : [{ ruleId: 'T7.unbalanced-brackets', level: 'candidate', index, length: 1, excerpt: excerptAt(text, index, 1, 24),
    message: '疑似括号缺了一半，对照原卷' }]
}

// One letter apart: the changed, missing or doubled letter, or two that changed places.
function oneLetterApart(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false
  let start = 0
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start += 1
  let end = 0
  while (end < Math.min(a.length, b.length) - start && a.at(-1 - end) === b.at(-1 - end)) end += 1
  const [left, right] = [a.slice(start, a.length - end), b.slice(start, b.length - end)]
  return Math.max(left.length, right.length) === 1 || left.length === 2 && left === [...right].reverse().join('')
}

// 「Australia」 and 「Australian」, 「Pakistan」 and 「Pakistani」, 「German」 and 「Germany」 are two words.
const sameRoot = (a, b) => /^(?:[nisyr]|an)$/u.test(a.startsWith(b) ? a.slice(b.length) : b.startsWith(a) ? b.slice(a.length) : '')
const NO_NAMES = new Set(['There', 'These', 'Those', 'While', 'White', 'Where', 'Which', 'Grandma', 'Grandpa', 'Their', 'Three', 'Though', 'Through', 'Trace'])

/** A name spelt two ways in one text (「Smartling」, 「Smarting」): the one that stands once against one that stands twice or more. */
export function checkNearNames(text) {
  const value = String(text ?? '')
  const small = new Set((value.match(/(?<![A-Za-z])[a-z]+/gu) ?? []))
  const names = new Map()
  for (const { 0: word, index } of value.matchAll(/(?<![A-Za-z’'-])[A-Z][a-z]{4,}(?![A-Za-z-])/gu)) {
    if (!small.has(word.toLowerCase()) && !NO_NAMES.has(word)) names.set(word, [...(names.get(word) ?? []), index])
  }
  return [...names].filter(([, places]) => places.length === 1).flatMap(([word, [index]]) => {
    const twin = [...names].find(([other, places]) => places.length > 1 && oneLetterApart(word, other) && !sameRoot(word, other))
    return twin ? [{ ruleId: 'T7.near-name', level: 'candidate', index, length: word.length, excerpt: `${word} / ${twin[0]}`,
      message: `「${word}」只出现一次，同篇别处写「${twin[0]}」，疑似一个名字印成两样` }] : []
  })
}

const TERMINAL = /[.!?:;…"”’)\]—–]$/u

// S1: consecutive paragraphs of one passage that look like one paragraph split by OCR line
// breaks. The import blocks on them (lib-paper-qa.mjs) until joined or decided. Lines that open small and are
// whole all the same (BUB-679, 14 of 62 hits in the library): an address under a venue, the author
// under a title, a name such as rPET; and a dash that frames a heading (「—DAY 1—」).
const standsAlone = (current, next) => addressSpans(next)[0]?.start === 0 || /^www[ .]/u.test(next)
  || (/^by \p{Lu}/u.test(next) && looksLikeTitle(current))
// The upper half stops inside a bracket the lower one closes (「restock（补 ⏎ 给）. Then」), or inside a
// Chinese sentence of a writing prompt (「助力缓解 ⏎ 高中学生心理压力」): neither can be the end of a paragraph.
// 「注意：」, 「内容包括：」 and 「增加：…」 open lines of their own in many papers.
const HAN = /\p{Script=Han}/gu
const PROMPT_LINE = /^\p{Script=Han}{1,10}[：:]/u
const LIST_NUMBER = /^(?:\d{1,2}|[A-Za-z])[)）]\s/u
const opensBracket = (text) => [...text].reduce((depth, mark) => /[（([【［]/u.test(mark) ? depth + 1 : /[）)\]】］]/u.test(mark) ? Math.max(0, depth - 1) : depth, 0) > 0
export function cutInPhrase(upper, lower) {
  const [current, next] = [String(upper ?? '').trim(), String(lower ?? '').trim()]
  if (opensBracket(current) && !LIST_NUMBER.test(next) && /^[^（([【［]*[）)\]】］]/u.test(next)) return 'bracket'
  const chinese = (current.match(HAN) ?? []).length > current.length / 4
  return chinese && current.length >= 30 && /[\p{Script=Han}，、）)]$/u.test(current) && /^\p{Script=Han}/u.test(next) && !PROMPT_LINE.test(next) ? 'chinese' : null
}

export function checkParagraphSplits(paragraphs) {
  const findings = []
  for (let index = 0; index + 1 < paragraphs.length; index += 1) {
    const current = String(paragraphs[index] ?? '').trimEnd()
    const next = String(paragraphs[index + 1] ?? '').trimStart()
    const cut = cutInPhrase(current, next)
    if (cut) {
      findings.push({ ruleId: 'S1.paragraph-split', level: 'candidate', paragraphIndex: index,
        excerpt: `${current.slice(-24)} ⏎ ${next.slice(0, 24)}`,
        message: cut === 'bracket' ? '括号没收口就断成了两段，疑似误拆段' : '中文句子没说完就断成了两段，疑似误拆段' })
      continue
    }
    if (!current || !next || !/[A-Za-z]/u.test(current)) continue
    if (standsAlone(current, next)) continue
    const lowerStart = /^[a-z][a-z’'-]*(?![A-Za-z0-9])/u.test(next)
    const hangingDash = /[-–—]$/u.test(current) && !/^[-–—]/u.test(current) && !/^\p{Lu}\S*$/u.test(next)
    if (hangingDash || (!TERMINAL.test(current) && lowerStart)) {
      findings.push({ ruleId: 'S1.paragraph-split', level: 'candidate', paragraphIndex: index,
        excerpt: `${current.slice(-24)} ⏎ ${next.slice(0, 24)}`,
        message: hangingDash ? '段末是连字符或破折号，疑似误拆段' : '段末无结束标点且下段小写开头，疑似误拆段' })
    }
  }
  return findings
}

// S6: a question number left inside running text (e.g. "47." before a continuation-writing
// prompt). Only a number at the start of a paragraph or line counts; it is a hard failure when it
// falls inside this paper's question range.
export function checkStrayQuestionNumbers(text, { questionNumbers = [], prose = false } = {}) {
  const known = new Set(questionNumbers.map(Number))
  const value = String(text ?? '')
  // In a whole page a numbered English stem is normal, so only a number before Chinese counts
  // there; `prose` (a passage or writing prompt field) also counts a number before English.
  const pattern = prose ? /(?:^|\n)[ \t]*(\d{1,2})[ \t]*[.．、](?=[ \t]*[A-Z“‘\u3400-\u9fff])/gu
    : /(?:^|\n)[ \t]*(\d{1,2})[ \t]*[.．、](?=[ \t]*[\u3400-\u9fff])/gu
  const hits = [...value.matchAll(pattern)].map((match) => ({
    number: Number(match[1]), index: match.index + match[0].indexOf(match[1]), length: match[1].length + 1 }))
  const numbers = new Set(hits.map((hit) => hit.number))
  const findings = []
  for (const hit of hits) {
    // A run such as "1. 展览时间 2. 观展感受 3. 推荐" is a numbered list, not a question number.
    const inList = numbers.has(hit.number - 1) || numbers.has(hit.number + 1)
    if (inList && !known.has(hit.number)) continue
    const fail = known.size ? known.has(hit.number) : hit.number > 1
    findings.push({ ruleId: 'S6.stray-question-number', level: fail ? 'fail' : 'candidate', index: hit.index,
      length: hit.length, excerpt: excerptAt(value, hit.index, hit.length),
      message: `正文里多出像题号的「${hit.number}.」` })
  }
  return findings
}

// S4: put the correct option into a seven-choice blank and check the joined sentence has exactly
// one terminal mark where the blank closes a sentence: no doubled ".." and no missing stop. A blank alone
// in its paragraph may be a subheading, which prints none; the missing stop is a reminder, since some papers
// print a whole option bank without stops.
export function checkSevenChoiceFill({ before, after, answer }) {
  const left = String(before ?? '')
  const right = String(after ?? '')
  const fill = String(answer ?? '').trim()
  const fillEnds = /[.?!]["”’]?$/u.test(fill)
  const heading = !/\p{L}/u.test(left + right)
  const rightStarts = right.trimStart()
  const rightPunct = /^[.?!]/u.test(rightStarts)
  const nextIsNewSentence = rightStarts === '' || /^[A-Z“‘]/u.test(rightStarts)
  const startsSentence = left.trim() === '' || /[.?!]["”’]?\s*$/u.test(left)
  const findings = []
  if (fillEnds && rightPunct) {
    findings.push({ ruleId: 'S4.seven-double-terminal', level: 'fail', excerpt: `${fill.slice(-20)}${rightStarts.slice(0, 8)}`,
      message: '七选五代入后句末标点重复' })
  } else if (!fillEnds && !/[:…]$/u.test(fill) && !heading && !rightPunct && startsSentence && nextIsNewSentence && /^[A-Z]/u.test(fill)) {
    findings.push({ ruleId: 'S4.seven-missing-terminal', level: 'candidate', excerpt: `${fill.slice(-20)} ${rightStarts.slice(0, 12)}`,
      message: '七选五代入后句子没有句末标点' })
  }
  return findings
}

// Quote pairing per paragraph, after joining the paragraphs S1 suspects were split from one
// (a quote opened before an OCR split closes in the next piece). Findings carry paragraphIndex
// of the first piece.
export function unbalancedQuotesByParagraph(paragraphs) {
  const splits = new Set(checkParagraphSplits(paragraphs).map((finding) => finding.paragraphIndex))
  const findings = []
  for (let index = 0; index < paragraphs.length; index += 1) {
    const first = index
    let joined = String(paragraphs[index] ?? '')
    while (splits.has(index) && index + 1 < paragraphs.length) joined += ` ${paragraphs[++index] ?? ''}`
    for (const finding of unbalancedQuotes(joined)) findings.push({ ...finding, paragraphIndex: first })
  }
  return findings
}
