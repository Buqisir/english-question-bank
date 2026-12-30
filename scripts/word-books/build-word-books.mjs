#!/usr/bin/env node
// 獭獭背词词书目录与卡片内容（A1）。构建期脚本：读仓库里的 3000 词资料和獭獭词条快照，
// 写出 data/vocabulary/word-books/ 下的静态文件。运行时只读这些文件，不调模型。
//
//   node scripts/word-books/build-word-books.mjs           生成
//   node scripts/word-books/build-word-books.mjs --check   只核对已提交的文件是否和重新生成的一致
//   node scripts/word-books/build-word-books.mjs --rules   快速核对例句判定、对照表和出卡规则（日常检查用）
//   node scripts/word-books/build-word-books.mjs --queue <file>   导出规则拿不准、复核表里也没有的教学义项
//
// 一个义项一张卡：卡的键与复习分支 server/word-review/runtime.mjs 的 siblingKey 同口径，
// 即 `sense:${entryId}#${senseId}`（senseId 是完整编号，形如 w:approach#s1）。

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { ROOT, readJson, loadOtterEntries, buildHeadwordIndex, loadGaokao, matchOtterEntry } from './sources.mjs'
import { rankSenses, confident, normalizePos, sourcePosSet, substringOnlyMatch, splitGloss } from './align-lib.mjs'
import { shortGloss } from '../../shared/word-books/shortGloss.mjs'
import { pronunciationsFor } from '../../shared/paper-dictionary/pronunciations.mjs'
import { recordingReads } from './recording-reading.mjs'
import { pickDistractors } from './distractors.mjs'
import { PRIMARY_FILE, ownerPrimaries, settledPrimaries } from './primary-cards.mjs'

const VERSION = 'word-books-v1'
const OUT = new URL('data/vocabulary/word-books/', ROOT)
const args = process.argv.slice(2)
const CHECK = args.includes('--check')
const QUEUE = args.includes('--queue') ? args[args.indexOf('--queue') + 1] : null

export function cardKey(entryId, senseId) {
  return `sense:${entryId}#${senseId}`
}

const BOOKS = [
  {
    bookId: 'gaokao-core',
    title: '高中课标词（必修 + 选修）',
    description: '课标 3000 词里高中阶段新增的必修、选修词，按 EQB 收录的高考真题里出现的次数从多到少排。',
    kind: 'main',
    tags: ['required', 'elective'],
  },
  {
    bookId: 'junior-screen',
    title: '初中词查漏',
    description: '课标 3000 词里初中已学的词。默认不背，先分频段抽查，只把不认识的词放进学习。',
    kind: 'screen',
    tags: ['initial'],
    screenBands: 5,
    screenSamplePerBand: 12,
  },
]

