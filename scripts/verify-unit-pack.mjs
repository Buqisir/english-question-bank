#!/usr/bin/env node
// 单元包预制流水线：已学词口径、分级、可推断派生、改编机器检查、两张对照表的合法性。
// 不需要出现索引；只用 git 里的词条和 data/vocabulary/unit-pack/ 下的数据。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { splitSentences } from '../shared/paper-selection/segmentation.mjs'
import { TOPIC_LABEL_TAXONOMY } from '../shared/topics/topicTaxonomy.mjs'
import { createTranslationLookup, extractPaperTranslations, splitZh } from './unit-pack/translations.mjs'
import { analyzeSentence, cleanTitle, collectOccurrences, coveringPhrase, fragmentReason, normalizeCarrier, normalizePunctuation, specialPlurals, rankTopicPicks, zhKeywordOk, inferable, isMockTitle, knownAt, loadData, rejectReason, tidySentence } from './unit-pack/lib.mjs'
import { align, checkAdaptation, tokenize } from './unit-pack/checks.mjs'

// 教材词表不在仓库里，verify 用手写夹具（36 个单元块，词按字母机械挑、释义是占位）。
process.env.EQB_UNIT_PACK_TEXTBOOK ||= path.resolve('test-fixtures/unit-pack/textbook-fixture-v1.json')
const data = loadData()
const units = data.textbook.units
assert.equal(units.length, 36, '人教版 2019 共 36 个单元块（含 Welcome Unit）')
assert.deepEqual(units.map(u => u.unitKey), data.topics.units.map(u => u.unitKey), '词表和话题表单元一致')
assert.deepEqual(units.map(u => u.order), units.map((_, i) => i + 1), '教材顺序连续')

// 两张对照表：每单元一行，话题标签都在课标话题表里，考点和路线都在语法填空考点表里。
const labels = new Set(TOPIC_LABEL_TAXONOMY.map(t => t.label))
const facets = new Set(JSON.parse(readFileSync('server/paper-import-ai/grammar-fill-facets-v2.json', 'utf8')).map(f => f.facet_key))
const routes = new Map(JSON.parse(readFileSync('server/paper-import-ai/grammar-fill-similarity-v1.json', 'utf8'))
  .map(f => [f.facet_key, new Set((f.routes ?? []).map(r => (typeof r === 'string' ? r : r.route)))]))
for (const unit of units) {
  const topic = data.topics.units.find(t => t.unitKey === unit.unitKey)
  assert.ok(topic && topic.labels.length >= 1 && topic.labels.length <= 3, `${unit.unitKey} 话题 1–3 个`)
  for (const label of topic.labels) assert.ok(labels.has(label), `${unit.unitKey} 话题标签不在课标话题表：${label}`)
  const grammar = data.grammar.units.find(g => g.unitKey === unit.unitKey)
  assert.ok(grammar, `${unit.unitKey} 缺语法对照`)
  assert.ok(['direct', 'partial', 'none'].includes(grammar.coverage))
  assert.equal(grammar.coverage === 'none', grammar.targets.length === 0, `${unit.unitKey} none 才没有考点`)
  for (const t of grammar.targets) {
    assert.ok(facets.has(t.facetKey), `${unit.unitKey} 考点不存在：${t.facetKey}`)
    for (const r of t.routes ?? []) assert.ok(routes.get(t.facetKey)?.has(r), `${unit.unitKey} 路线不存在：${t.facetKey} ${r}`)
    // voice / tense 是语法单空题库 items 接口的筛选参数，只有谓语动词的空有。
    if (t.voice != null) assert.ok(['passive', 'active'].includes(t.voice) && t.facetKey.includes('verb.finite'), `${unit.unitKey} voice 不对：${t.voice}`)
    if (t.tense != null) assert.ok(['present', 'past', 'progressive', 'present-perfect', 'past-perfect', 'other'].includes(t.tense), `${unit.unitKey} tense 不对：${t.tense}`)
  }
}

