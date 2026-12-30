#!/usr/bin/env node
// 义项资产表（BUB-519，第二版 BUB-545）：词典和背词共用的一张表，按獭獭词典义项编号（senseId）记图、图注例句、录音。
// 构建期脚本，运行时只读生成的 server/paper-dictionary/otter-data/sense-assets-v2.json，不调模型。
//
// 第二版（规划线程 12-19 PT 方案 4.3「一义多图」）：每个义项一张主图（image + caption，和第一版同一口径，词典只出它）
// 加一个轮换图列表 rotation（背词轮换、看图选词用）。每张图（主图、轮换图、旧图）都带：
//   style 画风（koboyo-icon / eqb-v1 / eqb-v2 / eqb-v3），people 有没有人（none / hands / person / people），
//   scene 场景类别（imageTags.mjs 的 SCENES），tagSource（batch 批次写的 / reviewed 看真图写在 primary-caption-review 的 tags 里 / inferred 从画面说明推的）。
// 轮换图的例句在自己的 caption 里。批次里 slot: "rotation" 的条目进轮换图，要求：已画完能显示、v3 画风、
// 有已批例句、people 和 sceneCategory 是批次写的；和主图、同义项别的轮换图例句不同、场景类别不同。
//
//   node scripts/sense-assets/build-sense-assets.mjs           生成
//   node scripts/sense-assets/build-sense-assets.mjs --check   只核对已提交的文件是否和重新生成的一致，并跑校验
//
// 原则（Owner 2026-12-15 19:26 PT 同意，方案 Doc「獭獭词典做背词的底子」线程二）：
// - 图挂义项，不挂单词。自写例句是这张图的图注，和图永远配套；真题例句不进这张表，由词典服务按义项另列。
// - 来源（只读，不改）：
//   1. 3000 词第一批图 data/vocabulary/gaokao-frequency-visual-selection-v1.json，教学义 → 义项按
//      data/vocabulary/word-books/sense-alignment-v1.json（词书构建的对齐结果）；能不能给学生看按
//      word-books/image-review-v1.json（和词书构建同一口径，Owner 批过的一律显示）。
//   2. 第 001–003 批重画（image-prompts/batch-00N.json 已直接写了 otterSenseId）：画完记进 batch-00N-done.json、
//      不在 redo 里、文件已在 app/public 下的才算有图。这些图登记进词书仍由「做獭獭背词的词书目录与内容」线程做：
//      表里 wordBooks=false 的图词书构建不取，等那边登记时改成 true（见 WORD_BOOK_REGISTERED）。
//   3. drawStatus=no-image（Owner 定不配图）的义项记 noImage，校验它没有图。
// - 义项被撤下或词条并进别的词条时，按 sense-moves.json 的 moves / rehome 改挂；改挂不到的报错。
//
// 表里一行一个义项（只收有图、有图注或定了不配图的义项；同一义项的旧图连图注收在 otherImages，词书构建按 fromWord 取第一批图），另附 form：分词形容词义（interest 的「感兴趣的」）
// 在真题里实际用的词形（interested），背词卡词头用它。词典给义项加 form 字段（BUB-518）以后优先读那个字段。

import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { ROOT, readJson, loadOtterEntries } from '../word-books/sources.mjs'
import { SCENES, styleOf, tagImage } from './imageTags.mjs'
import { coverPhrase, createFormIndex } from './phraseHighlight.mjs'
import { REGISTERED_BATCHES } from './registered-batches.mjs'

const VERSION = 'sense-assets-v2'
const OUT_REL = 'server/paper-dictionary/otter-data/sense-assets-v2.json'
const VISUAL_BASE = '/vocabulary-assets/gaokao-frequency-v1/visuals'
const PUBLIC_VISUALS = new URL(`app/public${VISUAL_BASE}/`, ROOT)
const PROMPTS = 'data/vocabulary/word-books/image-prompts'
const CHECK = process.argv.includes('--check')

// 重画批次的图哪些已登记进词书（由词书线程登记时改）。没登记的图词典照样显示，词书暂不取，词书卡片保持现状。
const WORD_BOOK_REGISTERED = Object.fromEntries(REGISTERED_BATCHES.map((n) => [n, true]))

const otter = loadOtterEntries()
const senseById = new Map()
for (const entry of otter.values()) for (const sense of entry.senses) senseById.set(sense.senseId, { entry, sense })
const movesFile = readJson('server/paper-dictionary/otter-data/sense-moves.json')
const redirects = readJson('server/paper-dictionary/otter-data/entry-redirects.json').redirects
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key)

const problems = []
// 已知、不算错的情况（如教学义在词典里没有对应义项，词书构建也不出卡）。
const warnings = []

/** 撤下的义项跟到新家（moves 表、词条合并的 rehome 表）；跟不到返回 null。 */
function resolveSense(senseId) {
  let id = senseId
  const trail = []
  for (let i = 0; i < 6 && id; i += 1) {
    if (has(movesFile.moves, id)) { trail.push(id); id = movesFile.moves[id]; continue }
    if (has(movesFile.rehome ?? {}, id)) { trail.push(id); id = movesFile.rehome[id]; continue }
    break
  }
  if (!id || !senseById.has(id)) return { senseId: null, movedFrom: trail[0] ?? senseId }
  const entryId = senseById.get(id).entry.entryId
  if (has(redirects, entryId)) return { senseId: null, movedFrom: senseId, redirectedEntry: entryId }
  return { senseId: id, movedFrom: trail.length ? trail[0] : null }
}

/** 同一词条里两条义项并成一条（不是搬去别的词条）。 */
const sameEntryMerge = (movedFrom, senseId) => Boolean(movedFrom && senseId) && movedFrom.split('#')[0] === senseId.split('#')[0]
const publicFile = (set, file) => existsSync(new URL(`${set}/${file}`, PUBLIC_VISUALS))

// ---------- 1. 第一批图（3000 词，每词一张） ----------
const alignment = readJson('data/vocabulary/word-books/sense-alignment-v1.json').rows
const alignedSense = new Map(alignment.map((row) => [`${row.gaokaoEntryId}|${row.teachingSense}`, row.senseId]))
const judgedSense = new Map(readJson('data/vocabulary/word-books/teaching-example-senses-v1.json').rows.map((row) => [row.id, row.senseId]))
const imageReview = new Map(readJson('data/vocabulary/word-books/image-review-v1.json').rows.map((row) => [row.gaokaoEntryId, row]))
const reviewed = new Map(readJson('server/vocabulary-data/gaokao-frequency-learning-reviewed-v1.json').entries.map((e) => [e.entryId, e]))