// ---------- 读资料 ----------
const otter = loadOtterEntries()
const index = buildHeadwordIndex(otter)
const gaokao = loadGaokao()
const moves = readJson('server/paper-dictionary/otter-data/sense-moves.json').moves
const review = readJson('data/vocabulary/word-books/sense-alignment-review-v1.json')
const reviewByKey = new Map(review.rows.map((row) => [`${row.gaokaoEntryId}|${row.teachingSense}`, row]))
// 例句逐句判定的义项（BUB-566）；Owner 批过的新写句和避开宗教、暴力而不上卡的句子另存一份。
const judgedExamples = new Map(readJson('data/vocabulary/word-books/teaching-example-senses-v1.json').rows.map((row) => [row.id, row]))
const teachingPlan = readJson('data/vocabulary/word-books/teaching-examples-v1.json')
const formIpa = readJson('scripts/word-books/form-ipa.json')
const SHOWN_STATUS = new Set(['approved', 'new-owner-approved'])
// 教学义项没在真题里出现过时，模拟卷里出现几次以上才出卡（内容线程 12-22 定）。
const TAUGHT_MOCK_MIN = 5
// 词图读义项资产表（BUB-519，词典和背词共用）：先跑 node scripts/sense-assets/build-sense-assets.mjs。
// 第一批图按 fromWord（3000 词条目）取；重画批次的图 wordBooks=true（词书线程登记过）才取。
const senseAssets = readJson('server/paper-dictionary/otter-data/sense-assets-v2.json')
const imageOfWord = new Map()
const formOfSense = new Map()
for (const row of senseAssets.rows) {
  if (row.form) formOfSense.set(row.senseId, row.form)
  for (const image of [row.image ? { ...row.image, caption: row.caption } : null, ...(row.otherImages || [])]) {
    if (!image?.wordBooks || !image.fromWord) continue
    if (image.ownerNoImage) continue
    if (!imageOfWord.has(image.fromWord)) imageOfWord.set(image.fromWord, { senseId: row.senseId, image })
  }
}
// 重画批次的图（第 001/002 批…，词书线程登记过 wordBooks=true）直接按义项挂卡，优先于第一批图；
// Owner 定不配图的义项（noImage）卡上不放图，也不借图。
const batchImageOfSense = new Map()
const noImageSenses = new Set()
for (const row of senseAssets.rows) {
  if (row.noImage) noImageSenses.add(row.senseId)
  const image = row.image
  if (!image || image.fromWord || !image.wordBooks || !image.display) continue
  // 借同概念组的图（conceptFrom）：同一词条的另一个义项画了这张图时不借，同一本书里同一个词不出两次同一张图。
  if (image.conceptFrom && image.conceptFrom.split('#')[0] === row.senseId.split('#')[0]) continue
  const caption = row.caption
  batchImageOfSense.set(row.senseId, {
    senseId: row.senseId,
    teachingSense: null,
    file: image.file,
    set: image.set,
    mode: image.mode,
    alt: image.alt,
    width: image.width,
    height: image.height,
    boundExample: image.mode === 'sentence-scene' && caption
      ? { exampleId: caption.exampleId || null, english: caption.english, chinese: caption.chinese, highlight: caption.highlight, source: caption.source }
      : null,
    qaStatus: image.qaStatus,
    display: image.display,
    displayReason: image.displayReason,
    review: image.review,
    batch: image.batch,
    ...(image.library?.weak ? { weak: true } : {}),
    ...(image.conceptFrom ? { conceptFrom: image.conceptFrom } : {}),
    // 一义多图（资产表第二版，BUB-545）：轮换图跟主图同挂这张卡，背词按复习次数轮换、看图选词用（BUB-405）。
    ...(row.rotation?.length ? {
      rotation: row.rotation.map((extra) => ({
        file: extra.file, set: extra.set, mode: extra.mode, alt: extra.alt, width: extra.width, height: extra.height,
        people: extra.people, scene: extra.scene, batch: extra.batch,
        boundExample: { exampleId: extra.caption.exampleId || null, english: extra.caption.english, chinese: extra.caption.chinese, highlight: extra.caption.highlight, source: extra.caption.source },
      })),
    } : {}),
  })
}
// Owner 改教常用义项的词（第 002 批 replacedSense，12-15 PT）：主卡换成新义项，不再按真题次数选。
const primaryOverride = ownerPrimaries()
const audio = {}
const audioBase = {}
for (const accent of ['american', 'british']) {
  const manifest = readJson(`server/vocabulary-data/gaokao-frequency-full-${accent}-audio-manifest-v1.json`)
  if (manifest.status !== 'owner_approved') throw new Error(`${accent} audio manifest is not owner approved`)
  audio[accent] = new Map(manifest.entries.map((e) => [e.entryId, { file: e.path, text: e.text }]))
  audioBase[accent === 'american' ? 'us' : 'uk'] = manifest.publicBasePath
}

const senseById = new Map()
for (const entry of otter.values()) for (const sense of entry.senses) senseById.set(sense.senseId, { entry, sense })

// 义项被撤下改挂别处时跟过去；撤下且无去处的视为没有。
function resolveMove(senseId) {
  let id = senseId
  for (let i = 0; i < 5 && id && Object.prototype.hasOwnProperty.call(moves, id); i += 1) id = moves[id]
  return id && senseById.has(id) ? id : null
}

// ---------- 1. 例句的义项、教学义项对齐 ----------
const exampleSense = new Map()
const unjudged = []
for (const g of gaokao) {
  for (const example of g.reviewed.examples) {
    const id = `${g.entryId}:${example.candidateId}`
    const row = judgedExamples.get(id)
    if (!row || row.english !== example.english) { unjudged.push(`${id} ${example.english}`); continue }
    if (row.senseId && !senseById.has(row.senseId) && !Object.prototype.hasOwnProperty.call(moves, row.senseId)) throw new Error(`teaching-example-senses-v1: ${id} 的 ${row.senseId} 不存在`)
    exampleSense.set(id, resolveMove(row.senseId))
  }
}
if (unjudged.length) throw new Error(`${unjudged.length} 条教学例句没有判过义项（或句子改过没重判），补进 teaching-example-senses-v1.json：\n${unjudged.slice(0, 20).join('\n')}`)
if (judgedExamples.size !== exampleSense.size) throw new Error('teaching-example-senses-v1.json 里有教学例句表里已经没有的句子')

// 字面规则只是候选：词性和源表对不上，或多数例句判到别的义项，都不自动定，送复核表。
// 复核口径（内容线程 12-22 定）：对照表记「教学词表教哪个意思」，例句选偏了该挪例句。原义项词性、意思都对得上的不改；
// 词性不对或意思明显不对的才改；两边都说得通的照例句多数。
function ruleAgrees(g, teachingSense, top) {
  const allowed = sourcePosSet(g.partOfSpeech)
  const own = String(top.pos || '').split('/').map(normalizePos).filter(Boolean)
  if (allowed.size && own.length && !own.some((pos) => allowed.has(pos))) return false
  const senses = g.reviewed.examples.filter((x) => x.teachingSense === teachingSense).map((x) => exampleSense.get(`${g.entryId}:${x.candidateId}`))
  const elsewhere = new Map()
  for (const id of senses) if (id && id !== top.senseId) elsewhere.set(id, (elsewhere.get(id) || 0) + 1)
  return ![...elsewhere.values()].some((n) => n * 2 > senses.length)
}

