#!/usr/bin/env node
// 找题页模拟卷的特色分类（BUB-570）：
//  1. 对照表：paperId 格式对、不重复、每一项都有卷；判断规则和对照表的项一一对应；每一项有图标，或在「只放文字」名单里。
//  2. 筛选：选一类等于选它下面所有项；题库里没有对照表那份卷时筛出空，不退回全部。
//  3. 新卷建议：卷名写明的才算准；没写明的、几家一起考的要人确认；高二卷不给；用固定的 322 份线上卷名回放，不连生产。
//  4. 卷名：年份后面跟「届 / 学年 / 另一个年份」时是卷名的一部分，不去；其余写法照旧去。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { applyConciergeFilters, settleSeriesFilter } from '../app/src/concierge/filters.ts'
import { YEAR_BELONGS_TO_NAME, paperHeadline } from '../app/src/concierge/paperHeadline.ts'
import { PAPER_SERIES, isPaperSeriesKey, paperInSeries } from '../shared/paper-series/paperSeries.mjs'
import { PAPER_SERIES_RULE_KEYS, matchPaperSeries, suggestPaperSeries } from '../shared/paper-series/suggestPaperSeries.mjs'
import { paperSeriesIssue } from './import-pipeline/lib-import-submit-gate.mjs'

const leaves = PAPER_SERIES.flatMap(series => series.children
  ? series.children.map(child => ({ key: `${series.id}.${child.id}`, paperIds: child.paperIds }))
  : [{ key: series.id, paperIds: series.paperIds }])

// 1. 对照表
const owner = new Map()
for (const { key, paperIds } of leaves) {
  assert.ok(paperIds.length > 0, `${key}: 一份卷都没有`)
  for (const id of paperIds) {
    assert.match(id, /^paper-[a-z0-9]+(?:-[a-z0-9]+)*$/u, `${key}: paperId 格式不对：${id}`)
    assert.ok(!owner.has(id), `${id} 同时在 ${owner.get(id)} 和 ${key}`)
    owner.set(id, key)
  }
}
assert.equal(new Set(leaves.map(leaf => leaf.key)).size, leaves.length, '系列 id 重复')
assert.deepEqual([...PAPER_SERIES_RULE_KEYS].sort(), leaves.map(leaf => leaf.key).sort(), '每个系列都要有一条新卷判断规则')
const TEXT_ONLY = ['kangde']
const iconSource = readFileSync(new URL('../app/src/concierge/SeriesIcon.tsx', import.meta.url), 'utf8')
const withIcon = [...iconSource.matchAll(/^ {2}'([a-z0-9.]+)': Series\w+,$/gmu)].map(match => match[1])
assert.deepEqual([...withIcon, ...TEXT_ONLY].sort(), leaves.map(leaf => leaf.key).sort(), '每个系列要么有图标，要么在 TEXT_ONLY 里')
console.log(`PASS 对照表：${leaves.length} 项 ${owner.size} 份卷，不重复；规则和图标都对得上`)

// 2. 筛选
const groups = [...owner.keys(), 'paper-mock-not-listed', null].map((canonicalPaperId, index) => ({ id: `g${index}`, canonicalPaperId, sourceType: 'mock_exam' }))
const pick = series => applyConciergeFilters(groups, { series }).map(group => group.canonicalPaperId)
for (const { key, paperIds } of leaves) assert.deepEqual(pick(key).sort(), [...paperIds].sort(), key)
for (const series of PAPER_SERIES) {
  assert.ok(isPaperSeriesKey(series.id))
  assert.deepEqual(pick(series.id).sort(), leaves.filter(leaf => leaf.key.split('.')[0] === series.id).flatMap(leaf => leaf.paperIds).sort(), series.id)
}
assert.equal(isPaperSeriesKey('city.nowhere'), false)
assert.equal(paperInSeries(null, 'city'), false)
assert.deepEqual(applyConciergeFilters(groups.slice(-2), { series: 'city' }), [])
// 看不见的条件不能留着起作用：换掉来源就去掉系列；有下一层的系列占着月份那一排，月份一起去掉。
assert.deepEqual(settleSeriesFilter({ sourceType: 'real_exam', series: 'city', year: 2026 }), { sourceType: 'real_exam', year: 2026 })
assert.deepEqual(settleSeriesFilter({ series: 'kangde' }), {})
assert.deepEqual(settleSeriesFilter({ sourceType: 'mock_exam', series: 'city.wenzhou', month: 3 }), { sourceType: 'mock_exam', series: 'city.wenzhou' })
assert.deepEqual(settleSeriesFilter({ sourceType: 'mock_exam', series: 'kangde', month: 3 }), { sourceType: 'mock_exam', series: 'kangde', month: 3 })
assert.deepEqual(settleSeriesFilter({ sourceType: 'real_exam', month: 3 }), { sourceType: 'real_exam', month: 3 })
console.log('PASS 筛选：一类等于它下面所有项，没有就空')