const rows = new Map()
function rowFor(senseId) {
  let row = rows.get(senseId)
  if (!row) {
    const { entry, sense } = senseById.get(senseId)
    row = {
      senseId,
      entryId: entry.entryId,
      headword: entry.headword,
      pos: sense.pos || null,
      gloss: sense.glossZh,
      counts: { gaokao: sense.counts?.gaokao || 0, mock: sense.counts?.mock || 0 },
      form: null,
      image: null,
      caption: null,
      audio: null,
      noImage: null,
      otherImages: [],
      words: [],
    }
    rows.set(senseId, row)
  }
  return row
}
const addWord = (row, gaokaoEntryId) => { if (gaokaoEntryId && !row.words.includes(gaokaoEntryId)) row.words.push(gaokaoEntryId) }

/** 同一义项有新旧几张图时：能显示的优先，再按批次新的优先；其余记进 otherImages。 */
function placeImage(row, image, caption) {
  // 先比能否显示，再比画风版本（Owner 12-16 PT 定的 v3「像从现实里挑来的图」优先于旧画风），最后比批次。
  const rank = (img) => [img.display ? 1 : 0, img.styleVersion ?? 2, img.batch ?? 0]
  const better = (a, b) => { const ka = rank(a); const kb = rank(b); for (let i = 0; i < ka.length; i += 1) if (ka[i] !== kb[i]) return ka[i] > kb[i]; return false }
  if (!row.image) { row.image = image; row.caption = caption; return }
  if (better(image, row.image)) {
    row.otherImages.push({ ...row.image, caption: row.caption })
    row.image = image
    row.caption = caption
  } else {
    row.otherImages.push({ ...image, caption })
  }
}

const captionFrom = (sentence) => sentence ? {
  english: sentence.english,
  chinese: sentence.chinese,
  highlight: sentence.highlight,
  source: sentence.type === 'approved' ? 'teaching-example' : sentence.type === 'new-owner-approved' ? 'owner-approved-new' : sentence.type,
  ...(sentence.exampleId ? { exampleId: sentence.exampleId } : {}),
} : null

// 图注例句对照兄弟义项的复核（指导线程 12-21 PT，primary-caption-review-v1.json）：按 senseId + 文件名改。没用上的行在后面报错（caption-review-unused）。
// sentence = 图对句子不对，只换图注；move = 图和句都属于同词另一个义项，整张挪过去；drop = 词条里没有这个义项（或那个义项折叠、不出图），收起来。三种动作主图、轮换图都行。
// promote = 原主图挪走后，指定哪张画好的轮换图顶上。
// 挪的图等所有批次放完、升完主图再落位（placeMoved），对调的两张不分先后，目标义项自己画的主图也不会被挪来的挤掉。
const captionReviewFile = readJson('data/vocabulary/word-books/image-prompts/primary-caption-review-v1.json')
const captionReview = new Map(captionReviewFile.rows.map((row) => [`${row.senseId}|${row.file}`, row]))
const reviewPromote = new Map((captionReviewFile.promote ?? []).map((row) => [row.senseId, row.file]))
const reviewedSenseOfFile = new Map(captionReviewFile.rows.map((row) => [row.file, row.senseId]))
const captionReviewUsed = new Set()
const captionReviewWaiting = []
const movedImages = []
const drawnFiles = new Set(REGISTERED_BATCHES.flatMap((n) => (loadBatch(n)?.done ?? []).map((d) => d.outputFile)))
function reviewFix(row, image, caption) {
  // 复核表记的是撤并前的义项编号。
  const key = [image.movedFrom, row.senseId].map((id) => `${id}|${image.file}`).find((id) => captionReview.has(id))
  const fix = captionReview.get(key)
  if (!fix) return null
  captionReviewUsed.add(key)
  // waitFor = 原义项的替补图；没画好、没登记前原图照旧，画好登记后自动生效（不断图）。
  if (fix.waitFor && !drawnFiles.has(fix.waitFor)) { captionReviewWaiting.push(row.senseId); return null }
  // 图注已经不是复核时的那句（批次后来换过句），就不用再改。
  return caption?.english === fix.was.english ? fix : null
}
function reviewedPlace(row, image, caption) {
  const fix = reviewFix(row, image, caption)
  if (!fix) return placeImage(row, image, caption)
  if (fix.action === 'sentence') return placeImage(row, image, captionFrom(fix.sentence))
  if (fix.action === 'tags') return placeImage(row, { ...image, ...fix.tags, tagSource: 'reviewed' }, caption)
  if (fix.action === 'drop') return row.otherImages.push({ ...image, caption, display: false, displayReason: 'caption-review-drop' })
  const target = rowFor(resolveSense(fix.to).senseId ?? fix.to)
  if (image.fromWord) addWord(target, image.fromWord)
  // tags = 看过真图写的有没有人、场景类别：早期批次没写标签，推出来的不能进轮换；写了就按写的算。
  const tags = fix.tags ? { ...fix.tags, tagSource: 'reviewed' } : {}
  movedImages.push({ target, image: { ...image, ...tags, captionMovedFrom: row.senseId }, caption })
}
/** 挪来的图：目标没有主图、或主图还是 Koboyo 图标而挪来的是 v3，就当主图；目标已有自己的主图时，v3 且场景不重样的进轮换，其余收进 otherImages。 */
function placeMoved({ target, image, caption }) {
  if (target.noImage) return target.otherImages.push({ ...image, caption, display: false, ownerNoImage: true })
  const isV3 = image.style === 'eqb-v3' && image.display && image.tagSource !== 'inferred'
  if (!target.image?.display || (target.image.style === 'koboyo-icon' && isV3)) return placeImage(target, image, caption)
  const scenes = [target.image, ...(target.rotation ?? [])].map((img) => img.scene)
  if (isV3 && caption && !scenes.includes(image.scene)) return (target.rotation ??= []).push({ ...image, caption })
  target.otherImages.push({ ...image, caption, display: false, displayReason: 'caption-moved-spare' })
}