// 已学词：学到 Unit 1 时含义务教育词和 Welcome Unit、Unit 1 的词，不含 Unit 2 的词。
const u1 = knownAt(data, 2)
assert.ok(u1.entries.size > 1600 && u1.entries.size < 1800, `Unit 1 已学词条 ${u1.entries.size}`)
assert.ok(u1.entries.has(units[1].items[0].entryId) && u1.entries.has(units[0].items[0].entryId))
const u2word = units[2].items.find(i => i.entryId && !i.isPhrase && !u1.entries.has(i.entryId) && !data.entries.get(i.entryId)?.yiwuLists?.length)
assert.ok(u2word, 'Unit 2 有不在已学范围里的词')
assert.ok(knownAt(data, 3).entries.has(u2word.entryId))

// 可推断派生：只认表里的词缀。
assert.deepEqual(inferable('recently', u1, data.affixes), { base: 'recent', affix: '-ly' })
assert.deepEqual(inferable('happiness', u1, data.affixes), { base: 'happy', affix: '-ness' })
assert.equal(inferable('blorptastic', u1, data.affixes), null)
assert.equal(inferable('career', u1, data.affixes, data.entries), null, '-er 不在名单里')
assert.equal(inferable('elderly', u1, data.affixes, data.entries), null, 'elderly 是形容词，不是 elder 加 -ly')