const alignment = []
const pending = []
const words = []
for (const g of gaokao) {
  const entry = matchOtterEntry(g, index)
  const reviewed = g.reviewed
  const word = { g, entry, teaching: [] }
  words.push(word)
  for (const teachingSense of reviewed.teachingSenses) {
    const row = { gaokaoEntryId: g.entryId, headword: g.headword, teachingSense, entryId: entry?.entryId || null, senseId: null, method: 'none', score: null }
    if (!entry) {
      row.method = 'no-entry'
    } else {
      const live = entry.senses.filter((s) => !Object.prototype.hasOwnProperty.call(moves, s.senseId))
      const decided = reviewByKey.get(`${g.entryId}|${teachingSense}`)
      const ranked = rankSenses(teachingSense, live, { sourcePos: sourcePosSet(g.partOfSpeech) })
      if (decided) {
        row.method = 'review'
        if (decided.pick) row.senseId = decided.pick.includes('#') ? decided.pick : `${entry.entryId}#${decided.pick}`
        if (decided.note) row.note = decided.note
      } else if (live.length === 1) {
        row.method = 'single-sense'
        row.senseId = live[0].senseId
      } else if (confident(ranked) && !substringOnlyMatch(teachingSense, ranked[0].gloss) && ruleAgrees(g, teachingSense, ranked[0])) {
        row.method = 'rule'
        row.senseId = ranked[0].senseId
        row.score = ranked[0].score
      } else {
        row.method = 'pending'
        pending.push({ id: g.entryId, t: teachingSense, ex: reviewed.examples.find((x) => x.teachingSense === teachingSense)?.english, c: ranked.slice(0, 6) })
      }
      if (row.senseId) {
        const moved = resolveMove(row.senseId)
        if (moved !== row.senseId) row.movedFrom = row.senseId
        row.senseId = moved
      }
    }
    alignment.push(row)
    word.teaching.push(row)
  }
}

if (QUEUE) {
  writeFileSync(QUEUE, JSON.stringify(pending, null, 1))
  console.log(`pending ${pending.length} → ${QUEUE}`)
  process.exit(0)
}
if (pending.length) throw new Error(`${pending.length} 条教学义项还没对齐，先用 --queue 导出、判完写进 sense-alignment-review-v1.json`)

// ---------- 2. 每个词的卡 ----------
const gaokaoCount = (sense) => sense.counts?.gaokao || 0
const mockCount = (sense) => sense.counts?.mock || 0

const isFormOf = (base, own) => Boolean(own) && base.forms.some(({ form }) => form === own.headword)

function wordCandidates(word) {
  const { entry, teaching } = word
  const byId = new Map()
  const aligned = new Set(teaching.map((row) => row.senseId).filter(Boolean))
  const add = (senseId) => {
    if (!senseId || byId.has(senseId)) return
    const hit = senseById.get(senseId)
    if (hit) byId.set(senseId, hit)
  }
  for (const sense of entry.senses) if (!Object.prototype.hasOwnProperty.call(moves, sense.senseId)) add(sense.senseId)
  for (const id of aligned) {
    add(id)
    // 教学义项落在短语词条（refer → refer to）时，短语词条里真题考过的义项也算这个词的。
    const hit = senseById.get(id)
    if (hit && hit.entry.entryId !== entry.entryId) {
      for (const sense of hit.entry.senses) if (gaokaoCount(sense) > 0 && !Object.prototype.hasOwnProperty.call(moves, sense.senseId)) add(sense.senseId)
    }
  }
  // 从这个词搬到它的变形自己的词条的义项（paint 的「画作」→ painting），出过卡的还算这个词的，卡跟过去。
  for (const [from, to] of Object.entries(moves)) {
    if (to && from.startsWith(`${entry.entryId}#`) && hadCard.has(resolveMove(from)) && isFormOf(entry, senseById.get(resolveMove(from))?.entry)) add(resolveMove(from))
  }
  return { list: [...byId.values()], aligned }
}

// 上一次生成的卡（出卡规则第 4 条「已经出过的卡」）。学生背过的卡不因为次数少就消失；重跑结果不变。
const CARDS_FILE = 'data/vocabulary/word-books/cards-v1.json'
const hadCard = new Set(existsSync(new URL(CARDS_FILE, ROOT)) ? readJson(CARDS_FILE).cards.map((card) => resolveMove(card.senseId)).filter(Boolean) : [])
const cards = new Map()
const examplesBySense = new Map()
const hiddenExamples = new Set(teachingPlan.hidden.map((row) => row.id))
const pushExample = (senseId, { id, english, chinese, highlight }) => {
  const list = examplesBySense.get(senseId) || []
  if (!list.some((x) => x.english === english)) list.push({ id, english, chinese, highlight })
  examplesBySense.set(senseId, list)
}
for (const { senseId, example } of teachingPlan.added) {
  const to = resolveMove(senseId)
  if (!to) throw new Error(`teaching-examples-v1: added 的 ${senseId} 不是在用的义项`)
  if (SHOWN_STATUS.has(example.status)) pushExample(to, example)
}
for (const { g } of words) {
  for (const example of g.reviewed.examples) {
    const id = `${g.entryId}:${example.candidateId}`
    if (exampleSense.get(id) && !hiddenExamples.has(id)) pushExample(exampleSense.get(id), { ...example, id })
  }
}