for (const visual of readJson('data/vocabulary/gaokao-frequency-visual-selection-v1.json').entries) {
  if (!visual.asset?.path) continue
  // 图跟着例句走：绑了例句的图挂到那句判定的义项（BUB-566）；没绑例句的按教学义对照表。
  const boundId = visual.visualMode === 'sentence-scene' && visual.sentence ? `${visual.entryId}:${visual.sentence.candidateId}` : null
  // 逐张看过图、定了归属的（primary-caption-review-v1）以那边为准。
  const rawSense = reviewedSenseOfFile.get(visual.asset.path.split('/').pop()) ?? judgedSense.get(boundId) ?? alignedSense.get(`${visual.entryId}|${visual.teachingSense}`)
  if (!rawSense) {
    warnings.push({ kind: 'v1-teaching-sense-not-in-dictionary', gaokaoEntryId: visual.entryId, teachingSense: visual.teachingSense })
    continue
  }
  const { senseId, movedFrom } = resolveSense(rawSense)
  if (!senseId) { problems.push({ kind: 'v1-sense-gone', gaokaoEntryId: visual.entryId, senseId: rawSense }); continue }
  const set = visual.asset.path.split('/')[4]
  const file = visual.asset.path.split('/').pop()
  const ownerApproved = visual.qa?.status === 'owner_approved'
  const verdict = imageReview.get(visual.entryId) || null
  let display = false
  let displayReason = 'not-reviewed'
  if (ownerApproved) { display = true; displayReason = 'owner-approved' } else if (verdict) { display = verdict.verdict === 'ok'; displayReason = `review-${verdict.verdict}` }
  const image = {
    set,
    file,
    mode: visual.visualMode,
    alt: visual.asset.alt || null,
    width: visual.asset.width || null,
    height: visual.asset.height || null,
    source: 'visual-selection-v1',
    batch: 0,
    fromWord: visual.entryId,
    teachingSense: visual.teachingSense,
    qaStatus: ownerApproved ? 'owner_approved' : 'machine_pass_pending_owner',
    display,
    displayReason,
    review: verdict ? { verdict: verdict.verdict, reason: verdict.reason || null, by: verdict.by } : null,
    wordBooks: true,
    ...(movedFrom ? { movedFrom } : {}),
  }
  Object.assign(image, { style: styleOf(image) }, tagImage({ texts: [visual.asset.iconName, visual.asset.slug, visual.sentence?.english, visual.bindingRationale] }))
  // 图注：sentence-scene 图绑定的那句；direct-sense 图取 3000 词同一教学义的第一句已审例句。
  let caption = null
  if (visual.visualMode === 'sentence-scene' && visual.sentence) {
    caption = { english: visual.sentence.english, chinese: visual.sentence.chinese, highlight: visual.sentence.highlight, source: 'bound-example', exampleId: `${visual.entryId}:${visual.sentence.candidateId}` }
  } else {
    const example = reviewed.get(visual.entryId)?.examples?.find((x) => x.teachingSense === visual.teachingSense && resolveSense(judgedSense.get(`${visual.entryId}:${x.candidateId}`)).senseId === senseId)
    if (example) caption = { english: example.english, chinese: example.chinese, highlight: example.highlight, source: 'teaching-example', exampleId: `${visual.entryId}:${example.candidateId}` }
  }
  const row = rowFor(senseId)
  addWord(row, visual.entryId)
  reviewedPlace(row, image, caption)
}

// ---------- 2. 重画批次 ----------
function loadBatch(n) {
  const path = `${PROMPTS}/batch-${String(n).padStart(3, '0')}.json`
  if (!existsSync(new URL(path, ROOT))) return null
  const batch = readJson(path)
  const done = existsSync(new URL(`${PROMPTS}/batch-${String(n).padStart(3, '0')}-done.json`, ROOT)) ? readJson(`${PROMPTS}/batch-${String(n).padStart(3, '0')}-done.json`) : []
  const redo = existsSync(new URL(`${PROMPTS}/batch-${String(n).padStart(3, '0')}-redo.json`, ROOT)) ? readJson(`${PROMPTS}/batch-${String(n).padStart(3, '0')}-redo.json`) : []
  return { batch, done, redo }
}


// v3 重画（002/003 批）的画面说明和 people 写在 redraw-v3.json，按出图文件名找。
const redrawOf = new Map(readJson(`${PROMPTS}/redraw-v3.json`).items.map((item) => [item.outputFile, item]))

