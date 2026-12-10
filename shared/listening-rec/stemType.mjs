// 听力设问类型规则分类 v3（英文题干 → 10 类之一），从离线脚本 stem-type-classifier-v3.py + classify2.py
// 原样移植（Owner 2026-12-07 定：按题干规则分类，不调 AI；留出 600 题完全一致 85.3%）。
// 服务器读卷时现算，新卷不用人工标。改规则要升 STEM_TYPE_RULE_VERSION，并用 verify-listening-rec 的
// 对照样本确认没有意外变动。
export const STEM_TYPE_RULE_VERSION = 'stem-v3'

const rule = pattern => new RegExp(pattern, 'i')

// v2：按顺序，第一个命中的类赢。
const V2 = [
  ['implication', rule(String.raw`\bmean\b(?! to)|\bimpl(y|ies)\b|\bwhat can (we|be) (learn|infer|conclude)|\bwhat do we (know|learn)\b`)],
  ['reason', rule(String.raw`\breason\b|\b(motivat|inspir)\w*\b|\bwhat (made|makes|caused|causes|led)\b`)],
  ['main_idea', rule(String.raw`\b(talk(ing)?|discuss(ing)?|speak(ing)?) about\b(?!.*\b(think|feel|say)\b)|\bmainly (about|talk|discuss)|\bmain (idea|topic|subject|point)|\btopic of\b|\b(what|which) is the (talk|speech|passage|conversation|news|lecture|text|program|report)( mainly)? about|\bpurpose of the (talk|speech|passage|lecture|program|announcement|report|text)|\bwho is the (talk|speech|passage) for\b`)],
  ['relationship', rule(String.raw`\brelationship\b|\bwho (is|are|was|might be|could be|is probably)\b(?! .*\b(going|talking|calling)\b)|\b(job|occupation|profession|identity|position|department)\b|\bwhat is (probably )?the (man|woman|speaker)( probably)?\?|^what (does|did|do) (the )?(\w+ ){0,2}do(\?| for a living)|^what is (the )?\w+'?s? (job|position)`)],
  ['reason', rule(String.raw`(^|, )why\b(?!.*\b(call|phone)\b)|\bwhat (made|makes|caused|causes|led)\b|\breason\b|\bbecause\b`)],
  ['place', rule(String.raw`^where\b|\bwhere (are|is|does|did|do|will|might|could)\b.*\b(take place|happen|probably|now|work|live|be)\b|\bwhat place\b|\bin which (place|city|country|room)\b`)],
  ['time_number', rule(String.raw`^when\b|\bwhat time\b|\bhow (much|many|long|old|far|often|soon)\b|\b(date|price|cost|fee|budget|total|number|percent(age)?|distance|age|score|temperature)\b|\b(which|what) (day|date|month|year|floor|room number)\b|\bhow (much|many)\b`)],
  ['attitude', rule(String.raw`\b(think|thought) (of|about)\b|\bthink (is|was)\b|\b(hate|love)s?\b|\bfeel(s|ing)?\b|\bsound\b|\battitude\b|\bopinion\b|\b(like|dislike|enjoy|prefer|worried|satisfied|surprised|disappointed|interested)\b|\bview (on|of)\b|\bimpression\b|\bfind the\b|\bagree\b`)],
  ['intention', rule(String.raw`\b(suggest|advise|advice|recommend|offer|request|remind|warn|invite)\w*\b|\bwant (to|the|\w+ to)\b|\bask(s|ed)? (\w+ )?(to|for)\b|\bwhy (does|did) .* (call|phone|come|visit|write)\b|\bpurpose of (the |his |her )?(call|visit|phone)\b|\bhelp (with|to)\b`)],
  ['next_action', rule(String.raw`\b(do|happen) (next|first|then|later|after(wards)?)\b|\bgoing to\b|\bfuture plan|\bplan\?|\bplan(s|ning)? (to|for|on)\b|\bintend\b|\bwill .* (do|probably do)\b|\b(decide|decided) to\b`)],
]

// v3 前置模式：命中任何一条就用它，盖过 v2。
const PRE = [
  ['main_idea', rule(String.raw`\bwhy (does|did) the speaker (give|deliver|make)\b|\bmain purpose of\b|\bpurpose of (this|the) (activity|event|program)`)],
  ['implication', rule(String.raw`\bindicat\w*\b|\bintend to express\b|\bwhy (does|did) .* mention\b|\bwhat does (the )?\w+ show\b`)],
  ['intention', rule(String.raw`\bwhy (does|did|do) .* (come|visit|talk (with|to)|invite|see|go to see)\b|\b(main )?reason why .* talks?\b|\bshould .* do according\b|\bthink .* should\b|\bencourag\w*\b|\bwants? to\b`)],
  ['relationship', rule(String.raw`\bwhat role\b|\bused to be\b|\bwho (might|could|may) (the )?\w+ be\b|\b(could|might) (the )?\w+ (most )?(probably )?be\?|\btalking to\?`)],
  ['attitude', rule(String.raw`\b(favou?rite|impress\w*|apprecia\w*|value[sd]?|concern\w*|dissatisf\w*|appeal\w*|view|expect\w*|willing|described|worr\w+|attract\w*|care about)\b`)],
  ['reason', rule(String.raw`\blead(s)? to\b|\bkept\b|\bputs? .* off\b|\bgoal in\b|\b(main )?cause of\b|\bhelped .* become\b|\bdrove\b`)],
  ['next_action', rule(String.raw`\b(likely|going) to do\b|\bnext\b|\bdecision\b|\bwill (the )?\w+ (probably )?(drink|eat|order|buy|book|choose|reward)\b|\b(might|will) (the )?\w+ book\b|\binitially planned\b`)],
  ['place', rule(String.raw`\bdirection\b|\bdestination\b`)],
]

/** 英文题干 → STEM_TYPES 的 id（见 taxonomy.mjs）；规则都不中时是 detail（细节事实）。 */
export function classifyStemType(stem) {
  const text = String(stem ?? '').replace(/’/g, "'").trim()
  for (const [type, pattern] of PRE) if (pattern.test(text)) return type
  for (const [type, pattern] of V2) if (pattern.test(text)) return type
  return 'detail'
}