// 句子整理、卷名
assert.deepEqual(tidySentence('● Teachers should model good behavior.', { start: 28, end: 36 }), { text: 'Teachers should model good behavior.', at: { start: 26, end: 34 } })
assert.deepEqual(tidySentence('They want a meal.This one factor matters.', { start: 22, end: 28 }), { text: 'This one factor matters.', at: { start: 5, end: 11 } })
assert.equal(cleanTitle({ paperId: 'paper-zj-2024-jan', title: 'source', shortTitle: '2024 source', year: 2024 }), '2024 浙江 1 月')
assert.equal(cleanTitle({ paperId: 'p', shortTitle: '2022 新课标II-答案版', year: 2022 }), '2022 新课标 II 卷')
assert.equal(cleanTitle({ paperId: 'p', shortTitle: '2021 新课标Ⅰ卷', year: 2021 }), '2021 新课标 I 卷')
assert.equal(cleanTitle({ paperId: 'paper-gaokao-2021-i', shortTitle: '2021 2021年普通高等学校招生全国统一考试英语', year: 2021 }), '2021 新高考 I 卷')
assert.equal(cleanTitle({ paperId: 'paper-gaokao-2022-i', shortTitle: '2022 新高考 I 卷', year: 2022 }), '2022 新高考 I 卷', '卷面原名不改')
assert.equal(cleanTitle({ paperId: 'paper-gaokao-2022-national-a', shortTitle: '2022 全国甲卷', year: 2022 }), '2022 全国甲卷')
// 标点规范化：弯引号成对、原卷中文括号注改成「word (中文)」，偏移跟着重算。
assert.equal(normalizePunctuation('"We can finally go home,” she said.').text, '“We can finally go home,” she said.')
assert.equal(normalizePunctuation("He said 'don't' twice.").text, 'He said ‘don’t’ twice.')
{
  const raw = 'A torch（手电筒）along with suitable clothing is essential.'
  const at = w => ({ surface: w, start: raw.indexOf(w), end: raw.indexOf(w) + w.length })
  const c = { text: raw, target: at('suitable'), notes: [at('essential')], hints: [] }
  normalizeCarrier(c)
  assert.equal(c.text, 'A torch (手电筒) along with suitable clothing is essential.')
  assert.equal(Array.from(c.text).slice(c.target.start, c.target.end).join(''), 'suitable')
  assert.equal(Array.from(c.text).slice(c.notes[0].start, c.notes[0].end).join(''), 'essential')
  const t = { text: "A teen's day.", target: { surface: 'day', start: 9, end: 12 }, notes: [{ surface: "teen's", start: 2, end: 8 }], hints: [] }
  normalizeCarrier(t)
  assert.equal(t.notes[0].surface, 'teen’s', '加注词形跟着改')
  assert.equal(normalizePunctuation('A torch (手电筒) along with it.').text, 'A torch (手电筒) along with it.', '已是高考样式不动')
  assert.equal(normalizePunctuation('the word torch（手电筒）.').text, 'the word torch (手电筒).')
}
// 第三轮（12-10 Fable）：段首 Paragraph 前缀、模拟卷标题、专项表复数、不成句片段、短语只归短语。
{
  const c = { text: 'Paragraph 2: The room went quiet, eyes turning to the door.', target: { surface: 'quiet', start: 27, end: 32 }, notes: [], hints: [] }
  normalizeCarrier(c)
  assert.equal(c.text, 'The room went quiet, eyes turning to the door.')
  assert.equal(Array.from(c.text).slice(c.target.start, c.target.end).join(''), 'quiet')
}
assert.equal(cleanTitle({ paperId: 'paper-mock-x', shortTitle: '2024 2025 某省九校联考第一次联考', year: 2025 }), '2025 某省九校联考第一次联考')
assert.equal(cleanTitle({ paperId: 'paper-mock-x', shortTitle: '2026 某省适应性考试(A1 组合版)', year: 2026 }), '2026 某省适应性考试')
assert.equal(cleanTitle({ paperId: 'paper-mock-x', shortTitle: '2026 某某+联盟(某省名校研究联盟)第三次诊断', year: 2026 }), '2026 某某+联盟第三次诊断')
assert.equal(cleanTitle({ paperId: 'paper-mock-x', shortTitle: '2025 2026 某中学适应性月考卷(三)', year: 2026 }), '2026 某中学适应性月考卷(三)', '序号括号保留')
assert.ok(specialPlurals(['second', 'hundred', 'monday', 'roll', 'party']).join() === 'seconds,hundreds,mondays', '专项表只给数词、月份、星期、民族加复数')
assert.ok(knownAt(data, 2).forms.has('seconds') || data.textbook.yiwuSpecialForms.every(f => f !== 'second'))
assert.equal(fragmentReason('A Grand Prize: £800 for the Best Entry; £200 for each Runner-up.', data), 'colon-list')
assert.equal(fragmentReason('Afternoon tea in the garden on a sunny day.', data), 'no-finite-verb')
assert.equal(fragmentReason('Please pay the fee at least a week in advance.', data), null)
{
  const t = 'Please pay the fee at least a week in advance.'
  const i = t.indexOf('advance')
  assert.equal(coveringPhrase(t, { start: i, end: i + 7 }, data, 'w:advance')?.entryId, 'w:in-advance', 'advance 在 in advance 里只归短语')
  assert.equal(coveringPhrase(t, { start: i, end: i + 7 }, data, 'w:in-advance'), null, '短语本身是目标时不算')
}
// 给中文写英文的关键词门槛、话题主标签排序
const challenge = data.entries.get('w:challenge')
assert.equal(zhKeywordOk(challenge, '从这里走到车站并不容易，但走一趟是值得的。'), false, '中文推不出 challenging')
assert.equal(zhKeywordOk(challenge, '他喜欢给自己找点挑战。'), true)
const ranked = rankTopicPicks([{ labels: ['B'], tier: 'gaokao', year: 2026 }, { labels: ['A', 'C'], tier: 'gaokao', year: 2020 }], ['A', 'B', 'C'])
assert.deepEqual(ranked.map(r => [r.labels[0], r.role]), [['A', 'main'], ['B', 'alt']])
assert.equal(rankTopicPicks([{ labels: ['B'], tier: 'gaokao', year: 2026 }], ['A', 'B'])[0].role, 'alt', '没命中主标签只能当备选')
assert.ok(isMockTitle('26.3重庆市巴蜀中学高三月考（七）英语试卷'))