const noImageCaption = new Map()
// 升主图的标记（指导线程 12-20 PT）：Koboyo 主图的卡，由写批次的人挑一张最能脱离例句表意的 v3 轮换图标 promotesToPrimary，只升这张。
const promoteMarks = new Map()
const withdrawnImages = []
for (const n of REGISTERED_BATCHES) {
  const loaded = loadBatch(n)
  if (!loaded) continue
  const { batch, done, redo } = loaded
  const doneFiles = new Map(done.map((d) => [d.outputFile, d]))
  const redoFiles = new Set(redo.map((d) => d.outputFile ?? d.file).filter(Boolean))
  // 撤图（指导线程 12-21 PT）：withdrawn[].scope 缺省 'sense' = 整个义项判 N 不配图，别处的图（原装图、Koboyo 图标、别批的轮换图）也收起来；
  // 'vocab-only' 在这里同 'sense'（词典和背词判 N），只是过生词单词纸照旧用 vocabKeep 那张（build-vocabulary-visuals）；'image' = 只撤这一张坏图（条目已从 items 删掉）。
  for (const w of batch.withdrawn ?? []) {
    if (!['sense', 'vocab-only'].includes(w.scope ?? 'sense')) continue
    const { senseId } = resolveSense(w.otterSenseId)
    if (senseId) rowFor(senseId).noImage ??= { by: 'guidance', decided: w.reason ?? null, batch: n }
  }
  for (const item of batch.items) {
    const { senseId, movedFrom, redirectedEntry } = resolveSense(item.otterSenseId)
    // 义项撤下、写明没有去处的（moves 里是 null）：图留在批次文件里，不再用。
    if (!senseId && movesFile.moves[item.otterSenseId] === null) continue
    if (!senseId) { problems.push({ kind: `batch-${n}-sense-gone`, seq: item.seq ?? item.batchIndex, senseId: item.otterSenseId, redirectedEntry }); continue }
    // 同一词条里并掉的义项，带来的图不顶主图，标记也不算。
    if (item.promotesToPrimary && !sameEntryMerge(movedFrom, senseId)) {
      const marks = promoteMarks.get(senseId) ?? []
      marks.push({ batch: n, seq: item.seq, file: item.draw?.outputFile ?? item.outputFile, slot: item.slot ?? null, styleVersion: item.styleVersion ?? null })
      promoteMarks.set(senseId, marks)
    }
    const status = item.drawStatus ?? 'draw'
    const caption = captionFrom(item.sentence)
    // 新写例句没批的不当图注（batch-001 里的 new-pending-owner）。
    let usableCaption = caption && caption.source !== 'new-pending-owner' ? caption : null
    const row = rowFor(senseId)
    addWord(row, item.gaokaoEntryId)
    if (status === 'no-image') {
      row.noImage = { by: 'owner', decided: item.ownerDecision || null, batch: n }
      noImageCaption.set(row.senseId, usableCaption)
      continue
    }
    if (status === 'hold-owner') continue
    let image = null
    if (status === 'library-pick' && !item.library) continue // batch-001 的库存图只写了名字（libraryPick），没有文件
    if (status === 'library-pick') {
      // 库存图：登记时由词书线程拷进 app/public；还没拷的先只记来源，不显示。
      const lib = item.library
      const file = lib.file.split('/').pop()
      const servedSet = ['eqb-original-svg-v2', 'koboyo-full-v1', 'eqb-original-svg-v1'].find((set) => publicFile(set, file)) || null
      image = {
        set: servedSet, file, mode: lib.mode || 'direct-sense', alt: null, width: null, height: null,
        source: `batch-${String(n).padStart(3, '0')}-library`, batch: n, library: { source: lib.source, slug: lib.slug, file: lib.file, weak: Boolean(lib.weak) },
        qaStatus: 'owner_batch', display: Boolean(servedSet), displayReason: servedSet ? 'library-pick' : 'not-registered', review: null,
        wordBooks: WORD_BOOK_REGISTERED[n],
      }
    } else {
      // 重画（draw.redraw，文件名加 r）没画好前，继续显示 draw.replaces 指的旧图，避免断图（指导线程 12-20 PT）。
      let file = item.draw?.outputFile ?? item.outputFile
      const isDrawn = (f) => Boolean(f) && doneFiles.has(f) && !redoFiles.has(f) && publicFile('eqb-original-svg-v2', f)
      let redrawPending = false
      if (!isDrawn(file) && item.draw?.redraw && isDrawn(item.draw.replaces)) { file = item.draw.replaces; redrawPending = true }
      // 换了例句的重画：旧图配旧例句（draw.replacesSentence），不拿旧图配新句。
      if (redrawPending && item.draw.replacesSentence) usableCaption = captionFrom(item.draw.replacesSentence)
      if (!isDrawn(file)) continue
      image = {
        set: 'eqb-original-svg-v2', file, mode: item.mode || item.library?.mode || 'sentence-scene',
        alt: (redrawPending && item.draw.replacesSentence?.chinese ? `配图：${item.draw.replacesSentence.chinese}` : null) ?? item.draw?.altZh ?? item.altZh ?? null, width: 1024, height: 768,
        source: `batch-${String(n).padStart(3, '0')}-draw`, batch: n, qaStatus: 'owner_round', display: true, displayReason: redrawPending ? 'redraw-pending-old' : 'redrawn',
        review: doneFiles.get(file).note ? { note: doneFiles.get(file).note } : null,
        wordBooks: WORD_BOOK_REGISTERED[n],
        ...(item.styleVersion ? { styleVersion: item.styleVersion } : {}),
      }
    }
    if (movedFrom) image.movedFrom = movedFrom
    if (item.replacedSense) image.replacedSense = item.replacedSense
    if (!usableCaption && image.mode === 'sentence-scene') image.display = false, image.displayReason = 'caption-pending'
    const redraw = redrawOf.get(image.file)
    Object.assign(image, { style: styleOf(image) }, tagImage({
      people: item.draw?.people ?? item.people ?? redraw?.people,
      sceneCategory: item.draw?.sceneCategory ?? item.sceneCategory,
      texts: [redraw?.scene, item.draw?.scene ?? item.scene, item.library?.slug, image.alt, item.sentence?.english],
    }))
    if (item.slot === 'rotation') {
      // 轮换图（第二版）：不和主图比高下，单独排进 rotation；能不能用在第 4 步校验。
      if (!image.display || !usableCaption) continue
      // 标了升主图的重画：记了 draw.replaces 的（旧图可以照常显示，12-21 PT E 类重画）重画期间旧图继续当主图，
      // 免得已上线的 v3 主图退回 Koboyo；没记 replaces 的（旧图画错，不显示）不会走到这里，Koboyo 照旧当主图，记 promotePending。
      const fix = reviewFix(row, image, usableCaption)
      if (fix?.action === 'drop') { row.otherImages.push({ ...image, caption: usableCaption, display: false, displayReason: 'caption-review-drop' }); continue }
      if (fix?.action === 'move') { movedImages.push({ target: rowFor(resolveSense(fix.to).senseId ?? fix.to), image: { ...image, captionMovedFrom: row.senseId }, caption: usableCaption }); continue }
      // 同一词条里并掉的义项，轮换图不直接进新家的轮换，和它的主图一起在后面挑。
      if (sameEntryMerge(movedFrom, senseId)) { withdrawnImages.push({ row, image, spare: true, caption: fix?.sentence ? captionFrom(fix.sentence) : usableCaption }); continue }
      ;(row.rotation ??= []).push({ ...image, caption: fix?.sentence ? captionFrom(fix.sentence) : usableCaption, ...(item.promotesToPrimary ? { promotesToPrimary: true } : {}) })
      continue
    }
    if (movedFrom) {
      const fix = reviewFix(row, image, usableCaption)
      if (fix?.action === 'tags') Object.assign(image, fix.tags, { tagSource: 'reviewed' })
      if (!fix || fix.action === 'sentence' || fix.action === 'tags') { withdrawnImages.push({ row, image, caption: fix?.sentence ? captionFrom(fix.sentence) : usableCaption }); continue }
    }
    reviewedPlace(row, image, usableCaption)
  }
}
// 撤下的义项带过来的图（BUB-561）：新家自己有能显示的主图就不顶掉它，没有才当主图；高中词书的主卡只有 Koboyo 图标、带来的是 v3 的也换上（grand 不退回图标）。搬来别的词条的，
// v3 且有图注的进轮换。同一词条里并掉的，只有高中词书的主卡轮换图不满两张时，v3、标签看过图、有图注、场景和例句不重样的
// 才进轮换；其余收进 otherImages（内容线程 12-26 定）。
const ROTATION_MAX = 2
const bookSenses = new Set(readJson('data/vocabulary/word-books/books/gaokao-core-v1.json').items.map((item) => resolveSense(item.cards[0].slice('sense:'.length).split('#').slice(1).join('#')).senseId))
// 不在高中主卡上、也换掉旧图标的：指导词图绘制与背词 12-26 逐张看过，只换这三个（small、machine、study 的新图只占新释义的一角）。
const UPGRADE_ICON = new Set(['w:watch#s1', 'w:training#s1', 'w:send#s2'])
for (const { row, image, caption, spare } of withdrawnImages) {
  const upgradesIcon = (bookSenses.has(row.senseId) || UPGRADE_ICON.has(row.senseId)) && row.image?.style === 'koboyo-icon' && image.style === 'eqb-v3' && image.display && caption
  if (!row.image?.display || (row.image.movedFrom && !spare) || upgradesIcon) { placeImage(row, image, caption); continue }
  const shown = [{ ...row.image, caption: row.caption }, ...(row.rotation ?? [])]
  const fits = !sameEntryMerge(image.movedFrom, row.senseId) ? image.display && image.styleVersion === 3 && caption && !shown.some((img) => img.scene === image.scene)
    : bookSenses.has(row.senseId) && shown.length <= ROTATION_MAX && image.display && image.styleVersion === 3 && image.tagSource !== 'inferred' && caption
    && !shown.some((img) => img.scene === image.scene || img.caption?.english === caption.english)
  if (fits) (row.rotation ??= []).push({ ...image, caption })
  else row.otherImages.push({ ...image, caption })
}

