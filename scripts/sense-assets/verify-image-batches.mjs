#!/usr/bin/env node
// 词图批次（data/vocabulary/word-books/image-prompts/batch-NNN.json）的共性检查。
//   node scripts/sense-assets/verify-image-batches.mjs [--from 1] [--to 999] [--json out.json] [--quiet]
// 错误（退出码 1）：
//   clue-missing      020 起每个要画的条目 draw.clue 必填（一句英文：画面里哪个物件/动作表出这个义项）
//   clue-not-in-scene 020 起 clue 必须原样出现在 draw.scene 里（Codex 只看 scene/prompt）
//   zh-missing        例句没有中文
//   no-final-punct    英文例句不以 . ! ? 结尾（可带收尾引号或括号）
//   lowercase-start   英文例句以小写字母开头
//   exam-drift        真题句（带 exampleId）和词典里同一例句的现文不一致（词典修过字，批次还是旧抄本）
//   glued-word        词典和词形表里都查不到、但能拆成两个已知词的词（多半是粘连，如 thebook）
//   withdrawn-sense-drawn  义项在某批 withdrawn[] 里整个撤了（scope 缺省 'sense' 或 'vocab-only' = 词典和背词判 N 不配图），别的批次却还有它的条目（不论 --from/--to 都查全部批次）
//   late-primary-promote  轮换图标了 promotesToPrimary，但这个义项后来在别的批次（028 起的补画）有了自己的 v3 主图：标记该撤
//   late-primary-scene    轮换图和这张后来的主图是同一场景类（024#306 defend 和 029#23 都是鸟护巢）：换场景或撤掉。核对表里挪走、收起的不报
//   withdrawn-scope   withdrawn[].scope 不是 sense / vocab-only / image；或 vocab-only 的义项在所有批次里都没写 vocabKeep（过生词要照旧显示的那张图）
// 警告（不影响退出码）：
//   unknown-word      词典和词形表里都查不到、也拆不开的小写词（拼写错或超纲词，人工看）
//   duplicate-sentence 同一例句（去大小写和标点后相同）挂在两个不同义项上；任一方在 020 起的批次为错误，都在旧批为警告
//   pointing          scene 或 clue 里写了 point / points / pointing（防止写进指点动作；Nobody points / No pointing 不算）
//   numeric-sense     判画的义项词性是 num. 或释义带平均/倍/百分/总数/十亿/百万/比率（数值刻度类按口径一判 N）。
//                     例外（指导线程 12-21 PT）：数得清的小数词（zero–twenty、first–twentieth 的 num. 义项，画面里几样东西能一个个数清）不报。
//                     hundred、thousand 以上的大数和倍数、比率、平均、百分比、统计、总数照报（已按 vocab-only 撤图的不在 items 里，自然不报）。
//   colour-word       scene 或 clue 里有颜色词（黑白线稿画不出颜色区别）；颜色词本身的义项（颜色词填色表）除外
//   sound-light       释义是声音或光（声/响/音/噪/叫/光/亮/照/闪），scene 里却没写人的反应或投影、亮斑（声音画人的反应，光画投影或亮斑轮廓）
//   second-party      （020 起为错误，旧批为警告）scene 或 clue 里点了第二方（观众、人群、孩子、学生、球迷、一家人、婴儿、乘客、客人……），draw.people 却是 person：
//                     Codex 按 person 只画一个人，第二方就缺了（017 抽检 E 类）。改 people 为 people，并在 clue 里写全两方；第二方确实在画外时把画外写进 scene（off-frame / out of the picture）。
//   real-map          scene 里有地球、地球仪、空间站却没写画哪一面，或写了世界地图、真实国家轮廓；053 起地图要写明是虚构的
//   second-person     （警告）draw.people 是 person，clue 里却有两种以上的人物名词（lifeguard + boy）：single person 只画一个人，另一个会缺。
//                     另一个人只露手、在屏幕里或本来就不用画的，看过后写 draw.reviewed: ["second-person"] 免报。
//   negated-highlight （警告）高亮词前的同一分句里有否定词（not/no/never/without/ended/instead of/says no to…）：图容易只剩反面
//                     （conventional 配山顶婚礼），021 抽检 F 类。换肯定句；词本身仍看得见的（needle、smog、tolerate），看过后写 draw.reviewed: ["negated-highlight"] 免报。
//                     few、little（几乎没有）、rarely、seldom、hardly 同样算（033 指导预审）。
//                     没有 not、但说目标词不在了的也算（forgot / lost / lack / missed / ran out of / short of / out of court 紧挨在高亮词前），025 抽检：
//                     失去的那一刻本身看得出词义（失去平衡快摔倒）或图里仍看得见的，写 draw.reviewed 免报
//   unbalanced-quote  真题句从引语中间截断，引号只剩一半（she left a note, “I'm leaving.）：删掉引语部分再用
//   spoken-filler     （警告）高亮词在 I bet / I guess / I mean / you know / you see 这类口头语里：说的是「我敢说、我猜」，不是动词本义（bet 打赌）。
//                     义项本来就是口头语义（敢说、觉得、猜）的不报；025 抽检
//   invisible-thing   例句、释义或 scene 涉及气体、蒸汽、雾、气味、沸腾（gas/steam/vapour/mist/fog/smell/boil…），scene 里却没写看得见的载体
//                     （冒白汽、起雾的镜子、呼出的白气、翻滚的气泡、捂鼻子的人……），017 抽检 D 类扩展
//   pos-mismatch      （警告）释义词性和例句里高亮词的实际词性像是对不上：名词义配了动词句（He bowed）、动词义配了名词句（a bite），
//                     且同词有另一词性的兄弟义项。多半是例句说的其实是兄弟义项。-ing 当名词的不报；看过没错的写 draw.reviewed: ["pos-mismatch"] 免报。
//                     已在 primary-caption-review-v1.json 里改过的不报（主图例句核对，指导线程 12-21 PT）。
//   spaced-hyphen     连字符两边都有空格，或一边有空格（当破折号用了），应改 — 或改写
// 2026-12-20 起（Owner 规则「多做共性修复，不要只改个别词」），线程「画满所有义项的词图」。
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const PROMPTS = join(ROOT, 'data/vocabulary/word-books/image-prompts')
const OTTER = join(ROOT, 'server/paper-dictionary/otter-data')
const CLUE_REQUIRED_FROM = 20
// 第二方：画面要的另一个人或一群人（person 只画一个人时会被漏掉）
const SECOND_PARTY = /\b(audiences?|crowds?|child|children|kids?|students|pupils|classmates|fans|team(mates)?|famil(y|ies)|staff|bab(y|ies)|toddlers?|others|passengers|guests|players|spectators|visitors|customers|villagers|neighbours|people|onlookers|listeners|viewers)\b/i
const stripOwnSubject = (t) => t
  .replace(/^(an?|the)\s+(\w+\s+){0,2}?(child|kid|baby|toddler)\b/i, '')
  .replace(/\bkey detail:\s*(an?|the)\s+(\w+\s+){0,2}?(child|kid|baby|toddler)\b/gi, '')
  .replace(/\bfamily\s+(table|kitchen|photos?|pictures?|car|home|house|dog|cat|album|dinner|meal)\b/gi, '')
