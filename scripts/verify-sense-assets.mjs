#!/usr/bin/env node
// 义项资产表（BUB-519，第二版 BUB-545）：生成的表、下一批排队和重新生成的一致，校验无问题（词书卡片的 --check 要 50 秒，不放这里，
// 改了资产表后本地跑 node scripts/word-books/build-word-books.mjs --check）；
// 词条接口只给能显示的图，表没读好之前不带图、不阻塞。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { coverPhrase, createFormIndex } from './sense-assets/phraseHighlight.mjs'
import { compactSenseAssets, createSenseAssets, dedupeEntryAssets } from '../server/paper-dictionary/senseAssets.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
// 过生词配图覆盖表也从词书生成，一并核对（读库换图的行为在 scripts/verify-vocabulary-visual-overrides.mjs，过生词冻结不进日常 CI）。
for (const script of ['scripts/sense-assets/build-sense-assets.mjs', 'scripts/sense-assets/build-next-queue.mjs', 'scripts/word-books/build-vocabulary-visuals.mjs']) {
  execFileSync(process.execPath, [script, '--check'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] })
}

{
  // 短语的学段跟着它的单词走；短语和短语的互相指引（come up / come up with，BUB-552）不许把初中短语推成超纲。
  const queueText = readFileSync(new URL('../data/vocabulary/word-books/image-prompts/next-queue-v1.json', import.meta.url), 'utf8')
  const stages = new Map(Object.values(JSON.parse(queueText)).filter(Array.isArray).flat()
    .filter(item => item?.senseId && item.stage).map(item => [item.senseId, item.stage]))
  for (const senseId of ['w:come-up#s1', 'w:end-up#s1', 'w:a-lot#s1', 'w:a-bit#s1']) {
    assert.equal(stages.get(senseId), 'junior', `${senseId} 的学段`)
  }
}

{
  // 短语图注加粗整条短语（BUB-714）：夹着宾语的连宾语一起粗；开头的 be 不强求；句子里没有这条短语要报（图挂错了短语）。
  const forms = createFormIndex([{ headword: 'blow', forms: [{ form: 'blew' }] }, { headword: 'play' }, { headword: 'mistake' }])
  const phrase = (headword, tokens, separable = false) => ({ kind: 'phrase', headword, pattern: { tokens, separable, alternatives: [] } })
  const sb = { slot: 'sb' }
  for (const [entry, english, was, want] of [
    [phrase('blow sb away', ['blow', sb, 'away'], true), 'Her voice blew us all away.', 'blew', 'blew us all away'],
    [phrase('memory card', ['memory', 'card']), 'The memory card is full.', 'card', 'memory card'],
    [phrase('be good for', ['be', 'good', 'for']), 'Fruit is good for you.', 'good for', 'good for'],
    [phrase('make a mistake', ['make', 'a', 'mistake']), 'Everyone makes mistakes.', 'makes mistakes', 'makes mistakes'],
    [phrase('play a trick on sb', ['play', 'a', 'trick', 'on', sb]), 'He played a joke on his sister.', 'played a joke on', null],
  ]) {
    const got = coverPhrase(entry, { english, highlight: was }, forms)
    assert.equal(got.ok ? got.highlight : null, want, `${entry.headword}：${english}`)
  }
}

const table = {
  imageBasePath: '/v',
  rows: [
    { senseId: 'w:a#s1', image: { display: true, set: 's', file: 'a.svg', width: 1024, height: 768, mode: 'sentence-scene', alt: '甲' },
      caption: { english: 'An a.', chinese: '一个甲。', highlight: 'a', source: 'owner-approved-new' } },
    { senseId: 'w:b#s1', image: { display: false, set: 's', file: 'b.svg', mode: 'direct-sense' }, caption: null },
    { senseId: 'w:c#s1', image: { display: true, set: null, file: 'c.svg', mode: 'direct-sense' }, caption: null },
    { senseId: 'w:d#s1', image: null, caption: { english: 'D.', chinese: '丁。' }, noImage: { by: 'owner' } },
  ],
}
const compact = compactSenseAssets(table)
assert.deepEqual([...compact.keys()], ['w:a#s1'], '只给能显示、有文件的图')
assert.deepEqual(compact.get('w:a#s1'), {
  image: { src: '/v/s/a.svg', width: 1024, height: 768, mode: 'sentence-scene', alt: '甲' },
  caption: { english: 'An a.', chinese: '一个甲。', highlight: 'a' },
})