// 定不配图的义项（Owner 定的 no-image，或指导线程撤图 scope=sense）：旧图和轮换图收进 otherImages，词典和词书都不显示。
for (const row of rows.values()) {
  if (!row.noImage) continue
  if (row.image) row.otherImages.push({ ...row.image, caption: row.caption, ownerNoImage: true })
  for (const image of row.rotation ?? []) row.otherImages.push({ ...image, display: false, ownerNoImage: true })
  delete row.rotation
  row.image = null
  row.caption = noImageCaption.get(row.senseId) ?? row.caption
}

// 主图是 Koboyo 图标的：批次里标了 promotesToPrimary 的那张 v3 轮换图画好后升为主图，图标退进 otherImages 不显示、也不进轮换
// （画风差太多，规划线程 12-19 验收）。没标的不升，Koboyo 照旧当主图（指导线程 12-20 PT：不一律升第一张）。
// 主图是原装 eqb-v1/v2 的保留为主图，照常补轮换图。
// 硬查：每个义项最多一张标记；标记只能在 v3 轮换条目上；标了但还没画好（含没画完的重画）的不升，记 promotePending。
for (const [key, fix] of captionReview) if (!captionReviewUsed.has(key)) problems.push({ kind: 'caption-review-unused', senseId: fix.senseId, file: fix.file })
let koboyoReplaced = 0
const promotePending = []
for (const [senseId, marks] of promoteMarks) {
  if (marks.length > 1) problems.push({ kind: 'promote-more-than-one', senseId, marks })
  for (const mark of marks) if (mark.slot !== 'rotation' || mark.styleVersion !== 3) problems.push({ kind: 'promote-not-v3-rotation', senseId, mark })
}
for (const row of rows.values()) {
  const reviewed = row.image?.display && row.image.style !== 'koboyo-icon' && !row.image.movedFrom ? undefined : reviewPromote.get(row.senseId)
  const pick = row.rotation?.find((image) => reviewed ? image.file === reviewed : image.promotesToPrimary)
  if (reviewed && !pick) problems.push({ kind: 'review-promote-missing', senseId: row.senseId, file: reviewed })
  if (!pick) {
    if (promoteMarks.has(row.senseId) && row.image?.style === 'koboyo-icon') promotePending.push(row.senseId)
    for (const image of row.rotation ?? []) delete image.promotesToPrimary
    continue
  }
  const others = row.rotation.filter((image) => image !== pick)
  for (const image of others) delete image.promotesToPrimary
  const { caption: pickCaption, promotesToPrimary: _mark, ...pickImage } = pick
  // 撤下的义项带来、暂时当主图的，让给新家自己标了升主图的那张。
  if (row.image?.style !== 'koboyo-icon' && !(reviewed || !row.image || row.image.movedFrom)) {
    problems.push({ kind: 'promote-on-non-koboyo', senseId: row.senseId, file: pick.file, primaryStyle: row.image?.style ?? null })
    row.rotation = [{ ...pickImage, caption: pickCaption }, ...others]
    continue
  }
  if (pickImage.style !== 'eqb-v3') problems.push({ kind: 'promote-not-v3', senseId: row.senseId, file: pick.file })
  if (row.image?.style === 'eqb-v3') row.otherImages.push({ ...row.image, caption: row.caption })
  else if (row.image) row.otherImages.push({ ...row.image, caption: row.caption, display: false, displayReason: row.image.display || !reviewed ? 'koboyo-replaced-by-v3' : row.image.displayReason })
  row.image = { ...pickImage, displayReason: 'rotation-promoted' }
  row.caption = pickCaption
  if (others.length) row.rotation = others
  else delete row.rotation
  if (!reviewed) koboyoReplaced++
}

for (const moved of movedImages) placeMoved(moved)

// ---------- 概念组借图（规划线程 12-16 PT）----------
// sense-concepts-v1.json 同组义项可以共用一张图：组员自己没有能显示的图时，借组里另一个义项能显示的图，记 conceptFrom。
// 只在组里逐张写了 borrowable（被借的义项、借给谁、理由）才借。sentence-scene 的图离开自己的例句看不懂，默认不借；
// direct-sense 的图原则上能借，但先只列成候选（conceptBorrowCandidates），规划看过逐张写进 borrowable 才借，不借的写进 notBorrowable。
// 借来的图在词典里不带图注（见 senseAssets.mjs）；词书卡用组员自己已批的例句当图注，没有就不放。
export const listedBorrowers = (group, sourceId) => (group.borrowable ?? []).filter((b) => b.image === sourceId).flatMap((b) => b.members)
const conceptBorrows = []
const conceptBorrowCandidates = []
const conceptGroups = new Map(readJson(`${PROMPTS}/sense-concepts-v1.json`).groups.map((group) => [group.conceptId, group]))
for (const group of conceptGroups.values()) {
  for (const sourceId of group.members) {
    const source = rows.get(sourceId)
    if (!source?.image?.display || source.image.conceptFrom || source.image.sharedFrom) continue
    const listed = new Set(listedBorrowers(group, sourceId))
    for (const id of listed) if (!group.members.includes(id)) problems.push({ kind: 'concept-borrow-not-member', conceptId: group.conceptId, senseId: id })
    for (const memberId of group.members) {
      if (memberId === sourceId) continue
      if (!senseById.has(memberId)) { problems.push({ kind: 'concept-member-missing', conceptId: group.conceptId, senseId: memberId }); continue }
      const existing = rows.get(memberId)
      if (existing?.noImage || existing?.image?.display) continue
      if (!listed.has(memberId)) {
        const refused = (group.notBorrowable ?? []).some((b) => b.image === sourceId && b.members.includes(memberId))
        if (source.image.mode === 'direct-sense' && !refused) conceptBorrowCandidates.push({ senseId: memberId, from: sourceId, conceptId: group.conceptId, file: `${source.image.set}/${source.image.file}` })
        continue
      }
      const row = rowFor(memberId)
      if (row.pos !== source.pos) { problems.push({ kind: 'concept-borrow-mixed-pos', conceptId: group.conceptId, senseId: memberId, from: sourceId }); continue }
      // borrowable 逐条钉住批准借出的那张文件（12-21 PT 起）：被借的义项后来换了主图（如 Koboyo 图标被 v3 例句图升掉），
      // 借的一方仍用批准的那张（在被借义项的 otherImages 里），不跟着换成别人例句的场景图。
      const pinned = (group.borrowable ?? []).find((b) => b.image === sourceId && b.members.includes(memberId))?.file
      if (!pinned) { problems.push({ kind: 'concept-borrow-unpinned', conceptId: group.conceptId, senseId: memberId, from: sourceId }); continue }
      const lendable = source.image.file === pinned ? source.image : source.otherImages.find((o) => o.file === pinned && o.displayReason === 'koboyo-replaced-by-v3')
      if (!lendable) { problems.push({ kind: 'concept-borrow-pinned-file-gone', conceptId: group.conceptId, senseId: memberId, from: sourceId, file: pinned }); continue }
      if (row.image) row.otherImages.push({ ...row.image, caption: row.caption })
      // 借来的这份按义项挂卡（不带 fromWord，免得词书把它当成原词的第一批图）；替代文字里点了原词名的不要。
      const { review, movedFrom, replacedSense, fromWord, teachingSense, caption: _caption, display: _display, ...rest } = lendable
      const alt = rest.alt && !new RegExp(`\\b${source.headword}\\b`, 'i').test(rest.alt) ? rest.alt : null
      row.image = { ...rest, display: true, alt, conceptFrom: sourceId, conceptId: group.conceptId, displayReason: 'concept-borrow' }
      // 组员自己的图注只留已批的（真题配套例句、已审教学例句、Owner 批的新例句）。
      if (row.caption && !['bound-example', 'teaching-example', 'owner-approved-new'].includes(row.caption.source)) row.caption = null
      conceptBorrows.push({ senseId: memberId, from: sourceId, conceptId: group.conceptId })
    }
  }
}