// 分级：原卷自带中文注的词不算超进度；后面单元才学的词算超进度。夹具词表不含 suitable、confused，这里手动当作已学。
const u1s = { ...u1, entries: new Set([...u1.entries, 'w:suitable', 'w:confused']), forms: new Set([...u1.forms, 'suitable', 'confused']) }
const torch = analyzeSentence('A torch (手电筒) along with suitable clothing is essential for walking in the dark.', data, u1s)
assert.ok(torch.tokens.some(t => t.surface === 'torch' && t.status === 'glossed'))
assert.ok(['clothing', 'essential'].every(w => torch.beyond.some(b => b.surface === w)) && !torch.beyond.some(b => b.surface === 'torch'), '超进度词对、原卷注过的不算')
assert.equal(torch.level, 'B')
assert.equal(analyzeSentence('I was confused: Is there something wrong with this kid?', data, u1s).level, 'A')
const names = analyzeSentence('Henning Noske, the editor of the paper, said he was happy.', data, u1s)
assert.ok(names.tokens.filter(t => t.status === 'proper').length >= 2, '连着大写的词按专名')
assert.equal(analyzeSentence('He recently finished it in the mid-1990s with great happiness.', data, u1s).level, 'A', '可推断和数字不算超进度')

// 选句筛选
assert.equal(rejectReason('The very first Federal Duck Stamp was designed by J.', 10), 'cut-at-initial')
assert.equal(rejectReason('He was __21__ to see the result of the long test.', 10), 'gap')
assert.equal(rejectReason('Short one.', 2), 'too-short')

// 改编检查 1–4
const sentence = 'A torch (手电筒) along with suitable clothing is essential for walking in the dark.'
const span = word => { const start = [...sentence.slice(0, sentence.indexOf(word))].length; return { surface: word, start, end: start + word.length } }
const task = { taskId: 't', unitOrder: 2, sentence, target: span('suitable'), beyondTokens: [span('clothing'), span('essential')],
  originalSid: 'x', source: { paperId: 'p' } }