// 音标取词典里这个义项的读音（BUB-781）；分词形容词的卡（rewarding）词头不是词条词头，读音登记在 form-ipa.json。
function readingOf(entry, sense) {
  if (formOfSense.has(sense.senseId)) {
    const form = formOfSense.get(sense.senseId)
    if (!formIpa[form]) throw new Error(`form-ipa.json 缺 ${form} 的音标（${sense.senseId} 的卡片词头）`)
    return { ipa: formIpa[form], form: true }
  }
  return pronunciationsFor(entry, [sense.senseId])[0] ?? { ipa: entry.ipa ?? null }
}

// 拆音节是人核过的，拆的是词条词头：rewarding 这类词形卡不带。
function syllablesFor(word, cardEntry, reading) {
  const reviewed = word.g.reviewed
  if (reading.form || cardEntry.entryId !== word.entry.entryId || !reviewed?.phonetics?.american) return null
  const parts = (accent) => reviewed.pronunciationParts?.[accent]?.map((part) => part.spelling).join(' ') || null
  return { us: parts('american'), uk: parts('british') }
}

function phoneticsFor(word, entry, sense) {
  const reading = readingOf(entry, sense)
  const { ipa } = reading
  return { us: ipa?.us || null, uk: ipa?.uk || null, syllables: syllablesFor(word, entry, reading), source: ipa?.us ? 'otter' : null }
}

function audioFor(word, cardEntry, sense) {
  if (cardEntry.entryId !== word.entry.entryId) return null
  const reading = readingOf(cardEntry, sense)
  // 录音念的是词条词头；卡片词头是 rewarding 时不给。
  if (reading.form) return null
  const accents = []
  let file = null
  for (const accent of ['american', 'british']) {
    const hit = audio[accent].get(word.g.entryId)
    const side = accent === 'american' ? 'us' : 'uk'
    // 一条收了几种写法（toward(s)）时录音只念其中一个；念的不是词条词头就不给。
    if (!hit || hit.text.toLowerCase().replace(/\s+/g, '') !== cardEntry.headword.toLowerCase().replace(/\s+/g, '')) continue
    // 每个词只录了一种读音：念的是另一个意思的读音（import 名词）时不给这种口音。
    if (!recordingReads(cardEntry, reading, word.g.reviewed?.phonetics?.[accent], side)) continue
    accents.push(side)
    file = hit.file
  }
  // 路径 = catalog.audio.basePath[口音] + '/' + file；两种口音文件名相同。
  return file ? { file, accents } : null
}

// 词图只跟它画的那个义项走。
function imageFor(word) {
  const hit = imageOfWord.get(word.g.entryId)
  if (!hit) return null
  const { image, senseId } = hit
  const bound = image.mode === 'sentence-scene' && image.caption?.source === 'bound-example'
    ? { exampleId: image.caption.exampleId, english: image.caption.english, chinese: image.caption.chinese, highlight: image.caption.highlight }
    : null
  return {
    senseId,
    teachingSense: image.teachingSense,
    file: image.file,
    set: image.set,
    mode: image.mode,
    alt: image.alt,
    width: image.width,
    height: image.height,
    boundExample: bound,
    qaStatus: image.qaStatus,
    display: image.display,
    displayReason: image.displayReason,
    review: image.review,
  }
}

// 同一个意思换了词性（design 设计 n./v.、plastic 塑料/塑料制的）时，图可以借给另一张卡。
// 条件：同词条、词性不同、图画的那个意思（教学义）和卡的释义有一段去掉「的/地/制的/性」后缀后完全相同。
// 比教学义而不是词典整条释义：abuse 的图画「滥用」，词典那条是「虐待；辱骂；滥用」，不能借给 n.「虐待」。type 打字/类型这种不借。
const GLOSS_SUFFIX = /(制的|性的|的|地|性)$/
function sameMeaningOtherPos(a, b) {
  if (a.entryId !== b.entryId || a.senseId === b.senseId) return false
  if (String(a.pos || '') === String(b.pos || '')) return false
  const left = splitGloss(a.gloss).map((x) => x.replace(GLOSS_SUFFIX, '')).filter((x) => x.length >= 2)
  const right = new Set(splitGloss(b.gloss).map((x) => x.replace(GLOSS_SUFFIX, '')).filter((x) => x.length >= 2))
  return left.some((x) => right.has(x))
}