// ---------- 同义共用图（圈三，指导线程 12-22 PT）----------
// shared-images-v1.json 逐条写：短语和单词同义（run after / after）、同词名动同义（collapse）等，画面会一模一样的不重画，
// 共用被借义项的主图或轮换图里钉住的那张（file），配自己的图注例句（必须含这个词条本身），记 sharedFrom。
// 和概念组借图的区别：这里带自己的图注、词性可以不同；自己已有能显示的图就不借。
const sharedImages = []
const sharedTable = readJson(`${PROMPTS}/shared-images-v1.json`)
const sharedSeen = new Set()
for (const item of sharedTable.rows) {
  if (sharedSeen.has(item.senseId)) problems.push({ kind: 'shared-twice', senseId: item.senseId })
  sharedSeen.add(item.senseId)
  const { senseId } = resolveSense(item.senseId)
  const { senseId: fromId } = resolveSense(item.from)
  if (!senseId || !fromId) { problems.push({ kind: 'shared-sense-gone', senseId: item.senseId, from: item.from }); continue }
  // 词典合并义项后两边成了同一个：不用借了。
  if (senseId === fromId) continue
  const existing = rows.get(senseId)
  if (existing?.noImage || existing?.image?.display) continue
  const source = rows.get(fromId)
  const own = source?.image?.display && !source.image.conceptFrom && !source.image.derivedFrom && !source.image.sharedFrom
  const image = own ? [source.image, ...(source.rotation ?? []), ...source.otherImages.filter((img) => img.display && img.movedFrom)].find((img) => img.file === item.file) : null
  if (!image) { problems.push({ kind: 'shared-file-not-shown', senseId, from: fromId, file: item.file }); continue }
  if (!item.reason) problems.push({ kind: 'shared-without-reason', senseId })
  const row = rowFor(senseId)
  if (row.image) row.otherImages.push({ ...row.image, caption: row.caption })
  const { review, movedFrom, replacedSense, fromWord, teachingSense, caption: _caption, promotesToPrimary: _mark, captionMovedFrom: _moved, ...rest } = image
  row.image = { ...rest, alt: `配图：${item.sentence.chinese}`, sharedFrom: fromId, displayReason: 'shared-image' }
  row.caption = captionFrom(item.sentence)
  sharedImages.push(senseId)
}

// ---------- 派生词借词根的图（第二版，规划线程 12-19 方案 4.4）----------
// derived-borrow-v1.json 逐条判过（带理由）的透明派生词：借词根那个义项自己的、能显示的图，记 derivedFrom。
// 否定和反向词缀一律不借（表里 decision=no）。借来的图本行不带图注（图注例句里是词根，不是这个词）；
// 词典读侧标「词根 X + 词缀」，sentence-scene 的图连词根那句例句一起出（规划线程 12-19 验收）。
const derivedBorrows = []
const derivedTable = readJson(`${PROMPTS}/derived-borrow-v1.json`)
for (const item of derivedTable.rows) {
  if (item.decision !== 'borrow') continue
  if (!senseById.has(item.senseId)) { problems.push({ kind: 'derived-sense-missing', senseId: item.senseId }); continue }
  // 自己有图（或定了不配图）的不用借，词根有没有图都不管。
  const existing = rows.get(item.senseId)
  if (existing?.noImage || existing?.image?.display) continue
  // 词根的义项并走了就跟过去。
  const fromId = resolveSense(item.from).senseId ?? item.from
  const source = rows.get(fromId)
  if (!source?.image?.display || source.image.conceptFrom || source.image.derivedFrom || source.image.sharedFrom) { problems.push({ kind: 'derived-source-without-own-image', senseId: item.senseId, from: item.from }); continue }
  // 词根的这个意思分成单独的词条（determined）后，determination 和它同一个词根，照样能借。
  const root = senseById.get(item.senseId).entry.derivedFrom
  if (root !== fromId.split('#')[0] && root !== senseById.get(fromId)?.entry.derivedFrom) { problems.push({ kind: 'derived-root-mismatch', senseId: item.senseId, from: item.from }); continue }
  if (!item.reason) problems.push({ kind: 'derived-borrow-without-reason', senseId: item.senseId })
  const row = rowFor(item.senseId)
  if (row.image) row.otherImages.push({ ...row.image, caption: row.caption })
  const { review, movedFrom, replacedSense, fromWord, teachingSense, ...rest } = source.image
  const alt = rest.alt && !new RegExp(`\\b${source.headword}\\b`, 'i').test(rest.alt) && !/^配图：/.test(rest.alt) ? rest.alt : null
  row.image = { ...rest, alt, wordBooks: false, derivedFrom: fromId, derivedAffixes: item.affix.split('+'), displayReason: 'derived-borrow' }
  row.caption = null
  derivedBorrows.push(item.senseId)
}