// 3. 新卷建议（卷名取自线上真实写法）
const suggest = (paperName, paperId = 'paper-mock-new') => { const { status, keys } = matchPaperSeries({ paperId, paperName }); return [status, ...keys].join(' ') }
for (const [name, expected, id] of [
  ['巴蜀中学2026届高考适应性月考卷（三）', 'sure school.bashu'],
  ['Z20⁺名校联盟（浙江省名校新高考研究联盟）2026届高三第一次联考英语试题', 'sure alliance.z20'],
  ['湖南省2026届高三九校联盟第二次联考&怀化第一次高考模拟考英语试题', 'sure alliance.jiuxiao'],
  ['2025～2026学年度苏锡常镇四市高三教学情况调研（二）英语试题', 'sure city.suxichangzhen'],
  ['2025~2026学年度武汉市部分学校高三年级九月调研考试', 'sure city.wuhan'],
  ['2026届T8高三部分重点中学4月联合测评英语试卷', 'sure alliance.t8'],
  ['杭州第二中学2026年5月高三年级适应性检测英语学科试题卷', 'sure school.hangzhou2'],
  ['重庆市康德2026年普通高等学校招生全国统一考试5月调研英语试题', 'sure kangde'],
  // 没写明：要人确认
  ['重庆市高2026届高三第八次质量检测', 'ask school.nankai'],
  ['2026年重庆高三第一次联合诊断检测英语', 'ask kangde'],
  ['2026年普通高等学校招生全国统一考试11月调研测试卷 英语试题卷', 'ask kangde', 'paper-mock-chongqing-kangde-2025-11-senior-three-survey-test'],
  ['天津市南开中学2026届高三第一次月考', 'ask school.nankai'],
  ['武汉市武昌区2026届高三年级5月质量检测英语试题', 'ask city.wuhan'],
  // 几家一起考
  ['南京师范大学附中、杭州二中、长郡中学三校2026年三省联考英语试题', 'ask city.nanjing school.changjun school.hangzhou2'],
  ['福建省厦门市、龙岩市、三明市、南平市、宁德市、福州市部分学校2026届高中毕业班第一次质量检测英语', 'ask city.xiamen'],
  // 不是高三，或没有迹象
  ['青岛市2025-2026学年度第一学期期末学业水平检测 高二英语', 'none'],
  ['厦门市2024—2025学年第二学期高二年级质量检测 英语', 'none'],
  ['湖北省2025-2026学年度上学期高三八校10月月考英语学科试题卷', 'none'],
  ['潍坊市2026届高考第三次模拟考试英语学科试题卷', 'none'],
]) assert.equal(suggest(name, id), expected, name)
// 名字相近但不是那一家的，都不能算准（指导线程 2026-12-22 列的反例，不是线上卷名）。
for (const name of ['深圳中学2026届高三第一次模拟考试', '深圳市深圳中学2026届高三第一次模拟考试', '南京师大附中2026届高三模拟考试', '南京市第一中学2026届高三期初测试',
  '武汉二中2026届高三五月模拟', '武汉市第二中学2026届高三五月模拟考试', '石家庄二中2026届高三一模', '石家庄市第二中学2026届高三模拟考试', '厦门一中2026届高三模拟考试',
  '厦门市第一中学2026届高三一模', '青岛二中2026届高三期中检测', '青岛市市南区2026届高三期末检测', '苏州中学2026届高三期初调研', '温州十校2026届高三联考',
  '温州市十校联合体2026届高三期中联考', '广州市天河区2026届高三综合测试（一）', '广州市越秀区2026届高三调研测试', '九师联盟2026届高三3月质量检测', '湖南九师联盟2026届高三联考',
  '2026年浙江省名校协作体高三联考', '河北省强基联盟2026届高三联考', '山西强基联盟2026届高三3月联考', '安徽A10联盟2026届高三联考', '镇海中学台州分校2026届高三模拟', '长郡中学等十八校2026届高三联考',
  '巴蜀中学2027届期末考试', '温州市2027届期末统考', '温州市2025学年第二学期高二期末统考', '杭州市2025学年高一期末教学质量检测', '镇海中学2026学年高一期中考试',
  '嘉兴市桐乡市2026届高三模拟考试', '温州市乐清市2026届高三模拟考试', '杭州市萧山区2026届高三模拟考试', '杭州市萧山2026届高三模拟考试', '武汉市华师一附中2026届高三模拟考试',
  '雅礼中学、长沙市第一中学2026届高三联考', '雅礼中学等校2026届高三联考', '雅礼中学2027届高考备考第一次月考']) {
  assert.notEqual(matchPaperSeries({ paperId: 'paper-mock-new', paperName: name }).status, 'sure', name)
}