// 主卡不自动换（内容线程 2026-12-26 定）：换掉的那张会从学过它的学生的词书里消失，新的又当新词出。定下来的主卡、要换的和理由都在 primary-cards-v1.json。
const primaryCards = readJson(PRIMARY_FILE)
const settledPrimary = settledPrimaries(primaryCards, resolveMove)
const newPrimaries = new Map()

const wordItems = new Map()
for (const word of words) {
  if (!word.entry) continue
  const { list, aligned } = wordCandidates(word)
  const forced = primaryOverride.get(word.g.entryId)
  const rankKey = ({ sense }) => [sense.senseId === forced ? 1 : 0, gaokaoCount(sense), mockCount(sense), aligned.has(sense.senseId) ? 1 : 0, sense.folded ? 0 : 1]
  const sorted = [...list].sort((a, b) => {
    const ka = rankKey(a)
    const kb = rankKey(b)
    for (let i = 0; i < ka.length; i += 1) if (ka[i] !== kb[i]) return kb[i] - ka[i]
    return 0
  })
  // 出卡规则（内容线程 12-22 定，每次生成重算，不留名单）：
  // 1 真题出现过的义项；2 教学词表教、模拟卷 5 次以上的义项；
  // 3 每个词一张主卡：定过的不换（primary-cards-v1.json），新收的词先看真题次数，再看模拟次数；所有义项都不到 5 次时，优先有教学例句的教学义（Owner 指定的主卡不变）；
  // 4 已经出过的卡，模拟 5 次以上，或是教学义而且还有判对的教学例句，就留着。
  const id = (item) => item.sense.senseId
  const taughtWithExample = (item) => aligned.has(id(item)) && examplesBySense.get(id(item))?.length > 0
  const rare = !gaokaoCount(sorted[0].sense) && mockCount(sorted[0].sense) < TAUGHT_MOCK_MIN
  const settled = sorted.find((item) => id(item) === settledPrimary.get(word.g.entryId))
  if (!settled && settledPrimary.has(word.g.entryId) && id(sorted[0]) !== forced) throw new Error(`${word.g.headword} 的主卡 ${settledPrimary.get(word.g.entryId)} 不在了，也没有去处：在 ${PRIMARY_FILE} 的 changes 里写明换成哪一条`)
  const primary = id(sorted[0]) === forced ? sorted[0] : settled || (rare && sorted.find(taughtWithExample)) || sorted[0]
  if (!settledPrimary.has(word.g.entryId)) newPrimaries.set(word.g.entryId, id(primary))
  const earns = (item) => gaokaoCount(item.sense) > 0
    || (mockCount(item.sense) >= TAUGHT_MOCK_MIN && (aligned.has(id(item)) || hadCard.has(id(item))))
    || (hadCard.has(id(item)) && taughtWithExample(item))
  const chosen = [primary, ...sorted.filter((item) => item !== primary && earns(item))]
  const image = imageFor(word)
  const keys = []
  chosen.forEach((item, i) => {
    const key = cardKey(item.entry.entryId, item.sense.senseId)
    keys.push(key)
    const existing = cards.get(key)
    if (existing) {
      existing.words.push(word.g.entryId)
      return
    }
    const teachingRow = word.teaching.find((row) => row.senseId === item.sense.senseId)
    cards.set(key, {
      key,
      entryId: item.entry.entryId,
      senseId: item.sense.senseId,
      headword: item.entry.headword,
      // 分词形容词义（interest 的「感兴趣的」）卡片词头显示真题里实际的词形（interested），见义项资产表 form。
      ...(formOfSense.has(item.sense.senseId) ? { headwordForm: formOfSense.get(item.sense.senseId) } : {}),
      pos: item.sense.pos || null,
      gloss: item.sense.glossZh,
      glossShort: shortGloss(item.sense.glossZh),
      teachingGloss: teachingRow?.teachingSense || null,
      counts: { gaokao: gaokaoCount(item.sense), mock: mockCount(item.sense) },
      examExamples: (item.sense.examples || []).filter((x) => x.tier === 'gaokao').length,
      mockExamples: (item.sense.examples || []).filter((x) => x.tier === 'mock').length,
      teachingExamples: examplesBySense.get(item.sense.senseId) || [],
      phonetics: phoneticsFor(word, item.entry, item.sense),
      audio: audioFor(word, item.entry, item.sense),
      image: noImageSenses.has(item.sense.senseId) ? null
        : batchImageOfSense.get(item.sense.senseId) || (image && image.senseId === item.sense.senseId ? image : null),
      words: [word.g.entryId],
      _primaryOf: i === 0 ? word.g.entryId : null,
    })
  })
  if (image) {
    const drawn = senseById.get(image.senseId)
    if (drawn) {
      const from = { entryId: drawn.entry.entryId, senseId: image.senseId, pos: drawn.sense.pos, gloss: image.teachingSense }
      for (const key of keys) {
        const card = cards.get(key)
        // 分词形容词义的卡要画「感兴趣的人」这类画面，不借原形词的图。
        if (card.image || card.headwordForm || noImageSenses.has(card.senseId) || !sameMeaningOtherPos(from, card)) continue
        card.image = { ...image, borrowedFrom: image.senseId }
      }
    }
  }
  wordItems.set(word.g.entryId, {
    word,
    primaryKey: keys[0],
    keys,
    image,
    imageSenseIsPrimary: image ? image.senseId === primary.sense.senseId : null,
  })
}