let release
const pending = new Promise(resolve => { release = resolve })
const assets = createSenseAssets({ file: 'x', read: () => pending.then(() => JSON.stringify(table)), logger: { warn() { throw new Error('no warn') } } })
assert.equal(assets.of('w:a#s1'), null, '没读好之前不带图')
release()
await assets.load()
assert.equal(assets.of('w:a#s1').image.src, '/v/s/a.svg')
assert.equal(assets.of('w:b#s1'), null)

{
  // BUB-559: the sliced parse equals JSON.parse on the shipped file, takes its line-by-line path, and never does it all in one step.
  const { senseTableSteps } = await import('../server/paper-dictionary/senseAssets.mjs')
  const text = readFileSync(new URL('../server/paper-dictionary/otter-data/sense-assets-v2.json', import.meta.url), 'utf8')
  const steps = senseTableSteps(text)
  let count = 0
  for (;;) {
    const { done, value } = steps.next()
    if (done) { assert.deepEqual(value, JSON.parse(text)); break }
    count += 1
  }
  assert.ok(count > 50, `sense table parsed in ${count} steps`)
  const plain = senseTableSteps(JSON.stringify({ rows: [{ senseId: 'a' }] })).next()
  const spread = senseTableSteps(JSON.stringify({ rows: [{ senseId: 'a' }] }, null, 1))
  let whole = spread.next()
  while (!whole.done) whole = spread.next()
  assert.deepEqual(whole.value, { rows: [{ senseId: 'a' }] }, 'rows over several lines are parsed in one go, not dropped')
  assert.deepEqual([plain.done, plain.value], [true, { rows: [{ senseId: 'a' }] }])
}
const missing = createSenseAssets({ file: 'x', read: async () => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }) }, logger: { warn() { throw new Error('ENOENT 不该告警') } } })
await missing.load()
assert.equal(missing.of('w:a#s1'), null)
// 概念组借图（规划线程 12-16 PT）：借来的图在词典不带图注；同一词条里同一张图只出一次，留给自己画的义项。
const borrowed = compactSenseAssets({ imageBasePath: '/v', rows: [
  { senseId: 'w:e#s2', image: { display: true, set: 's', file: 'e.svg', mode: 'direct-sense', conceptFrom: 'w:e#s1' },
    caption: { english: 'An e.', chinese: '一个戊。', source: 'bound-example' } },
] }).get('w:e#s2')
assert.equal(borrowed.caption, null, '借来的图不带图注')
assert.equal(borrowed.image.conceptFrom, 'w:e#s1')
const own = { image: { src: '/v/s/e.svg' }, caption: null }
const lent = { image: { src: '/v/s/e.svg', conceptFrom: 'w:e#s1' }, caption: null }
assert.deepEqual(dedupeEntryAssets([{ senseId: 'w:e#s2', asset: lent }, { senseId: 'w:e#s1', asset: own }, { senseId: 'w:e#s3' }]),
  [{ senseId: 'w:e#s2' }, { senseId: 'w:e#s1', asset: own }, { senseId: 'w:e#s3' }], '同词条借来的那份去掉')

// 同义共用图（圈三，12-22 PT）：带自己的图注；同词条里和被借的义项各出一次。
const shared = compactSenseAssets({ imageBasePath: '/v', rows: [
  { senseId: 'w:h#s2', image: { display: true, set: 's', file: 'h.svg', mode: 'sentence-scene', sharedFrom: 'w:h#s1' },
    caption: { english: 'It h-ed.', chinese: '它己了。', source: 'owner-approved-new' } },
] }).get('w:h#s2')
assert.equal(shared.caption.english, 'It h-ed.', '共用的图带自己的图注')
assert.equal(shared.image.sharedFrom, 'w:h#s1')
const ownH = { image: { src: '/v/s/h.svg' }, caption: null }
assert.deepEqual(dedupeEntryAssets([{ senseId: 'w:h#s2', asset: shared }, { senseId: 'w:h#s1', asset: ownH }]).map(x => Boolean(x.asset)), [true, true], '共用的图两边都留')