// ---------- 3. 分词形容词义的实际词形 ----------
// 词典义项有 form 字段就用它（BUB-518 加）；没有时从真题例句里数：形容词义、词条有分词形式（或释义括号里写了词形），
// 真题例句一半以上用的是同一个分词形式。
export function inferForm(entry, sense) {
  if (sense.form) return sense.form
  if (!/^adj/.test(sense.pos || '') || entry.kind === 'phrase') return null
  const candidates = new Set((entry.forms || []).filter((f) => (f.tags || []).includes('participle')).map((f) => f.form.toLowerCase()))
  const paren = [...String(sense.glossZh).matchAll(/[（(]([a-z-]+)[）)]/g)].map((m) => m[1].toLowerCase())
  for (const p of paren) candidates.add(p)
  candidates.delete(entry.headword.toLowerCase())
  if (!candidates.size) return null
  const counts = new Map()
  let total = 0
  for (const example of sense.examples || []) {
    if (example.tier !== 'gaokao') continue
    total += 1
    const text = example.text.toLowerCase()
    const target = example.target ? text.slice(example.target.start, example.target.end) : ''
    let hit = candidates.has(target) ? target : null
    if (!hit) for (const form of candidates) if (new RegExp(`\\b${form}\\b`).test(text)) { hit = form; break }
    if (hit) counts.set(hit, (counts.get(hit) || 0) + 1)
  }
  const top = [...counts].sort((a, b) => b[1] - a[1])[0]
  if (top && top[1] * 2 >= total) return top[0]
  return paren[0] && paren[0] !== entry.headword.toLowerCase() ? paren[0] : null
}

const forms = new Map()
for (const { entry, sense } of senseById.values()) {
  if (has(redirects, entry.entryId) || has(movesFile.moves, sense.senseId)) continue
  const form = inferForm(entry, sense)
  if (form) forms.set(sense.senseId, form)
}
for (const [senseId, form] of forms) {
  const { sense } = senseById.get(senseId)
  // 只给真题考过的或已有资产的义项记，表不至于收进一堆没人看的行。
  if ((sense.counts?.gaokao || 0) > 0 || rows.has(senseId)) rowFor(senseId).form = form
}

// ---------- 3.9 短语图注加粗整条短语（批次原稿有的只粗一个词，图从单词挪到短语以后也一样） ----------
const wordForms = createFormIndex(otter.values())
for (const row of rows.values()) {
  const entry = otter.get(row.entryId)
  if (entry?.kind !== 'phrase') continue
  for (const holder of [row, ...(row.rotation ?? [])]) {
    if (!holder.caption?.english) continue
    const { highlight, ok } = coverPhrase(entry, holder.caption, wordForms)
    // 句子里认不出这条短语：多半是图挂错了短语（play a trick 配了 played a joke on）。
    if (!ok) problems.push({ kind: 'caption-without-phrase', senseId: row.senseId, english: holder.caption.english })
    else if (highlight !== holder.caption.highlight) holder.caption = { ...holder.caption, highlight }
  }
}