// 每张卡至少有一句例句可出。词条里收了次数、快照里没存句子的（w:hope#s4 这类），运行时仍能从索引取到，记进 report。
const noStoredExample = [...cards.values()].filter((card) => !card.teachingExamples.length && !card.examExamples && !card.mockExamples)
const bare = noStoredExample.filter((card) => !card.counts.gaokao && !card.counts.mock)
if (bare.length) throw new Error(`${bare.length} 张卡一句例句都没有：${bare.map((card) => card.senseId).join('、')}`)

// --rules：只核对例句判定、对照表和出卡规则（不算干扰项，2 秒跑完），进日常检查；整套核对用 --check。
if (args.includes('--rules')) {
  const committedCards = readJson('data/vocabulary/word-books/cards-v1.json').cards
  const committedRows = readJson('data/vocabulary/word-books/sense-alignment-v1.json').rows
  const examplesOf = (card) => card.teachingExamples.map((x) => x.english)
  const now = new Map([...cards.values()].map((card) => [card.key, JSON.stringify([card.gloss, card.counts, examplesOf(card)])]))
  const stale = committedCards.filter((card) => now.get(card.key) !== JSON.stringify([card.gloss, card.counts, examplesOf(card)])).map((card) => card.key)
  const missing = [...now.keys()].filter((key) => !committedCards.some((card) => card.key === key))
  if (stale.length || missing.length) throw new Error(`背词卡和规则重算的不一致，重跑 build-word-books：${[...stale, ...missing].slice(0, 10).join('、')}`)
  if (JSON.stringify(committedRows) !== JSON.stringify(alignment)) throw new Error('sense-alignment-v1.json 过期，重跑 build-word-books')
  console.log(`word-books rules ok：${exampleSense.size} 句例句都判过，${cards.size} 张卡`)
  process.exit(0)
}

// ---------- 3. 干扰项 ----------
// 候选池：3000 词各自的主义项。同频段是按高中书和初中书各自的排序分五段。
const pool = []
for (const [gaokaoEntryId, item] of wordItems) {
  const card = cards.get(item.primaryKey)
  pool.push({ gaokaoEntryId, headword: card.headword, entryId: card.entryId, senseId: card.senseId, pos: card.pos, gloss: card.gloss, band: 0 })
}

// ---------- 4. 词书顺序 ----------
// 按本书里这个词各张卡的义项真题次数之和排，不用词条的词形次数（found 76 次其实是 find 的过去式）。
const senseCounts = (item) => {
  let gaokao = 0
  let mock = 0
  for (const key of item.keys) {
    const c = cards.get(key).counts
    gaokao += c.gaokao
    mock += c.mock
  }
  return { gaokao, mock }
}
const wordOrderKey = (item) => {
  const c = senseCounts(item)
  return [c.gaokao, c.mock, -item.word.g.frequencyRank]
}
const books = []
for (const def of BOOKS) {
  const members = [...wordItems.values()].filter((item) => def.tags.includes(item.word.g.curriculumTag))
  members.sort((a, b) => {
    const ka = wordOrderKey(a)
    const kb = wordOrderKey(b)
    for (let i = 0; i < ka.length; i += 1) if (ka[i] !== kb[i]) return kb[i] - ka[i]
    return 0
  })
  const bands = def.screenBands || 5
  const items = members.map((item, i) => {
    const band = Math.floor((i * bands) / members.length) + 1
    const poolRow = pool.find((p) => p.gaokaoEntryId === item.word.g.entryId)
    poolRow.band = `${def.bookId}:${band}`
    return {
      order: i + 1,
      gaokaoEntryId: item.word.g.entryId,
      headword: item.word.g.headword,
      entryId: item.word.entry.entryId,
      curriculumTag: item.word.g.curriculumTag,
      counts: senseCounts(item),
      formCounts: { gaokao: item.word.entry.counts?.gaokao || 0, mock: item.word.entry.counts?.mock || 0 },
      band,
      cards: item.keys,
    }
  })
  if (def.kind === 'screen') {
    // 查漏抽样：每个频段等距取 N 个，固定下来，所有学生抽到的一样，结果可比。
    for (let band = 1; band <= bands; band += 1) {
      const inBand = items.filter((x) => x.band === band)
      const step = inBand.length / def.screenSamplePerBand
      for (let k = 0; k < def.screenSamplePerBand; k += 1) inBand[Math.floor(k * step + step / 2)].screenSample = true
    }
  }
  books.push({ def, items })
}

for (const card of cards.values()) {
  const poolRow = pool.find((p) => p.senseId === card.senseId)
  const band = poolRow?.band || pool.find((p) => card.words.includes(p.gaokaoEntryId))?.band || 0
  const entry = otter.get(card.entryId)
  const siblingGlosses = entry.senses.filter((s) => s.senseId !== card.senseId).map((s) => s.glossZh)
  card.distractors = pickDistractors({ ...card, band, siblingGlosses }, pool)
}