// 第二版（BUB-545）：词典只出主图，轮换图不进词条接口；派生词借词根的图标明是词根的，
// sentence-scene 连词根那句例句出，direct-sense 只出图（规划线程 12-19 验收）。
const v2 = compactSenseAssets({ imageBasePath: '/v', rows: [
  { senseId: 'w:f#s1', image: { display: true, set: 's', file: 'f.svg', mode: 'direct-sense', style: 'eqb-v3', people: 'none', scene: 'home' },
    caption: { english: 'An f.', chinese: '一个己。', source: 'owner-approved-new' },
    rotation: [{ display: true, set: 's', file: 'f2.svg', mode: 'sentence-scene', style: 'eqb-v3', people: 'hands', scene: 'close-up', caption: { english: 'Another f.', chinese: '另一个己。' } }] },
  { senseId: 'w:fly#s1', image: { display: true, set: 's', file: 'f.svg', mode: 'sentence-scene', derivedFrom: 'w:f#s1', derivedAffixes: ['ly'] }, caption: null },
  { senseId: 'w:g#s1', headword: 'g', image: { display: true, set: 's', file: 'g.svg', mode: 'direct-sense' }, caption: { english: 'A g.', chinese: '一个 g。' } },
  { senseId: 'w:gish#s1', image: { display: true, set: 's', file: 'g.svg', mode: 'direct-sense', derivedFrom: 'w:g#s1', derivedAffixes: ['ish'] }, caption: null },
] })
assert.deepEqual(v2.get('w:f#s1').image, { src: '/v/s/f.svg', width: null, height: null, mode: 'direct-sense', alt: null }, '词典只出主图，不带轮换图')
assert.deepEqual(v2.get('w:fly#s1').caption, { english: 'An f.', chinese: '一个己。', highlight: null }, 'sentence-scene 借图连词根那句例句出')
assert.deepEqual(v2.get('w:fly#s1').borrowed, { root: 'f', affixes: ['ly'] })
assert.equal(v2.get('w:fly#s1').image.derivedFrom, 'w:f#s1')
assert.equal(v2.get('w:gish#s1').caption, null, 'direct-sense 借图只出图')
assert.deepEqual(v2.get('w:gish#s1').borrowed, { root: 'g', affixes: ['ish'] })
assert.equal(v2.get('w:g#s1').borrowed, undefined, '自己的图不标词根')

// 真表：conceptFrom 指向能显示的、自己的图（同文件、同词性），并且组里逐张写了 borrowable（direct-sense 只进候选）。
// borrowable 钉住批准借出的文件（file）；被借义项的主图被 v3 升掉时，借的一方仍用那张（在被借义项的 otherImages 里）。
const real = JSON.parse(readFileSync(new URL('../server/paper-dictionary/otter-data/sense-assets-v2.json', import.meta.url), 'utf8'))
const groups = new Map(JSON.parse(readFileSync(new URL('../data/vocabulary/word-books/image-prompts/sense-concepts-v1.json', import.meta.url), 'utf8')).groups
  .map(group => [group.conceptId, group]))
const rowById = new Map(real.rows.map(row => [row.senseId, row]))
for (const row of real.rows) {
  const image = row.image
  if (!image?.conceptFrom) continue
  const from = rowById.get(image.conceptFrom)
  assert.ok(from?.image?.display && !from.image.conceptFrom, `${row.senseId} 借的 ${image.conceptFrom} 要有能显示的自己的图`)
  const pin = groups.get(image.conceptId)?.borrowable?.find(b => b.image === image.conceptFrom && b.members.includes(row.senseId))
  assert.equal(pin?.file, image.file, `${row.senseId} 借的是 borrowable 里钉住的那张`)
  assert.ok(from.image.file === image.file || from.otherImages?.some(o => o.file === image.file && o.displayReason === 'koboyo-replaced-by-v3'),
    `${row.senseId} 和被借的图是同一张（主图，或被 v3 升掉的 Koboyo 主图）`)
  assert.equal(from.pos, row.pos, `${row.senseId} 和 ${image.conceptFrom} 词性相同`)
  const group = groups.get(image.conceptId)
  assert.ok(group?.borrowable?.some(b => b.image === image.conceptFrom && b.members.includes(row.senseId) && b.reason),
    `${row.senseId} 借图要在 ${image.conceptId} 里逐张写 borrowable（带理由）`)
}
// 同义共用图：被借的义项有能显示的、自己的图，借的是它的主图、轮换图，或并进来的旧义项原来那张（收在 otherImages）；例句是自己的。
for (const row of real.rows) {
  if (!row.image?.sharedFrom) continue
  const from = rowById.get(row.image.sharedFrom)
  assert.ok(from?.image?.display && !from.image.sharedFrom && !from.image.conceptFrom && !from.image.derivedFrom, `${row.senseId} 共用的 ${row.image.sharedFrom} 要有自己的图`)
  assert.ok([from.image, ...(from.rotation ?? []), ...(from.otherImages ?? [])].some(image => image.file === row.image.file && image.display), `${row.senseId} 和被借的图是同一张`)
  assert.ok(row.caption?.english && row.caption.highlight, `${row.senseId} 共用的图要有自己的图注`)
}
// 第二版字段：每张主图、轮换图都有画风、有没有人、场景类别（推不出来的记 null），轮换图的标签必须是批次写的。
assert.equal(real.schemaVersion, 'sense-assets-v2')
for (const row of real.rows) {
  for (const image of [row.image, ...(row.rotation ?? [])].filter(Boolean)) {
    assert.ok(image.style && 'people' in image && 'scene' in image && image.tagSource, `${row.senseId} ${image.file} 缺第二版标签`)
    if (image.scene !== null) assert.ok(Object.hasOwn(real.scenes, image.scene), `${row.senseId} 场景类别 ${image.scene} 不在表头 scenes 里`)
  }
  for (const image of row.rotation ?? []) assert.ok(['batch', 'reviewed'].includes(image.tagSource) && image.caption, `${row.senseId} 轮换图 ${image.file} 要有批次写的或看真图写的标签和例句`)
}
// 派生词借图：只借 derived-borrow-v1.json 里逐条写了 borrow 和理由的，图和词根那个义项是同一张。
const derived = new Map(JSON.parse(readFileSync(new URL('../data/vocabulary/word-books/image-prompts/derived-borrow-v1.json', import.meta.url), 'utf8')).rows
  .map(item => [item.senseId, item]))