const OFF_FRAME = /off[- ]frame|out of (the )?(picture|frame)|outside the frame|not shown/i
// 地球和地图（12-23 PT 指导线程定）：模型把小岛简化掉，东亚朝前时漏画台湾岛；国家公开地图还要求南海诸岛、钓鱼岛，小图画不全。
// 所以地球、地球仪只画美洲或大西洋那一面（或全被云盖住、窗外只有星星），不画世界地图和真实国家轮廓。看过成图没问题的旧条目标 draw.reviewed: ['real-map']。
// 大写 Earth 一律算；globe 不分大小写；小写 earth 只有当星球讲才算，当泥土讲的不算。
const REAL_EARTH = /\bEarth\b|\b[Gg]lobes?\b|\bGLOBE\b|\bplanet earth\b|\b(round|small|whole|spinning) earth\b(?! (floor|mound|wall|heap|bank))|\bearth (fills|hangs|rises|in the (black |dark |night )?sky|from space)\b|\b(moon|sun),? (moon )?and (the )?earth\b|\b(above|around|round) the earth\b|\b[Ss]pace ?station\b/
const SAFE_EARTH = /turned to North and South America|covered with clouds so that no land shows|only stars in the (window|(black|dark) sky)/
const WORLD_MAP = /\b(world maps?|maps? of (the world|a real country|China|Asia|Europe)|wall map of (China|Asia|Europe))\b/i
const INVENTED_MAP = /invented|(street|town|subway|trail|treasure|park|valley|island|city) maps?|rolled(-up)? (sea )?maps?|maps? (stay )?rolled/i
const INVENTED_MAP_FROM = 53
// 虚构的一整块陆地看着会像某个国家（指导线程 12-23 PT）：只许街道、公路、河谷，或圆圆的小岛。
const INVENTED_LAND = /\binvented (coasts?|coastlines?|countr(y|ies)|continents?|land|lands|shores?)\b/i
// 「缺第二方」的单数人物：person 只画一个人，clue 里点了两种人就要核
const PERSON_NOUNS = /\b(boy|girl|man|woman|child|kid|baby|toddler|teacher|student|coach|player|runner|doctor|nurse|patient|driver|passenger|waiter|customer|shopkeeper|farmer|mother|father|mum|dad|grandma|grandpa|friend|lifeguard|swimmer|guide|tourist|visitor|guard|officer|judge|brother|sister|neighbour|clerk|seller|classmate|teammate|audience|crowd|children|people|others|team|men|women)s?\b/gi
// 句子没有 not，但说的是「目标词不在了」：忘带、丢了、缺、用完、在……之外（pole 配「忘带鱼竿」，图里没有竿），025 抽检
const ABSENT = /\b(forg(e|o)t(s|ting|ten)?( to (take|bring|pack|buy))?|(?<!\b(the|a|an|his|her|my|our|their) )los(e|es|ing|t)|lack(s|ed|ing)?|miss(es|ed|ing)?|short of|free of|(run|runs|ran|running|be|is|are|was|were|settled?( \w+){0,3}) out of)( (?!to\b)[\w'’-]+){0,3} ?$/i
const SPOKEN = /^(I|we) (bet|guess|mean|dare say|reckon)\b|[,;] (I (bet|guess|mean)|you (know|see|mean))\b(?=[,.;?!]|$)/i
// few / little（几乎没有）也算否定；a few / a little 和「小」的 little（little girl）不算，后者靠后面的不可数名词词尾区分。033 指导预审，F 类
const SCARCE = /(?<!\b(?:a|the|very|this|that|his|her) )\blittle (about|of|to|(re|be)lief|time|money|help|hope|sleep|food|water|interest|\w+(ion|ness|ment|ence|ance|ity|ty|ship|dom|ort))\b/i
const NEGATED = /\b(not|no|never|without|nobody|none|neither|nor|cannot|hardly|barely|rarely|seldom|scarcely|(?<!\ba )few(?!er)|\w+n['’]t|end(s|ed|ing)?|stop(s|ped|ping)?|instead of)\b(?!\s+(at|to|by)\b)/i
const INVISIBLE = /\b(?!steam (train|engine|locomotive|age|era|ship|boat)s?\b)(gas(es)?|steam(ing|y)?|vapou?rs?|mist(y)?|fog(gy)?|smell(s|ed|ing)?|odou?rs?|scents?|boil(s|ed|ing)?|fumes?)\b/i
const VISIBLE_CARRIER = /\b(wisps?|puffs?|plumes?|clouds? of|curl(s|ing)?|swirl(s|ing)?|rising|drifting|bubbl(e|es|ing)|shooting|billowing|puffing|pouring out|boil(s|ing)? over|fogged|misted|condensation|white breath|breath (shows|showing|visible)|haze|hazy|blurr(ed|ing)|holding (his|her|their) nose|pinch(es|ing)? (his|her|their) nose|covers? (his|her|their) nose|wrinkl(es|ing)? (his|her|their) nose|sniff(s|ing)?)\b/i

const args = process.argv.slice(2)
const opt = (name, fallback) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : fallback
}
const from = Number(opt('--from', 1))
const to = Number(opt('--to', 999))
const jsonOut = opt('--json', null)
const quiet = args.includes('--quiet')

// ---- 词表：词条词头、词形、短语部件 + 真题例句里出现 ≥2 次的词；超纲词条 ----
const strong = new Set()
const exampleCounts = new Map()
const exampleText = new Map()
const posBySense = new Map() // senseId → {pos, siblings: [pos]}
const addWords = (set, text) => {
  for (const w of String(text ?? '').toLowerCase().match(/[a-z]+/g) ?? []) set.add(w)
}
for (const file of readdirSync(join(OTTER, 'entries'))) {
  if (!file.endsWith('.json')) continue
  const entry = JSON.parse(readFileSync(join(OTTER, 'entries', file), 'utf8'))
  addWords(strong, entry.headword)
  for (const form of entry.forms ?? []) addWords(strong, form.form)
  for (const variant of entry.variants ?? []) addWords(strong, typeof variant === 'string' ? variant : variant?.form ?? variant?.headword)
  for (const alt of entry.pattern?.alternatives ?? []) for (const token of alt) addWords(strong, token)
  for (const sense of entry.senses ?? []) {
    posBySense.set(sense.senseId, { pos: sense.pos ?? '', siblings: entry.senses.filter((x) => x !== sense && !x.folded).map((x) => x.pos ?? '') })
    for (const example of sense.examples ?? []) {
      if (example.exampleId) exampleText.set(example.exampleId, String(example.text ?? ''))
      for (const w of String(example.text ?? '').toLowerCase().match(/[a-z]+/g) ?? []) {
        exampleCounts.set(w, (exampleCounts.get(w) ?? 0) + 1)
      }
    }
  }
}
const extra = JSON.parse(readFileSync(join(OTTER, 'extra-entries.json'), 'utf8'))
for (const entry of Object.values(extra.entries ?? {})) {
  addWords(strong, entry.headword ?? entry.word)
  for (const form of entry.forms ?? []) addWords(strong, typeof form === 'string' ? form : form?.form)
}
// 各批例句里在 ≥3 个不同条目出现的词、各批词头，也算已知（粘连写法不会在三句里重复）
const batchWordItems = new Map()
for (const f of readdirSync(PROMPTS).filter((f) => /^batch-\d{3}\.json$/.test(f))) {
  for (const item of JSON.parse(readFileSync(join(PROMPTS, f), 'utf8')).items ?? []) {
    addWords(strong, item.headword)
    for (const w of new Set(String(item.sentence?.english ?? '').toLowerCase().match(/[a-z]+/g) ?? [])) {
      batchWordItems.set(w, (batchWordItems.get(w) ?? 0) + 1)
    }
  }
}
const known = (w) => strong.has(w) || (exampleCounts.get(w) ?? 0) >= 2 || (batchWordItems.get(w) ?? 0) >= 3
// 常见屈折：词形表漏收时兜底（-s/-es/-ed/-ing/-er/-est/-ly、双写辅音、y→i）
const knownInflected = (w) => {
  if (known(w)) return true
  const tries = []
  for (const suf of ['s', 'es', 'ed', 'd', 'ing', 'er', 'est', 'ly', "'s"]) {
    if (w.endsWith(suf) && w.length > suf.length + 2) {
      const stem = w.slice(0, -suf.length)
      tries.push(stem, stem + 'e')
      if (/(.)\1$/.test(stem)) tries.push(stem.slice(0, -1))
      if (stem.endsWith('i')) tries.push(stem.slice(0, -1) + 'y')
    }
  }
  return tries.some((t) => strong.has(t))
}
// 粘连只认「虚词 + 已知词」或「已知词 + 虚词」（thebook、dripon、inthe）；
// 实词复合词（shopkeeper、landmark）词表不全也不算粘连，只进 unknown-word 警告。
const FUNCTION_HEADS = ['the', 'and', 'of', 'to', 'on', 'at', 'for', 'with', 'from', 'is', 'was', 'are', 'his', 'her', 'my', 'our', 'their', 'your', 'this', 'that', 'they', 'she', 'he', 'we', 'it', 'you', 'not', 'be', 'has', 'had', 'have']
const FUNCTION_TAILS = ['the', 'an', 'and', 'of', 'to', 'in', 'on', 'at', 'for', 'with', 'from', 'is', 'was', 'are', 'it', 'his', 'her', 'my', 'our', 'their', 'your', 'this', 'that', 'not', 'be']
const splitGlued = (w) => {
  if (w.length < 4) return null
  for (const head of FUNCTION_HEADS) {
    const rest = w.slice(head.length)
    if (w.startsWith(head) && rest.length >= 2 && knownInflected(rest)) return `${head} ${rest}`
  }
  for (const tail of FUNCTION_TAILS) {
    const rest = w.slice(0, -tail.length)
    if (w.endsWith(tail) && rest.length >= 2 && knownInflected(rest)) return `${rest} ${tail}`
  }
  return null
}

// ---- 释义词性和例句词性（名词义配动词句、动词义配名词句），只报候选，要人看 ----
const IS_VERB = /(^|[ /])v\./
const IS_NOUN = /(^|[ /])n\./
const captionReviewPath = join(PROMPTS, 'primary-caption-review-v1.json')
const captionReviewRows = existsSync(captionReviewPath) ? JSON.parse(readFileSync(captionReviewPath, 'utf8')).rows : []
const captionReviewed = new Set(captionReviewRows.map((r) => `${r.senseId}|${r.file}`))
const captionMovedAway = new Set(captionReviewRows.filter((r) => r.action !== 'sentence').map((r) => `${r.senseId}|${r.file}`))
const posMismatch = (item) => {
  const info = posBySense.get(item.otterSenseId)
  const word = String(item.headword ?? '').toLowerCase()
  const hl = String(item.sentence?.highlight ?? '').toLowerCase()
  if (!info || !hl || word.includes(' ') || captionReviewed.has(`${item.otterSenseId}|${item.draw?.outputFile}`)) return null
  const english = String(item.sentence?.english ?? '')
  const at = english.toLowerCase().search(new RegExp(`\\b${hl.replace(/[^a-z ]/g, '.')}\\b`))
  const before = english.slice(0, Math.max(at, 0)).trim()
  if (IS_NOUN.test(info.pos) && !IS_VERB.test(info.pos) && info.siblings.some((p) => IS_VERB.test(p))) {
    if (/ed$/.test(hl) && !/ed$/.test(word)) return `名词义，句中是 ${hl}`
    if (/\b(I|you|we|they|he|she|to|can|could|will|would|must|should|please|not|may|did)$/i.test(before) && !/\b(go|goes|went|come|came|get|got|walk|walks|bike|give in|due|from \w+) to$/i.test(before)) return `名词义，前面是 ${before.split(' ').pop()}`
    if (hl === `${word}s` && /\b(head|he|she|it)$/i.test(before)) return '名词义，句中像三单动词'
  }
  if (IS_VERB.test(info.pos) && !IS_NOUN.test(info.pos) && info.siblings.some((p) => IS_NOUN.test(p)) && hl === word && /\b(an?|the|my|her|his|their|our|your|this|of|some|no)$/i.test(before)) return `动词义，前面是 ${before.split(' ').pop()}`
  return null
}

// ---- 逐批检查 ----
const batches = readdirSync(PROMPTS)
  .map((f) => /^batch-(\d{3})\.json$/.exec(f))
  .filter(Boolean)
  .map((m) => Number(m[1]))
  .filter((n) => n >= from && n <= to)
  .sort((a, b) => a - b)

const COLOURS = ['red', 'yellow', 'blue', 'green', 'pink', 'purple', 'orange', 'brown', 'grey', 'gray', 'golden']
const colourFillFile = join(PROMPTS, 'color-word-fills-v1.json')
const colourFillSenses = new Set(existsSync(colourFillFile) ? (JSON.parse(readFileSync(colourFillFile, 'utf8')).entries ?? []).map((e) => e.senseId) : [])
const NUMERIC_GLOSS = /平均|倍|百分|总数|十亿|百万|比率/
const SMALL_NUMBERS = new Set(('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty ' +
  'first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth').split(' '))
// 撤图口径（指导线程 12-21 PT）：withdrawn[].scope 缺省 'sense'（整个义项判 N）；'vocab-only'（词典和背词判 N，过生词 3000 词照旧显示
// vocabKeep 那张图，「过生词保图例外」）；'image'（只撤这一张坏图，义项照常）。
const SCOPES = new Set(['sense', 'vocab-only', 'image'])
const withdrawnScope = new Map()
const vocabKept = new Set()
const scopeProblems = []
for (const f of readdirSync(PROMPTS).filter((f) => /^batch-\d{3}\.json$/.test(f)).sort()) {
  for (const w of JSON.parse(readFileSync(join(PROMPTS, f), 'utf8')).withdrawn ?? []) {
    const scope = w.scope ?? 'sense'
    const where = `${f.slice(6, 9)}#${w.seq ?? w.batchIndex}`
    if (!SCOPES.has(scope)) scopeProblems.push({ w, where, detail: `scope ${scope} 不认识` })
    if (w.vocabKeep) vocabKept.add(w.otterSenseId)
    if (scope === 'image' || withdrawnScope.has(w.otterSenseId)) continue
    withdrawnScope.set(w.otterSenseId, { scope, where })
  }
}
for (const [senseId, w] of withdrawnScope) if (w.scope === 'vocab-only' && !vocabKept.has(senseId)) scopeProblems.push({ w: { otterSenseId: senseId }, where: w.where, detail: 'vocab-only 没有 vocabKeep' })
const allBatches = readdirSync(PROMPTS).map((f) => /^batch-(\d{3})\.json$/.exec(f)).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => a - b)
const problems = []
const sentenceOwners = new Map() // 规范化例句 → [{batch, item}]
const normSentence = (t) => (String(t).toLowerCase().replace(/['’‘]/g, '').match(/[a-z0-9]+/g) ?? []).join(' ')
const add = (level, rule, batch, item, detail) =>
  problems.push({
    level,
    rule,
    batch,
    seq: item.seq,
    senseId: item.otterSenseId,
    headword: item.headword,
    type: item.sentence?.type ?? null,
    english: item.sentence?.english ?? null,
    detail
  })

for (const n of batches) {
  const name = String(n).padStart(3, '0')
  const batch = JSON.parse(readFileSync(join(PROMPTS, `batch-${name}.json`), 'utf8'))
  for (const item of batch.items ?? []) {
    if (item.drawStatus && item.drawStatus !== 'draw') continue
    if (item.withdrawn) continue
    const mismatch = item.draw?.reviewed?.includes('pos-mismatch') ? null : posMismatch(item)
    if (mismatch) add('warn', 'pos-mismatch', n, item, mismatch)
    // 文件名带空格、斜杠、括号会落进子目录、登记时拷不到（030#7 hold (sb/sth) back）：短语用义项编号里的连字符写法。
    if (item.draw?.outputFile && !/^[\w.-]+\.svg$/.test(item.draw.outputFile)) add('error', 'bad-file-name', n, item, item.draw.outputFile)
    if (n >= CLUE_REQUIRED_FROM) {
      const clue = String(item.draw?.clue ?? '').trim()
      if (!clue) add('error', 'clue-missing', n, item, '')
      else if (!String(item.draw?.scene ?? '').toLowerCase().includes(clue.toLowerCase())) add('error', 'clue-not-in-scene', n, item, clue)
    }
    const smallNumber = /\bnum\b/i.test(item.pos ?? '') && SMALL_NUMBERS.has(String(item.headword ?? '').toLowerCase()) && !NUMERIC_GLOSS.test(item.sense ?? '')
    if ((/\bnum\b/i.test(item.pos ?? '') || NUMERIC_GLOSS.test(item.sense ?? '')) && !smallNumber) add('warn', 'numeric-sense', n, item, `${item.pos ?? ''} ${item.sense ?? ''}`)
    const isColourSense = colourFillSenses.has(item.otterSenseId) || COLOURS.includes(String(item.headword ?? '').toLowerCase())
    if (!isColourSense) {
      const text = `${item.draw?.scene ?? ''} ${item.draw?.clue ?? ''}`
      const hit = COLOURS.find((c) => new RegExp(`\\b${c}\\b`, 'i').test(text))
      if (hit) add('warn', 'colour-word', n, item, (text.match(new RegExp(`.{0,30}\\b${hit}\\b.{0,20}`, 'i')) ?? [hit])[0])
    }
    if (/声音|叹气声|敲击声|叫声|喊声|撞击声|隆隆声|响声|巨响|回响|响起|吹响|大声|噪音|吵闹|光线|日光|月光|阳光|闪着光|闪烁|照亮|发亮|变亮|亮光/.test(item.sense ?? '')) {
      const text = `${item.draw?.scene ?? ''} ${item.draw?.clue ?? ''}`
      if (!/cover|ears|turns?\b|turning|wince|startl|jump|looks? up|stares?|shadow|patch|pool of|outline/i.test(text)) add('warn', 'sound-light', n, item, item.sense)
    }
    {
      const text = `${item.draw?.scene ?? ''} ${item.draw?.clue ?? ''}`
      // 场景主语本身就是那个孩子（A child … / The toddler …）、family 作定语（family table / family photos）不算第二方
      const rest = [item.draw?.scene ?? '', item.draw?.clue ?? ''].map(stripOwnSubject).join(' ')
      const hit = rest.match(SECOND_PARTY)
      if (item.draw?.people === 'person' && hit && !OFF_FRAME.test(text)) add(n >= CLUE_REQUIRED_FROM ? 'error' : 'warn', 'second-party', n, item, `person 但写了「${hit[0]}」：${(text.match(new RegExp(`.{0,30}${hit[0]}.{0,20}`, 'i')) ?? [hit[0]])[0]}`)
      const reviewed = item.draw?.reviewed ?? []
      const persons = new Set([...String(item.draw?.clue ?? '').matchAll(PERSON_NOUNS)].map((m) => m[1].toLowerCase()))
      if (item.draw?.people === 'person' && persons.size > 1 && !reviewed.includes('second-person') && !(hit && n >= CLUE_REQUIRED_FROM)) add('warn', 'second-person', n, item, `person 但 clue 里有「${[...persons].join('、')}」`)
      const sentence = String(item.sentence?.english ?? '')
      const at = sentence.toLowerCase().indexOf(String(item.sentence?.highlight ?? '').toLowerCase())
      const before = at > 0 ? sentence.slice(0, at).split(/[,;:.!?–—]/).pop() : ''
      const negated = before.match(NEGATED) ?? before.match(ABSENT) ?? `${before}${item.sentence?.highlight ?? ''}`.match(SCARCE)
      if (item.sentence?.highlight && negated && !reviewed.includes('negated-highlight')) add('warn', 'negated-highlight', n, item, `高亮词前有「${negated[0]}」`)
      const quotes = (ch) => sentence.split(ch).length - 1
      if (quotes('“') !== quotes('”') || quotes('"') % 2) add('error', 'unbalanced-quote', n, item, sentence)
      const spoken = sentence.match(SPOKEN)
      if (spoken && spoken[0].toLowerCase().includes(String(item.sentence?.highlight ?? '-').toLowerCase()) && !/敢|猜|觉得|认为|意思是|口语/.test(item.sense ?? '') && !reviewed.includes('spoken-filler')) add('warn', 'spoken-filler', n, item, `口头语「${spoken[0]}」`)
      const about = `${item.sentence?.english ?? ''} ${item.sense ?? ''} ${item.draw?.scene ?? ''}`.replace(/\bgas (knob|stove|cooker|ring|burner|station|bottle|cylinder)s?\b/gi, '')
      if (INVISIBLE.test(about) && !VISIBLE_CARRIER.test(text)) add('warn', 'invisible-thing', n, item, (about.match(INVISIBLE) ?? [''])[0])
    }
    {
      const scene = String(item.draw?.scene ?? '')
      const where = !(item.draw?.reviewed ?? []).includes('real-map')
      if (where && REAL_EARTH.test(scene) && !SAFE_EARTH.test(scene)) add('error', 'real-map', n, item, `${(scene.match(REAL_EARTH) ?? [''])[0]}：要写明地球朝哪一面`)
      if (where && WORLD_MAP.test(scene)) add('error', 'real-map', n, item, `${(scene.match(WORLD_MAP) ?? [''])[0]}：不画世界地图和真实国家轮廓`)
      if (where && INVENTED_LAND.test(scene)) add('error', 'real-map', n, item, `${(scene.match(INVENTED_LAND) ?? [''])[0]}：不画成一整块陆地，改成公路、河谷或圆圆的小岛`)
      if (where && n >= INVENTED_MAP_FROM && /\bmaps?\b/i.test(scene) && !INVENTED_MAP.test(scene)) add('error', 'real-map', n, item, 'map：写明是虚构的，或只画街道、小路')
    }
    for (const field of ['scene', 'clue']) {
      const text = String(item.draw?.[field] ?? '').replace(/\b(no|nobody|not|never|without)\s+(one\s+)?point(s|ing|ed)?\b/gi, '')
      if (/\bpoint(s|ing|ed)?\b/i.test(text) && !/\b(boiling|freezing|melting|starting|turning|high|low|focal|vantage|view|match|bullet)\s+points?\b/i.test(text)) {
        add('warn', 'pointing', n, item, `${field}: ${(text.match(/.{0,30}\bpoint\w*.{0,20}/i) ?? [''])[0]}`)
      }
    }
    const en = String(item.sentence?.english ?? '').trim()
    if (en) {
      const key = normSentence(en)
      if (!sentenceOwners.has(key)) sentenceOwners.set(key, [])
      sentenceOwners.get(key).push({ batch: n, item })
    }
    const zh = String(item.sentence?.chinese ?? '').trim()
    if (!en) continue
    if (item.sentence?.exampleId && exampleText.has(item.sentence.exampleId)) {
      // 只比词序列：批次去掉了词典句里的（中文注释）、补了句末标点、修了空格和引号，这些不算漂移
      const norm = (t) => (t.replace(/[（(][^()（）]*[\u3400-\u9fff][^()（）]*[)）]/g, ' ').toLowerCase().replace(/['’‘]/g, '').match(/[a-z0-9]+/g) ?? []).join(' ')
      const dict = norm(exampleText.get(item.sentence.exampleId))
      if (!dict.includes(norm(en))) add('error', 'exam-drift', n, item, exampleText.get(item.sentence.exampleId).slice(0, 160))
    }
    if (!/[\u3400-\u9fff]/.test(zh)) add('error', 'zh-missing', n, item, zh)
    if (!/[.!?](["'”’)\]]*)$/.test(en)) add('error', 'no-final-punct', n, item, en.slice(-12))
    const first = /[A-Za-z0-9]/.exec(en)
    if (first && /[a-z]/.test(first[0])) add('error', 'lowercase-start', n, item, en.slice(0, 20))
    if (/\s-\s/.test(en) || /\w-\s+[A-Za-z]/.test(en) || /[A-Za-z]\s+-\w/.test(en)) add('warn', 'spaced-hyphen', n, item, (en.match(/.{0,12}\s-|-\s.{0,12}/) ?? [''])[0])
    const tokens = en.replace(/[’‘]/g, "'").match(/[A-Za-z]+(?:'[A-Za-z]+)?/g) ?? []
    tokens.forEach((raw, index) => {
      const w = raw.toLowerCase().replace(/'(s|t|re|ve|ll|d|m)$/, (m) => (m === "'t" ? m : ''))
      if (/^[A-Z]/.test(raw) && index > 0) return // 句中大写多为专名
      const bare = w.replace(/'.*$/, '')
      if (!bare || knownInflected(bare) || knownInflected(w)) return
      const glued = splitGlued(bare)
      if (glued) add('error', 'glued-word', n, item, `${raw} → ${glued}?`)
      else {
        // 两段都是已知实词的只给提示（snowman 是复合词，carspreading 是粘连，人工分）
        let hint = ''
        for (let i = 3; i <= bare.length - 3 && !hint; i += 1) if (strong.has(bare.slice(0, i)) && knownInflected(bare.slice(i))) hint = ` (${bare.slice(0, i)}+${bare.slice(i)}?)`
        add('warn', 'unknown-word', n, item, raw + hint)
      }
    })
  }
}

for (const n of allBatches) {
  for (const item of JSON.parse(readFileSync(join(PROMPTS, `batch-${String(n).padStart(3, '0')}.json`), 'utf8')).items ?? []) {
    const w = withdrawnScope.get(item.otterSenseId)
    if (!w) continue
    add('error', 'withdrawn-sense-drawn', n, item, `已在 ${w.where} 整个撤图（${w.scope}）`)
  }
}
// 轮换批次写完后，补画批次又给同一义项画了主图时，两边互相看不见：在这里对一遍。
const latePrimary = new Map()
for (const pass of ['primary', 'rotation']) {
  for (const n of allBatches) {
    if (pass === 'rotation' && (n < from || n > to)) continue
    for (const item of JSON.parse(readFileSync(join(PROMPTS, `batch-${String(n).padStart(3, '0')}.json`), 'utf8')).items ?? []) {
      if (item.drawStatus !== 'draw') continue
      if (pass === 'primary') {
        if (item.slot !== 'rotation' && n >= 28) latePrimary.set(item.otterSenseId, { n, item })
        continue
      }
      const primary = item.slot === 'rotation' ? latePrimary.get(item.otterSenseId) : null
      if (!primary || primary.n === n || captionMovedAway.has(`${item.otterSenseId}|${item.draw?.outputFile}`)) continue
      const where = `主图 ${String(primary.n).padStart(3, '0')}#${primary.item.seq}「${primary.item.sentence?.english}」`
      if (item.promotesToPrimary) add('error', 'late-primary-promote', n, item, where)
      if (item.draw?.sceneCategory === primary.item.draw?.sceneCategory) add('error', 'late-primary-scene', n, item, `${where} 同为 ${item.draw.sceneCategory}`)
    }
  }
}
for (const p of scopeProblems) problems.push({ level: 'error', rule: 'withdrawn-scope', batch: Number(p.where.slice(0, 3)), seq: p.w.seq ?? null, senseId: p.w.otterSenseId, headword: p.w.headword ?? null, type: null, english: null, detail: p.detail })

for (const owners of sentenceOwners.values()) {
  const senses = new Set(owners.map((o) => o.item.otterSenseId))
  if (senses.size < 2) continue
  const level = owners.some((o) => o.batch >= CLUE_REQUIRED_FROM) ? 'error' : 'warn'
  const where = owners.map((o) => `${String(o.batch).padStart(3, '0')}#${o.item.seq} ${o.item.otterSenseId}`).join(' / ')
  for (const o of owners) add(level, 'duplicate-sentence', o.batch, o.item, where)
}

const summary = {}
for (const p of problems) {
  const key = `${p.level}:${p.rule}`
  summary[key] ??= {}
  summary[key][p.batch] = (summary[key][p.batch] ?? 0) + 1
}
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ from, to, batches, summary, problems }, null, 2) + '\n')
const errors = problems.filter((p) => p.level === 'error')
if (!quiet) {
  for (const [key, perBatch] of Object.entries(summary)) {
    const total = Object.values(perBatch).reduce((a, b) => a + b, 0)
    console.log(`${key} ${total}  ${Object.entries(perBatch).map(([b, c]) => `${String(b).padStart(3, '0')}:${c}`).join(' ')}`)
  }
  for (const p of errors.slice(0, 40)) console.log(`  ${String(p.batch).padStart(3, '0')}#${p.seq} ${p.rule} ${p.headword} | ${p.detail} | ${p.english}`)
  if (errors.length > 40) console.log(`  … 另 ${errors.length - 40} 条错误（--json 看全部）`)
}
console.log(`verify-image-batches: ${batches.length} 批，错误 ${errors.length}，警告 ${problems.length - errors.length}`)
if (!existsSync(PROMPTS)) process.exit(2)
process.exit(errors.length ? 1 : 0)