// ---------- 5. 写文件 ----------
function stableCard(card) {
  const { _primaryOf, ...rest } = card
  return rest
}

function writeLines(path, head, key, rows) {
  // 一行一条，改动时 diff 好读。
  const lines = rows.map((row) => JSON.stringify(row))
  const text = `${JSON.stringify(head, null, 1).replace(/\n}$/, '')},\n "${key}": [\n${lines.join(',\n')}\n ]\n}\n`
  return [path, text]
}

const outputs = []
const sortedCards = [...cards.values()].sort((a, b) => a.key.localeCompare(b.key)).map(stableCard)
outputs.push(writeLines('cards-v1.json', {
  schemaVersion: 'word-book-cards-v1',
  version: VERSION,
  note: '一个义项一张卡，跨词书共用。key 与复习分支 siblingKey 同口径。teachingExamples 是 3000 词已审例句；卡上例句按教学例句、真题例句、模拟卷例句的顺序取，后两种由运行时按 senseId 从獭獭词典取（出处和可见范围跟词条页一样），examExamples、mockExamples 是词条里现有的句数。image.display 为 false 的图不给学生看。distractors 是预制的两个干扰项（形近词的意思），运行时不调模型。',
}, 'cards', sortedCards))
for (const { def, items } of books) {
  outputs.push(writeLines(`books/${def.bookId}-v1.json`, {
    schemaVersion: 'word-book-v1',
    version: VERSION,
    bookId: def.bookId,
    title: def.title,
    description: def.description,
    kind: def.kind,
    order: 'sum of this word\'s card senses counts.gaokao desc, then counts.mock sum desc, then 3000-list frequencyRank (formCounts = word-form counts, reference only)',
    ...(def.kind === 'screen' ? { screen: { bands: def.screenBands, samplePerBand: def.screenSamplePerBand, rule: '每个频段抽查样本全部认识（≥90%）的整段算早就认识，其余频段逐词过筛' } } : {}),
  }, 'items', items))
}
outputs.push(writeLines('sense-alignment-v1.json', {
  schemaVersion: 'word-book-sense-alignment-v1',
  version: VERSION,
  note: '3000 词每条教学义项对到的獭獭义项。method：single-sense 词条只有一个义项；rule 释义相似度规则；review 复核表（sense-alignment-review-v1.json）；no-entry 词典没有这个词。senseId 为 null 的教学义项不出卡。',
}, 'rows', alignment))

// 统计
const report = buildReport()
outputs.push(['report-v1.json', `${JSON.stringify(report, null, 1)}\n`])
outputs.push(['catalog-v1.json', `${JSON.stringify({
  schemaVersion: 'word-book-catalog-v1',
  version: VERSION,
  cardsFile: 'cards-v1.json',
  audio: { status: 'owner_approved', basePath: audioBase, note: '卡的 audio.file 接在对应口音的 basePath 后面' },
  images: { basePath: '/vocabulary-assets/gaokao-frequency-v1/visuals', note: '卡的 image 路径 = basePath/image.set/image.file；display 为 false 的不给学生看' },
  books: books.map(({ def, items }) => ({
    bookId: def.bookId,
    title: def.title,
    description: def.description,
    kind: def.kind,
    file: `books/${def.bookId}-v1.json`,
    words: items.length,
    cards: new Set(items.flatMap((x) => x.cards)).size,
    primaryCards: items.length,
  })),
  sources: {
    gaokao3000: 'server/vocabulary-data/gaokao-frequency-source-content-v1.json + learning-reviewed-v1',
    otter: 'server/paper-dictionary/otter-data/entries (git snapshot; counts as committed)',
    images: 'data/vocabulary/gaokao-frequency-visual-selection-v1.json + data/vocabulary/word-books/image-review-v1.json',
    audio: 'server/vocabulary-data/gaokao-frequency-full-{american,british}-audio-manifest-v1.json (owner_approved)',
  },
}, null, 1)}\n`])