for (const row of real.rows) {
  if (!row.image?.derivedFrom) continue
  const item = derived.get(row.senseId)
  assert.ok(item?.decision === 'borrow' && item.from === row.image.derivedFrom && item.reason, `${row.senseId} 借图要在 derived-borrow-v1.json 里写 borrow 和理由`)
  assert.equal(rowById.get(item.from)?.image?.file, row.image.file, `${row.senseId} 和词根 ${item.from} 是同一张图`)
  assert.equal(row.caption, null, `${row.senseId} 借来的图本行不带图注（词典读侧连词根例句出）`)
  assert.deepEqual(row.image.derivedAffixes, item.affix.split('+'), `${row.senseId} 要记词缀`)
  if (row.image.mode === 'sentence-scene') assert.ok(rowById.get(item.from)?.caption, `${row.senseId} 借的 sentence-scene 图，词根 ${item.from} 要有例句`)
}
for (const item of derived.values()) {
  if (item.code === 'NEG') assert.equal(item.decision, 'no', `${item.senseId} 否定或反向词缀不借图`)
}
// 同一词条里两个显示中的义项，主图例句不能是同一句（指导线程 12-21 PT）：同一句配两个义项，至少有一个配错了。派生词借图不带图注，不算。
{
  const owners = new Map()
  for (const row of real.rows) {
    if (!row.image?.display || !row.caption?.english) continue
    const key = `${row.entryId}|${row.caption.english.trim().toLowerCase()}`
    assert.ok(!owners.has(key), `${row.senseId} 和 ${owners.get(key)} 的主图用了同一句「${row.caption.english}」`)
    owners.set(key, row.senseId)
  }
}
// 升主图（指导线程 12-20 PT）：Koboyo 主图只升批次里标了 promotesToPrimary 的那张。硬查：每个义项最多一张标记、只标在 v3 轮换条目上；
// 升上来的主图必须是 v3、就是那张标记、而且已经画好（在该批 done.json 里，不是还没画完的重画）。
{
  const promptsDir = `${root}/data/vocabulary/word-books/image-prompts`
  // 批次里记的是当时的义项编号；义项搬走后（inquire → inquiring）标记跟着义项走，和生成器一样。
  const senseMoves = JSON.parse(readFileSync(`${root}/server/paper-dictionary/otter-data/sense-moves.json`, 'utf8')).moves
  const marks = new Map()
  for (const name of readdirSync(promptsDir).filter((f) => /^batch-\d{3}\.json$/.test(f))) {
    const batch = JSON.parse(readFileSync(`${promptsDir}/${name}`, 'utf8'))
    const doneName = name.replace('.json', '-done.json')
    const done = new Set(existsSync(`${promptsDir}/${doneName}`) ? JSON.parse(readFileSync(`${promptsDir}/${doneName}`, 'utf8')).map((d) => d.outputFile) : [])
    for (const item of batch.items ?? []) {
      if (!item.promotesToPrimary) continue
      const file = item.draw?.outputFile ?? item.outputFile
      assert.ok(item.slot === 'rotation' && item.styleVersion === 3, `${name} seq ${item.seq} 升主图标记只能标在 v3 轮换条目上`)
      const to = senseMoves[item.otterSenseId]
      // 同一词条里合并的不跟（生成器也不升那张）。
      const senseId = to && to.split('#')[0] !== item.otterSenseId.split('#')[0] ? to : item.otterSenseId
      assert.ok(!marks.has(senseId), `${senseId} 有不止一张升主图标记（${marks.get(senseId)?.file}、${file}）`)
      marks.set(senseId, { file, drawn: done.has(file), replaces: item.draw?.replaces ?? null })
    }
  }
  // 原主图挪给兄弟义项后，用 primary-caption-review-v1.json 的 promote 指定的那张轮换图顶上，同样要是画好的 v3。
  const reviewPromote = new Map((JSON.parse(readFileSync(`${promptsDir}/primary-caption-review-v1.json`, 'utf8')).promote ?? []).map((item) => [item.senseId, item.file]))
  for (const row of real.rows) {
    if (row.image?.displayReason !== 'rotation-promoted') continue
    if (reviewPromote.get(row.senseId) === row.image.file) {
      assert.equal(row.image.style, 'eqb-v3', `${row.senseId} 顶上来的主图要是 v3`)
      continue
    }
    const mark = marks.get(row.senseId)
    // 标记的那张是还没画好的重画、记了 draw.replaces 的：重画期间旧图照常当主图（旧图本身是已画好的 v3）。
    const pendingOld = mark && !mark.drawn && mark.replaces === row.image.file && row.image.displayReason === 'rotation-promoted'
    assert.ok(mark && (mark.file === row.image.file || pendingOld), `${row.senseId} 升上来的主图 ${row.image.file} 不是批次里标了 promotesToPrimary 的那张`)
    assert.ok(mark.drawn || pendingOld, `${row.senseId} 升上来的主图 ${row.image.file} 还没画好`)
    assert.equal(row.image.style, 'eqb-v3', `${row.senseId} 升上来的主图要是 v3`)
  }
}
{
  // 从原形分出来的词条（heating，BUB-789）带着旧义项的图：图注加粗的要是这个词，不能还写原形（The heat came on）。要改就在 primary-caption-review-v1.json 换句子。
  const { words } = JSON.parse(readFileSync(new URL('./paper-dictionary/word-breakdown/form-splits.json', import.meta.url), 'utf8'))
  const { rows } = JSON.parse(readFileSync(new URL('../server/paper-dictionary/otter-data/sense-assets-v2.json', import.meta.url), 'utf8'))
  const spelled = new Map(Object.entries(words).map(([word, row]) => [row.entryId ?? `w:${word}`, [word, ...row.variants ?? [], ...row.plural ? [row.plural] : []]]))
  const wrong = rows.flatMap((row) => !spelled.has(row.entryId) ? [] : [row.caption, ...(row.rotation ?? []).map((img) => img.caption)]
    .filter((caption) => caption && !(caption.highlight ?? caption.english).toLowerCase().split(/[^\p{L}-]+/u).some((word) => spelled.get(row.entryId).includes(word)))
    .map((caption) => `${row.senseId} ${caption.english}`))
  assert.deepEqual(wrong, [], '图注加粗的不是这个词头')
}
console.log('sense assets ok')