const good = checkAdaptation(task, 'A torch (手电筒) along with suitable clothes is necessary for walking in the dark.', data)
assert.ok(good.checks.onlyBeyondChanged.pass && good.checks.targetKept.pass && good.checks.provenance.pass, JSON.stringify(good.checks))
const moved = checkAdaptation(task, 'A torch (手电筒) and suitable clothes are necessary when you walk at night.', data)
assert.equal(moved.checks.onlyBeyondChanged.pass, false, '动了超进度片段以外的词')
const lost = checkAdaptation(task, 'A torch (手电筒) along with proper clothes is necessary for walking in the dark.', data)
assert.equal(lost.checks.targetKept.pass, false, '目标词被换掉')
assert.equal(moved.checks.smallChange.pass, false, '改动超过三成')
assert.equal(good.checks.quoteKept.pass, true)
const qs = '“Adaptive signals can help,” says Alex, a researcher at the university.'
const qspan = word => { const start = [...qs.slice(0, qs.indexOf(word))].length; return { surface: word, start, end: start + word.length } }
const qtask = { ...task, sentence: qs, target: qspan('university'), beyondTokens: [qspan('Adaptive'), qspan('researcher')] }
assert.equal(checkAdaptation(qtask, '“Smart signals can help,” says Alex, a scientist at the university.', data).checks.quoteKept.pass, false, '引号里的话被改')
assert.equal(checkAdaptation(qtask, '“Adaptive signals can help,” says Alex, a scientist at the university.', data).checks.quoteKept.pass, true)
const { map } = align(tokenize('a b c d'), tokenize('a x c d'))
assert.deepEqual(map, [0, -1, 2, 3])
// 句级译文
assert.deepEqual(splitZh('他来了。“你好！”她说。最后一句'), ['他来了。', '“你好！”', '她说。', '最后一句'])
const tx = extractPaperTranslations('p1', {
  'reading-choice-analysis-v1.json': { paperId: 'p1', groups: { g1: { teachingContent: { schemaVersion: 'objective-teaching-content-v1', sourceTextId: 's',
    translation: { textId: 't', paragraphs: [{ paragraphId: 'tp1', sourceParagraphIds: ['para1'], quote: '第一句。第二句。' }] },
    annotations: [{ kind: 'answer-evidence', sourceRanges: [{ textId: 's', paragraphId: 'para2', quote: 'The park opened in 1990.' }], translationRanges: [{ quote: '公园 1990 年开放。' }] }] } } } },
  'listening-analysis-v1.json': { paperId: 'p1', materials: { seg1: { sentences: [{ id: 3, en: 'Hi.', zh: '你好。' }] } } },
})
const zhFor = createTranslationLookup([tx])
assert.deepEqual(zhFor({ paperId: 'p1', paragraphId: 'para2', blockKind: 'paragraph' }, 'The park opened in 1990.'), { zh: '公园 1990 年开放。', method: 'annotation' })
assert.deepEqual(zhFor({ paperId: 'p1', paragraphId: 'para1', blockKind: 'paragraph', sentence: 2, sentenceCount: 2 }, 'Second one here.'), { zh: '第二句。', method: 'paragraph-split' })
assert.equal(zhFor({ paperId: 'p1', paragraphId: 'para1', blockKind: 'paragraph', sentence: 2, sentenceCount: 3 }, 'Second one here.'), null, '中英句数不等不配')
assert.deepEqual(zhFor({ paperId: 'p1', paragraphId: 'seg1', blockKind: 'transcript', sourceSentenceId: '3' }, 'Hi.'), { zh: '你好。', method: 'listening' })
// build 端到端：小索引（3 套真题 + 1 套模拟）+ 非空话题目录 + 句级译文，两种句子来源都跑，build 的每个分支本地都要走到。
// （12-10 生产运行崩在话题配套分支：本地话题目录是空的，那段代码从没跑过。）
{
  const tmp = mkdtempSync(path.join(tmpdir(), 'unit-pack-verify-'))
  try {
    const assets = path.join(tmp, 'assets')
    mkdirSync(assets)
    for (const [root, id] of [['test-fixtures/retired-paper-assets', 'paper-2025-ii'], ['test-fixtures/retired-paper-assets', 'paper-2023-i'],
      ['test-fixtures/retired-paper-assets', 'paper-zj-2024-jan'], ['app/public/paper-assets', 'paper-mock-sz-2026-m1']]) {
      symlinkSync(path.resolve(root, id), path.join(assets, id))
    }
    const indexFile = path.join(tmp, 'otter.sqlite')
    execFileSync(process.execPath, ['--no-warnings', 'scripts/paper-dictionary/otter-index/build-local.mjs', '--out', indexFile, assets], { stdio: 'pipe' })
    const db = new DatabaseSync(indexFile, { readOnly: true })
    const blocks = db.prepare("SELECT paper_id, group_id, group_type, paragraph_id, text FROM block WHERE block_kind = 'paragraph'").all()
    db.close()
    const labels = [...new Set(data.topics.units.flatMap(u => u.labels))]
    const groupMap = new Map(blocks.map(b => [b.group_id, b]))
    const catalog = { groups: [...groupMap.values()].map((b, i) => ({ paperId: b.paper_id, groupId: b.group_id,
      groupType: b.group_type === 'seven_choices' ? 'sevenChoices' : b.group_type, year: 2024, labels: [labels[i % labels.length], ...data.topics.units[0].labels] })) }
    const papers = new Map()
    for (const b of blocks) {
      if (!papers.has(b.paper_id)) papers.set(b.paper_id, { paperId: b.paper_id, pairs: [], paragraphs: [], listening: {} })
      papers.get(b.paper_id).paragraphs.push({ paragraphIds: [b.paragraph_id], zh: splitSentences(b.text).map((_, i) => `译文第${i + 1}句。`) })
      // 一半句子按讲评成对片段给（annotation，不受关键词门槛限制），走到两条来源分支。
      splitSentences(b.text).forEach((part, i) => { if (i % 2 === 0) papers.get(b.paper_id).pairs.push({ method: 'annotation', paragraphId: b.paragraph_id, en: part.text.trim(), zh: `成对译文${i + 1}。` }) })
    }
    writeFileSync(path.join(tmp, 'catalog.json'), JSON.stringify(catalog))
    writeFileSync(path.join(tmp, 'tx.json'), JSON.stringify({ papers: [...papers.values()] }))
    for (const source of ['gaokao', 'gaokao-then-mock']) {
      const out = path.join(tmp, source)
      execFileSync(process.execPath, ['--no-warnings', 'scripts/unit-pack/build.mjs', '--index', indexFile, '--out', out, '--units', 'b1-welcome,b1-u1',
        '--audience', 'staff', '--sentence-source', source, '--topic-catalog', path.join(tmp, 'catalog.json'), '--translations', path.join(tmp, 'tx.json'),
        '--gloss-tasks', path.join(tmp, `g-${source}.jsonl`), '--adapt-tasks', path.join(tmp, `a-${source}.jsonl`)], { stdio: 'pipe' })
      const pack = JSON.parse(readFileSync(path.join(out, 'b1-u1.json'), 'utf8'))
      assert.equal(pack.topics.picks.status, 'ok', source)
      assert.ok(pack.topics.picks.reading.items.length > 0, `${source}: 话题配套有阅读`)
      assert.ok(pack.topics.picks.reading.items.every(r => source !== 'gaokao' || r.tier === 'gaokao'), `${source}: 只真题时不出模拟卷`)
      assert.ok(['ok', 'none', 'needs-labels'].includes(pack.topics.picks.listening.status))
      assert.equal(pack.zh.status, 'ok')
      assert.ok(pack.summary.exercises.zh > 0, `${source}: 有给中文写英文题`)
      assert.ok(pack.words.flatMap(w => w.exercises.zh).every(z => z.zh && z.answer && z.text.includes(z.answer)), `${source}: 中文题齐全`)
      const sentences = pack.words.flatMap(w => [...w.contexts, ...w.exercises.blank, ...w.exercises.form, ...w.exercises.zh])
      assert.ok(sentences.every(c => c.source?.groupType !== 'errorCorrection' && !/error-correction/.test(c.source?.groupId ?? '')), `${source}: 不取短文改错原文`)
      // 每道题自带句子：原文、目标词偏移对得上答案、出处带卷号和题组（一键出纸不再回 contexts 找）。
      const allEx = pack.words.flatMap(w => [...w.exercises.blank, ...w.exercises.form, ...w.exercises.zh])
      assert.ok(allEx.length > 0 && pack.words.some(w => w.exercises.form.length || w.exercises.blank.length), `${source}: 有挖空/变形题`)
      for (const ex of allEx) {
        assert.equal(Array.from(ex.text).slice(ex.target.start, ex.target.end).join(''), ex.answer, `${source}: 题目自带目标词偏移 ${ex.sid}`)
        assert.ok(ex.source?.paperId && ex.source.groupId && ex.source.shortTitle && Array.isArray(ex.notes) && ex.level, `${source}: 题目自带出处和加注 ${ex.sid}`)
      }
      assert.ok(pack.words.flatMap(w => w.contexts).every(c => !('zhPair' in c)), '内部字段不进包')
      if (source === 'gaokao') assert.ok(pack.words.flatMap(w => w.contexts).every(c => c.source.tier !== 'mock'), '只真题')
      // build 登记的加注待办 = 取回后本地按包重算的待办（只登记进了包的句子）。
      writeFileSync(path.join(tmp, 'empty.jsonl'), '')
      execFileSync(process.execPath, ['--no-warnings', 'scripts/unit-pack/apply-glosses.mjs', '--packs', out, '--glosses', path.join(tmp, 'empty.jsonl'), '--tasks', path.join(tmp, `re-${source}.jsonl`)], { stdio: 'pipe' })
      const keysOf = f => readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l).key).sort()
      assert.deepEqual(keysOf(path.join(tmp, `g-${source}.jsonl`)), keysOf(path.join(tmp, `re-${source}.jsonl`)), `${source}: 加注待办只含包里的句子`)
      // refine-packs 放最后：规范化后偏移仍对得上，跑两遍结果不变；改编句进挖空题（夹具里手放一句改编）。
      {
        const raw = JSON.parse(readFileSync(path.join(out, 'b1-u1.json'), 'utf8'))
        const w = raw.words.find(x => x.contexts.length && !x.isPhrase)
        w.contexts.push({ ...w.contexts[0], sid: 'adapted-fixture', level: 'adapted', label: '改编', original: { text: w.contexts[0].text, sid: w.contexts[0].sid }, checks: {}, models: {} })
        writeFileSync(path.join(out, 'b1-u1.json'), JSON.stringify(raw))
      }
      execFileSync(process.execPath, ['--no-warnings', 'scripts/unit-pack/refine-packs.mjs', '--packs', out], { stdio: 'pipe' })
      const once = readFileSync(path.join(out, 'b1-u1.json'), 'utf8')
      execFileSync(process.execPath, ['--no-warnings', 'scripts/unit-pack/refine-packs.mjs', '--packs', out], { stdio: 'pipe' })
      assert.equal(readFileSync(path.join(out, 'b1-u1.json'), 'utf8'), once, `${source}: refine 可重复跑`)
      const refined = JSON.parse(once)
      assert.ok(refined.words.some(w => w.exercises.blank.some(b => b.sid === 'adapted-fixture' && b.label === '改编' && b.original?.text)), `${source}: 改编句进挖空题`)
      for (const c of refined.words.flatMap(w => [...w.contexts, ...w.exercises.blank, ...w.exercises.form, ...w.exercises.zh])) {
        const cps = Array.from(c.text)
        assert.equal(cps.slice(c.target.start, c.target.end).join('').toLowerCase(), c.target.surface.toLowerCase(), `${source}: refine 后目标词偏移 ${c.sid}`)
        for (const n of c.notes) assert.equal(cps.slice(n.start, n.end).join(''), n.surface, `${source}: refine 后加注偏移 ${c.sid}`)
        assert.ok(!/["（）]/u.test(c.text), `${source}: refine 后没有直引号和全角括号 ${c.text}`)
      }
    }
    // 短文改错题组（原文是故意设的病句）：一组按生产写法 group_type=errorCorrection，一组只靠 group_id 含 error-correction；
    // 两组的句子都不能进语境和题目，其他题组的出现一条不少。
    {
      const base = JSON.parse(readFileSync(path.join(tmp, 'gaokao', 'b1-u1.json'), 'utf8'))
      const used = [...new Set(base.words.flatMap(w => w.contexts).map(c => c.source.groupId))]
      assert.ok(used.length >= 2, '夹具里至少两个题组有语境句')
      const [g1, g2] = used
      const items = base.words.map(w => ({ entryId: w.entryId, headword: w.headword, isPhrase: w.isPhrase }))
      const rowsOf = () => {
        const db = new DatabaseSync(indexFile, { readOnly: true })
        try { return items.flatMap(item => collectOccurrences({ db }, data, item, { audience: 'staff', tiers: ['gaokao'] }).map(r => `${item.headword}|${r.paperId}|${r.blockKey}|${r.start}|${r.groupId}`)) } finally { db.close() }
      }
      const before = rowsOf()
      const rw = new DatabaseSync(indexFile)
      rw.prepare("UPDATE block SET group_type = 'errorCorrection' WHERE group_id = ?").run(g1)
      rw.prepare("UPDATE block SET group_id = group_id || ':writing-short-error-correction' WHERE group_id = ?").run(g2)
      rw.close()
      const after = rowsOf()
      const expected = before.filter(k => !k.endsWith(`|${g1}`) && !k.endsWith(`|${g2}`))
      assert.ok(expected.length < before.length, '夹具改错题组里确有出现')
      assert.deepEqual(after.sort(), expected.sort(), '改错题组的出现全部去掉，其他题组一条不少')
      const out = path.join(tmp, 'ec')
      execFileSync(process.execPath, ['--no-warnings', 'scripts/unit-pack/build.mjs', '--index', indexFile, '--out', out, '--units', 'b1-u1',
        '--audience', 'staff', '--sentence-source', 'gaokao', '--translations', path.join(tmp, 'tx.json')], { stdio: 'pipe' })
      const pack = JSON.parse(readFileSync(path.join(out, 'b1-u1.json'), 'utf8'))
      const all = pack.words.flatMap(w => [...w.contexts, ...w.exercises.blank, ...w.exercises.form, ...w.exercises.zh])
      assert.ok(all.length > 0 && all.every(c => c.source.groupId !== g1 && !c.source.groupId.includes('error-correction')), '改错题组句子不进包')
    }
  } finally { rmSync(tmp, { recursive: true, force: true }) }
}
console.log('verify-unit-pack ok')