// 回放：固定的线上模拟卷名样本（不连生产）。名单外的一份都不能算准，名单里的一份都不能漏。
const sample = JSON.parse(readFileSync(new URL('../test-fixtures/paper-series/mock-paper-names-v1.json', import.meta.url), 'utf8')).papers
const tally = { listed: { sure: 0, ask: 0, none: 0 }, unlisted: { sure: 0, ask: 0, none: 0 } }
for (const { paperId, paperName, expect, keys = [] } of sample) {
  const result = matchPaperSeries({ paperId, paperName })
  assert.deepEqual([result.status, ...result.keys], [expect, ...keys], `${paperId} ${paperName}`)
  const key = owner.get(paperId)
  tally[key ? 'listed' : 'unlisted'][result.status] += 1
  if (key) assert.ok(result.keys.includes(key), `漏判 ${paperId} → ${key}`)
  else assert.notEqual(result.status, 'sure', `误判 ${paperId} → ${result.keys}`)
}
assert.equal(tally.listed.none, 0)
console.log(`PASS 回放 ${sample.length} 份线上卷名：名单内 sure ${tally.listed.sure} / ask ${tally.listed.ask} / none ${tally.listed.none}；名单外 sure ${tally.unlisted.sure} / ask ${tally.unlisted.ask} / none ${tally.unlisted.none}`)

assert.deepEqual(suggestPaperSeries({ paperId: leaves[0].paperIds[0], paperName: '任意' }), { status: 'listed', keys: [leaves[0].key] })

const dir = mkdtempSync(path.join(tmpdir(), 'eqb-paper-series-'))
try {
  const issue = (config) => { writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config)); return paperSeriesIssue(dir)?.code ?? null }
  assert.equal(paperSeriesIssue(dir), null, '没有 config.json 时不报')
  assert.equal(issue({ paperId: 'paper-mock-new', provenance: { paperName: '雅礼中学2026届高三月考试卷（三）英语' } }), 'IMPORT_PAPER_SERIES_SUGGESTED')
  assert.equal(issue({ paperId: 'paper-mock-new', provenance: { paperName: '重庆市高2026届高三第八次质量检测' } }), 'IMPORT_PAPER_SERIES_CONFIRM')
  assert.equal(issue({ paperId: 'paper-mock-new', provenance: { paperName: '潍坊市2026届高考第三次模拟考试' } }), null)
  assert.equal(issue({ paperId: 'paper-gaokao-2026-new', provenance: { paperName: '深圳市高三', sourceType: '真题' } }), null, '真题不分系列')
  assert.equal(issue({ paperId: leaves[0].paperIds[0], provenance: { paperName: '温州市普通高中2026届高三第一次适应性考试' } }), null, '已在对照表')
} finally { rmSync(dir, { recursive: true, force: true }) }
console.log('PASS 新卷建议：写明的算准，没写明的要人确认，高二和真题不给')

// 4. 卷名开头的年份
for (const [name, year, expected] of [
  ['2026届武汉市高三五月调研考试英语试题卷', 2026, '2026届武汉市高三五月调研考试英语试题卷'],
  ['2026 届潍坊一模', 2026, '2026 届潍坊一模'],
  ['26届湖北圆创第一次联考 英语', 2026, '26届湖北圆创第一次联考 英语'],
  ['2025学年第二学期杭州市高三年级教学质量检测', 2025, '2025学年第二学期杭州市高三年级教学质量检测'],
  ['2025-2026学年第一学期杭州市高三年级教学质量检测', 2025, '2025-2026学年第一学期杭州市高三年级教学质量检测'],
  ['2025～2026学年度苏锡常镇四市高三教学情况调研（一）', 2025, '2025～2026学年度苏锡常镇四市高三教学情况调研（一）'],
  ['2025—2026学年第一学期高二年级10月六校联考', 2025, '2025—2026学年第一学期高二年级10月六校联考'],
  ['2026年深圳市高三年级第一次调研考试英语', 2026, '深圳市高三年级第一次调研考试英语'],
  ['26.3重庆市调研', 2026, '3月重庆市调研'],
  ['2025年11月绍兴市高考科目诊断性考试', 2025, '11月绍兴市高考科目诊断性考试'],
]) {
  assert.equal(paperHeadline(name, null, year), expected)
  // 整卷行走另一条去年份的路（ConciergePaperRow buildShortHeadline），用的是同一条判断。
  const kept = new RegExp(`^\\s*${year}${YEAR_BELONGS_TO_NAME}`).test(name) === false
  assert.equal(kept, expected === name || !name.startsWith(String(year)), name)
}
const row = readFileSync(new URL('../app/src/concierge/ConciergePaperRow.tsx', import.meta.url), 'utf8')
assert.ok(row.includes('^\\\\s*${paper.year}${YEAR_BELONGS_TO_NAME}'), '卷行去年份时要先认「届 / 学年 / 年份段」')
console.log('PASS 卷名：「届 / 学年 / 年份段」的年份留着，其余照旧去')