function buildReport() {
  const core = books.find((b) => b.def.bookId === 'gaokao-core').items
  const junior = books.find((b) => b.def.bookId === 'junior-screen').items
  const methodCounts = {}
  for (const row of alignment) methodCounts[row.method] = (methodCounts[row.method] || 0) + 1
  const unaligned = alignment.filter((row) => !row.senseId).map((row) => `${row.headword}【${row.teachingSense}】`)
  const imageStats = (items) => {
    const keys = [...new Set(items.flatMap((x) => x.cards))]
    const primaryKeys = items.map((x) => x.cards[0])
    const withImage = (list, displayOnly) => list.filter((k) => cards.get(k).image && (!displayOnly || cards.get(k).image.display)).length
    const mism = items.filter((x) => wordItems.get(x.gaokaoEntryId).imageSenseIsPrimary === false)
    const noSense = items.filter((x) => { const img = wordItems.get(x.gaokaoEntryId).image; return img && !img.senseId })
    const notCard = items.filter((x) => { const img = wordItems.get(x.gaokaoEntryId).image; return img && img.senseId && !x.cards.includes(cardKey(senseById.get(img.senseId).entry.entryId, img.senseId)) })
    return {
      cards: keys.length,
      cardsWithImage: withImage(keys, false),
      cardsWithDisplayableImage: withImage(keys, true),
      primaryCards: primaryKeys.length,
      primaryWithImage: withImage(primaryKeys, false),
      primaryWithDisplayableImage: withImage(primaryKeys, true),
      cardsWithBorrowedImage: keys.filter((k) => cards.get(k).image?.borrowedFrom).length,
      primaryWithBorrowedImage: primaryKeys.filter((k) => cards.get(k).image?.borrowedFrom).length,
      primaryWithBorrowedDisplayableImage: primaryKeys.filter((k) => cards.get(k).image?.borrowedFrom && cards.get(k).image.display).length,
      wordsWithImage: items.filter((x) => wordItems.get(x.gaokaoEntryId).image).length,
      imageNotOnPrimarySense: mism.length,
      imageSenseUnaligned: noSense.length,
      imageSenseHasNoCard: notCard.length,
      imageNotOnPrimarySenseWords: mism.map((x) => {
        const it = wordItems.get(x.gaokaoEntryId)
        return `${x.headword}: 图=${it.image.teachingSense} / 常考=${cards.get(it.primaryKey).glossShort}(${cards.get(it.primaryKey).counts.gaokao})`
      }),
    }
  }
  const distractorMethods = {}
  let distractorShort = 0
  for (const card of cards.values()) {
    if (card.distractors.length < 2) distractorShort += 1
    for (const d of card.distractors) distractorMethods[d.method] = (distractorMethods[d.method] || 0) + 1
  }
  const coreKoboyo = core.filter((x) => wordItems.get(x.gaokaoEntryId).image?.set === 'koboyo-full-v1').length
  const coreOriginal = core.filter((x) => wordItems.get(x.gaokaoEntryId).image?.set === 'eqb-original-svg-v1').length
  return {
    schemaVersion: 'word-book-report-v1',
    version: VERSION,
    words: { total3000: gaokao.length, matchedOtter: words.filter((w) => w.entry).length, unmatched: words.filter((w) => !w.entry).map((w) => w.g.headword) },
    books: books.map(({ def, items }) => ({ bookId: def.bookId, words: items.length, cards: new Set(items.flatMap((x) => x.cards)).size })),
    cards: { total: cards.size, withoutStoredExample: noStoredExample.map((card) => card.senseId), sharedByMoreThanOneWord: [...cards.values()].filter((c) => c.words.length > 1).length },
    alignment: { teachingSenses: alignment.length, byMethod: methodCounts, unaligned },
    distractors: { byMethod: distractorMethods, cardsWithFewerThanTwo: distractorShort },
    images: {
      gaokaoCore: { ...imageStats(core), sets: { 'eqb-original-svg-v1': coreOriginal, 'koboyo-full-v1': coreKoboyo } },
      juniorScreen: imageStats(junior),
    },
  }
}

// 新收的词第一次选出的主卡记下来，以后不自动换。
if (newPrimaries.size) {
  if (CHECK) throw new Error(`${newPrimaries.size} 个新词的主卡还没记进 ${PRIMARY_FILE}：重新跑 node scripts/word-books/build-word-books.mjs`)
  const primary = Object.entries({ ...primaryCards.primary, ...Object.fromEntries(newPrimaries) }).sort(([a], [b]) => (a < b ? -1 : 1))
  const rows = (list) => list.join(',\n')
  writeFileSync(new URL(PRIMARY_FILE, ROOT), `{\n "schemaVersion": ${JSON.stringify(primaryCards.schemaVersion)},\n "note": ${JSON.stringify(primaryCards.note)},\n "changes": [\n${rows(primaryCards.changes.map((row) => JSON.stringify(row)))}\n ],\n "primary": {\n${rows(primary.map(([id, senseId]) => `${JSON.stringify(id)}: ${JSON.stringify(senseId)}`))}\n }\n}\n`)
}

let drift = 0
for (const [rel, text] of outputs) {
  const url = new URL(rel, OUT)
  if (CHECK) {
    const now = existsSync(url) ? readFileSync(url, 'utf8') : null
    if (now !== text) {
      drift += 1
      console.error(`过期：data/vocabulary/word-books/${rel}`)
    }
  } else {
    mkdirSync(new URL('.', url), { recursive: true })
    writeFileSync(url, text)
  }
}
if (CHECK && drift) {
  console.error('重新跑 node scripts/word-books/build-word-books.mjs')
  process.exit(1)
}
console.log(JSON.stringify({ cards: report.cards, books: report.books, alignment: report.alignment.byMethod, distractors: report.distractors, images: { core: { ...report.images.gaokaoCore, imageNotOnPrimarySenseWords: undefined } } }, null, 1))