// 词图只能黑白；颜色词例外（Owner 12-18 PT）：color-word-fills-v1.json 里的图可以多一种填色，就是表里给它的那一种。
const BW = new Set(['#000', '#000000', '#fff', '#ffffff', 'none', 'black', 'white'])
const colorOf = new Map(JSON.parse(readFileSync(`${root}/data/vocabulary/word-books/image-prompts/color-word-fills-v1.json`, 'utf8')).items.map((i) => [i.file, i.color.toLowerCase()]))
const assetRows = JSON.parse(readFileSync(`${root}/server/paper-dictionary/otter-data/sense-assets-v2.json`, 'utf8')).rows
const svgFiles = new Set(assetRows.filter((r) => r.image?.display && r.image.set === 'eqb-original-svg-v2').map((r) => r.image.file))
for (const file of colorOf.keys()) assert.ok(svgFiles.has(file), `颜色词表里的 ${file} 不是能显示的词图`)
for (const file of svgFiles) {
  const svg = readFileSync(`${root}/app/public/vocabulary-assets/gaokao-frequency-v1/visuals/eqb-original-svg-v2/${file}`, 'utf8')
  const colors = new Set([...svg.matchAll(/(?:fill|stroke)\s*[=:]\s*"?\s*([^";\s>]+)/gu)].map((m) => m[1].toLowerCase()).filter((c) => !BW.has(c)))
  const allowed = colorOf.get(file)
  assert.ok(colors.size === 0 || (colors.size === 1 && colors.has(allowed)), `${file} 有黑白以外的颜色 ${[...colors]}（只有颜色词表里的图能多一种）`)
}
console.log(`word images: ${svgFiles.size} displayed eqb-original-svg-v2 files black-and-white, ${colorOf.size} color-word exceptions`)