// ---------- 4. 校验 ----------
for (const row of rows.values()) {
  if (!senseById.has(row.senseId)) problems.push({ kind: 'sense-missing', senseId: row.senseId })
  if (has(redirects, row.entryId)) problems.push({ kind: 'entry-redirected', senseId: row.senseId })
  if (row.noImage && row.image) problems.push({ kind: 'no-image-has-image', senseId: row.senseId })
  if (row.image?.display && row.image.mode === 'sentence-scene' && !row.caption && !row.image.conceptFrom && !row.image.derivedFrom) problems.push({ kind: 'scene-without-caption', senseId: row.senseId })
  if (row.image?.conceptFrom) {
    // 借来的图：被借的义项要有能显示的、自己的图（不是借来的），同词性，组里写了 borrowable；借的是钉住的那张文件
    // （被借义项的主图，或它被 v3 升掉、收进 otherImages 的 Koboyo 主图）。
    const from = rows.get(row.image.conceptFrom)
    const group = conceptGroups.get(row.image.conceptId)
    const pinned = (group?.borrowable ?? []).find((b) => b.image === from?.senseId && b.members.includes(row.senseId))?.file
    const sameFile = from?.image?.file === row.image.file || from?.otherImages?.some((o) => o.file === row.image.file && o.displayReason === 'koboyo-replaced-by-v3')
    const ok = from?.image?.display && !from.image.conceptFrom && sameFile && pinned === row.image.file && from.pos === row.pos
      && group?.members.includes(row.senseId) && listedBorrowers(group, from.senseId).includes(row.senseId)
    if (!ok) problems.push({ kind: 'concept-borrow-invalid', senseId: row.senseId, from: row.image.conceptFrom })
  }
  if (row.image?.derivedFrom) {
    const from = rows.get(row.image.derivedFrom)
    if (!from?.image?.display || from.image.conceptFrom || from.image.derivedFrom || from.image.file !== row.image.file || row.caption) problems.push({ kind: 'derived-borrow-invalid', senseId: row.senseId, from: row.image.derivedFrom })
  }
  if (row.image?.sharedFrom) {
    // 共用的图：图注必须是自己的，高亮里要看得到词条本身（按词头每个词的前两个字母认，容得下变形；sth、sb、do sth、括号不算）。
    const shown = (row.caption?.highlight ?? '').toLowerCase()
    const words = row.headword.toLowerCase().replace(/\([^)]*\)|\bdo(?:ing)? sth\b/g, ' ').split(/[^a-z']+/).filter((w) => w && !['sth', 'sb', 'one', "one's", 'oneself'].includes(w))
    const missing = words.filter((w) => !shown.split(/[^a-z']+/).some((t) => t.startsWith(w.slice(0, 2))) && !sharedTable.rows.find((r) => r.senseId === row.senseId)?.irregular)
    if (!row.caption || missing.length) problems.push({ kind: 'shared-caption-without-headword', senseId: row.senseId, highlight: shown, missing })
  }
  if (row.image?.set && !publicFile(row.image.set, row.image.file)) problems.push({ kind: 'file-missing', senseId: row.senseId, file: `${row.image.set}/${row.image.file}` })
  if (row.caption && row.caption.highlight && !row.caption.english.toLowerCase().includes(String(row.caption.highlight).toLowerCase())) {
    problems.push({ kind: 'caption-highlight-missing', senseId: row.senseId, highlight: row.caption.highlight })
  }
}

// 轮换图（第二版）：主图要能显示；轮换图 v3 画风、标签是批次写的、有例句；例句和场景类别跟主图、彼此都不同。
for (const row of rows.values()) {
  if (!row.rotation?.length) continue
  if (!row.image?.display || row.image.conceptFrom) problems.push({ kind: 'rotation-without-own-primary', senseId: row.senseId })
  const examples = new Set(row.caption?.exampleId ? [row.caption.exampleId] : [])
  const englishes = new Set(row.caption ? [row.caption.english] : [])
  const scenes = new Set(row.image?.scene ? [row.image.scene] : [])
  for (const image of row.rotation) {
    if (image.style !== 'eqb-v3') problems.push({ kind: 'rotation-not-v3', senseId: row.senseId, file: image.file })
    if (image.tagSource === 'inferred') problems.push({ kind: 'rotation-tags-inferred', senseId: row.senseId, file: image.file })
    if (!publicFile(image.set, image.file)) problems.push({ kind: 'file-missing', senseId: row.senseId, file: `${image.set}/${image.file}` })
    if (row.image && image.file === row.image.file) problems.push({ kind: 'rotation-same-as-primary', senseId: row.senseId, file: image.file })
    const key = image.caption.exampleId
    if ((key && examples.has(key)) || englishes.has(image.caption.english)) problems.push({ kind: 'rotation-same-example', senseId: row.senseId, file: image.file })
    if (scenes.has(image.scene)) problems.push({ kind: 'rotation-same-scene', senseId: row.senseId, file: image.file, scene: image.scene })
    if (key) examples.add(key)
    englishes.add(image.caption.english)
    scenes.add(image.scene)
  }
}

// ---------- 5. 统计 ----------
const list = [...rows.values()].sort((a, b) => a.senseId.localeCompare(b.senseId))
for (const row of list) { if (!row.otherImages.length) delete row.otherImages; row.words.sort() }
const allImages = list.flatMap((row) => [row.image, ...(row.rotation ?? [])].filter(Boolean))
let examSenses = 0
let examPhraseSenses = 0
for (const { entry, sense } of senseById.values()) {
  if (has(redirects, entry.entryId) || has(movesFile.moves, sense.senseId)) continue
  if ((sense.counts?.gaokao || 0) > 0) { examSenses += 1; if (entry.kind === 'phrase') examPhraseSenses += 1 }
}
const shown = list.filter((row) => row.image?.display)
const exam = (row) => row.counts.gaokao > 0
const stats = {
  rows: list.length,
  withImage: list.filter((row) => row.image).length,
  withDisplayableImage: shown.length,
  examSenses,
  examPhraseSenses,
  examSensesWithImage: list.filter((row) => exam(row) && row.image).length,
  examSensesWithDisplayableImage: shown.filter(exam).length,
  examPhraseSensesWithDisplayableImage: shown.filter((row) => exam(row) && otter.get(row.entryId)?.kind === 'phrase').length,
  displayableImageOnZeroCountSense: shown.filter((row) => !exam(row)).length,
  bySource: Object.fromEntries(Object.entries(Object.groupBy(shown, (row) => row.image.source)).map(([k, v]) => [k, v.length])),
  pendingWordBookRegistration: shown.filter((row) => !row.image.wordBooks).length,
  noImage: list.filter((row) => row.noImage).length,
  formSenses: list.filter((row) => row.form).length,
  rotationImages: list.reduce((n, row) => n + (row.rotation?.length ?? 0), 0),
  sensesWithRotation: list.filter((row) => row.rotation?.length).length,
  primaryAndRotationByStyle: Object.fromEntries(Object.entries(Object.groupBy(allImages, (image) => image.style)).map(([k, v]) => [k, v.length])),
  primaryAndRotationByPeople: Object.fromEntries(Object.entries(Object.groupBy(allImages, (image) => image.people ?? 'unknown')).map(([k, v]) => [k, v.length])),
  primaryAndRotationByScene: Object.fromEntries(Object.entries(Object.groupBy(allImages, (image) => image.scene ?? 'unknown')).map(([k, v]) => [k, v.length])),
  tagsFromBatch: allImages.filter((image) => image.tagSource === 'batch').length,
  conceptBorrowed: conceptBorrows.length,
  derivedBorrowed: derivedBorrows.length,
  sharedImages: sharedImages.length,
  koboyoReplacedByV3: koboyoReplaced,
  promotePending: promotePending.length,
  captionReviewWaiting: captionReviewWaiting.length,
  conceptBorrowCandidates: conceptBorrowCandidates.length,
  problems: problems.length,
}

const head = {
  schemaVersion: 'sense-assets-v2',
  version: VERSION,
  note: '按獭獭词典义项编号记的图、图注例句、录音，词典词条页和背词共用。image + caption 是主图（词典只出主图）；rotation 是轮换图（背词轮换、看图选词），每张自带 caption。每张图带 style 画风、people 有没有人、scene 场景类别、tagSource（batch 批次写的 / reviewed 看真图写的 / inferred 推的）。图路径 = imageBasePath/image.set/image.file；image.display 为 false 的不给学生看。caption 是图注（自写已批例句），真题例句不在这里，由词典服务按义项另列。image.wordBooks 为 false 的图词书构建暂不取（重画批次等词书线程登记）。form 是分词形容词义在真题里的实际词形，卡片词头用它。image.derivedFrom 是透明派生词借的词根义项的图（derived-borrow-v1.json 逐条判过）；image.conceptFrom 是借同概念组另一义项的图（只借组里写了 borrowable 的）；image.sharedFrom 是和同义的另一义项共用一张图、配自己的图注（shared-images-v1.json 逐条写）；conceptBorrowCandidates 是还没批的 direct-sense 候选。生成：node scripts/sense-assets/build-sense-assets.mjs。',
  imageBasePath: VISUAL_BASE,
  scenes: SCENES,
  stats,
  problems,
  warnings,
  conceptBorrowCandidates,
}
const text = `${JSON.stringify(head, null, 1).replace(/\n}$/, '')},\n "rows": [\n${list.map((row) => JSON.stringify(row)).join(',\n')}\n ]\n}\n`

const outUrl = new URL(OUT_REL, ROOT)
if (CHECK) {
  const current = existsSync(outUrl) ? readFileSync(outUrl, 'utf8') : ''
  if (current !== text) { console.error(`${OUT_REL} 和重新生成的不一致：先跑 node scripts/sense-assets/build-sense-assets.mjs`); process.exit(1) }
  if (problems.length) { console.error(`义项资产表有 ${problems.length} 处问题`, problems.slice(0, 20)); process.exit(1) }
  console.log('sense-assets ok', JSON.stringify(stats))
} else {
  writeFileSync(outUrl, text)
  console.log(JSON.stringify(stats, null, 1))
  if (problems.length) console.log('problems', JSON.stringify(problems.slice(0, 40), null, 1))
}
