// Renders ../golden-queries-v2.md from ../golden-queries-v2.json (run verify.js first), tail.md and the inventory.
const fs = require('fs'); const path = require('path')
const E = require('./engine')
const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'golden-queries-v2.json'), 'utf8'))
const S = (id) => E.short(id)
const esc = (s) => String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\n/g, ' ')
const chipStr = (c) => Object.entries(c || {}).map(([k, v]) => k + '=' + (typeof v === 'object' ? JSON.stringify(v).replace(/"/g, '') : v)).join('; ')
const CLS = {
  a: 'a. 纯结构化（年份 + 卷别 + 题型 + 篇位）', b: 'b. 题型 + 主题 / 体裁 / 考点', c: 'c. 数字约束（词数、题数、年份区间、相对年份、排序）',
  d: 'd. 内容关键词（命中中文简介或英文原文）', e: 'e. 口语、简称、错字、同义说法', f: 'f. 库里没有（含局部缺失、暂不支持）',
  g: 'g. 有歧义（两种读法，标出优先；g01、g03、g04、g10 已由 Owner 定为一种读法）', h: 'h. 听力',
}
// expected list; facet-count sorts show the count per id; relevance tiers are separated by 「；」
const topStr = (u) => {
  const fc = u.facetCounts || {}
  const one = (id) => S(id) + (id in fc ? '（' + fc[id] + ' 空）' : '')
  // expectedTop only; facetCounts in the JSON covers every relevant id
  if (u.relevanceTiers && u.relevanceTiers.length > 1) return u.relevanceTiers.map((t) => t.map(one).join(', ')).join('；其次 ')
  return u.expectedTop.map(one).join(', ')
}
const more = (u) => (u.relevantIds && u.relevantIds.length > u.expectedTop.length ? '（前 5，共 ' + u.relevantIds.length + '）' : '')
let md = []
md.push('# 标准查询集 v2\n')
md.push('BUB-324 找题重做的验收集。v2 按 Owner 2026-12-03 的答复改定，取代 v1（v1 作废，已从本目录删除）。数据快照：生产环境，owner 角色测试账号，2026-12-03，9 套卷 / 98 组 / 585 小题；代码 origin/main 55e8272fa。这 9 套卷目前只对管理账号可见，是有意的（Owner 已定）。\n')
md.push('- 机器可读版：`golden-queries-v2.json`（同目录；题组清单 `inventory-full.json`，完整题组 id、每行的全部相关 id、命中证据）。逐组清单见文末附录。')
md.push('- 重跑校验：在本目录运行 `node tools/verify.js && node tools/render-md.js`，会重新生成这两份文件，结果应与仓库里的逐字节相同。')
md.push('- 本文题组 id 省略前缀 `group:paper-gaokao-`，如 `2025-i:reading-c` = `group:paper-gaokao-2025-i:reading-c`。')
md.push('- 相对时间基准（Owner 已定）：referenceDate = 2026-12-03，以库内最新年份 2026 为准。「近三年」= 2024–2026，库里实际命中 2025、2026，结果要提示「2024 年库里没有」；「去年」= 2025。')
md.push('- 默认顺序（Owner 已定）：多组结果先按年份，新的在前；同一年的不同卷按 paperId 升序（如 2025-i、2025-ii、2025-zhejiang-jan）；同一套卷内按试卷顺序：听力短对话、听力长对话、阅读 A–D、七选五、完形、语法填空、应用文、读后续写。清单里没有顺序字段；9 套卷题型一样，这个顺序和各组第一个题号一致（写作组没有题号，排在最后），verify.js 会逐卷核对。')
md.push('- 明确的排序先于默认顺序，并列时再按默认顺序：「词数最多」按词数；「N 词左右」先按与 N 的距离（范围 ±10%，Owner 已定）；「某个语法考点 + 语法填空」按该考点的空数从多到少（Owner 已定；这一步比工单原来的「过滤加年份排序」多走了一步）。')
md.push('- 关键词行：先按相关程度分档（分档理由写在说明里，期望前列里用「；其次」隔开），同一档内按默认顺序。')
md.push('- 所有行都有确定顺序，v1 的「无序」行已全部取消。「期望前列」= 前 5 组（不足 5 组全列）；JSON 的 relevantIds 是完整的有序列表。')
md.push('- 「提示」列 = 结果旁边必须让老师看到的话（Owner 定下要提示的几处，以及暂不支持的条件）。措辞可以不同，意思要到。')
md.push('- ⚑ = 老师意图是推测的；Owner 已看过这些读法，没有提出异议。信心：高 / 中 / 低。')
md.push('- 依赖字段：d、h 类有些行只靠中文简介（summary）、写作 form/function 或听力片段摘要命中；这些字段若不进索引，该行必挂。表中「依赖」列标出。\n')
md.push('## 校验方式\n')
md.push('全部期望 id 由脚本 `tools/verify.js` 对照 `inventory-full.json`（从生产快照生成）和 `tools/facets.json`（同一快照的小题考点）核对，0 错误：')
md.push('- 结构化行：按条件在清单上重算候选集，期望前列必须与脚本算出的前 N 名完全一致。另有一套单独写的比较规则（年份、paperId、按题号算的卷内位置；有明确排序时先比排序值，考点空数直接从 `facets.json` 数），逐对检查期望前列和完整候选列表的顺序。')
md.push('- 按考点空数排序的行（b10、e04）：说明里必须写出每个期望 id 的空数，脚本核对这些数字。')
md.push('- 关键词行：期望题组必须在条件候选集内，且其文本（简介 / 原文 / 题干选项 / 写作元数据 / 听力摘要 / 主题）里确实含查询词；分档拼起来必须等于期望前列，每档内必须是默认顺序；同时列出含该词但未列入期望的组，写进说明。')
md.push('- 「库里没有」行：全部条件结果必须为 0，并逐个证明是哪个条件造成 0（单独该条件为 0，或组合为 0 而各自非 0）；放宽后的「相近」结果也算好存入 JSON。')
md.push('- Owner 定下要提示的行（c02、h09、g03、g10）必须带上规定的提示；暂不支持的条件必须带提示。')
md.push('- 每类恰好 10 行，id 不重复。\n')
md.push('## 条件（chip）约定\n')
md.push('| chip | 取值（库里真实词表） | 说明 |\n|---|---|---|')
md.push('| year / yearRange | 2020, 2021, 2023, 2025, 2026 | 没有 2022、2024 |')
md.push('| month | 1, 6 | 1 月卷 54 组、6 月卷 44 组 |')
md.push('| paper（卷别，建索引时从 paperId 归一） | 新课标Ⅰ（2020-i、2025-i），新课标Ⅱ（2023-ii、2025-ii），浙江（1 月卷 2020/2023/2025/2026），八省联考（2021） | card.region 全空；2025、2026 浙江卷名里没有「浙江」 |')
md.push('| type | reading, seven-choices, cloze, grammar-fill, writing.application, writing.continuation, listening.short-dialogue, listening.long-form；父级 writing、listening | 取自 title（slot id），不是 card.groupType：groupType 分不出应用文和续写、短对话和长对话 |')
md.push('| slot | A–D | 只对 reading；2020 浙江 1 月卷没有 D |')
md.push('| genre | 记叙、说明、议论、应用、新闻 | 80/98 有；听力无 |')
md.push('| topic | 3 个主题、8 个主题群、49 个子主题（库内实际用到的） | 卡片 80/98 有；听力只在片段级（listening-materials） |')
md.push('| wordCount | 176–347（阅读等） | 应用文为 0、听力为空，不能参与词数过滤 |')
md.push('| questionCount | 3、4、5、10、15、20 | 写作组为 0 |')
md.push('| facet（考点） | 语法填空 facetKey、七选五 role/position/mechanism、完形 pos/signature、阅读 family/subtype | 来自 public-search-metadata-v1 |')
md.push('| sort / near | 排序意图，不过滤；sort 可按 wordCount 或 facetCount（该考点的空数） | c09、g06 按词数，b10、e04 按考点空数，c01 按与 N 的距离 |')
md.push('| difficulty | 不过滤 | 全部 medium，显示「暂不支持按难度找」 |\n')

for (const c of 'abcdefgh') {
  md.push('## ' + CLS[c] + '\n')
  if (c === 'g') {
    md.push('| id | 查询 | 读法（★=优先）：条件 → 期望 | 提示 | 信心 | 说明 |\n|---|---|---|---|---|---|')
    for (const r of doc.rows.filter((x) => x.class === c)) {
      const rd = r.readings.map((u) => (u.preferred ? '★' : '') + esc(u.label) + '：`' + esc(chipStr(u.chips)) + (u.leftover ? '; 剩余词=' + u.leftover : '') + (u.verifyTerms ? '（校验词 ' + u.verifyTerms.join('/') + '）' : '') + '` → ' + (u.expectedTop.length ? esc(topStr(u)) + more(u) : '库里没有')).join('<br>')
      md.push(`| ${r.id} | ${esc(r.query)} | ${rd} | ${esc(r.expectedNotice) || '—'} | ${r.confidence}${r.guessedIntent ? ' ⚑' : ''} | ${esc(r.note)} |`)
    }
  } else {
    md.push('| id | 查询 | 期望条件 | 剩余词 | 期望前列 | 提示 | 信心 | 依赖 | 说明 |\n|---|---|---|---|---|---|---|---|---|')
    for (const r of doc.rows.filter((x) => x.class === c)) {
      let exp
      if (r.expectedOutcome === 'none-exists') {
        const rel = Object.entries(r).filter(([k]) => k.startsWith('relaxDrop_')).map(([k, v]) => '去掉' + k.slice(10) + '→' + v.count + ' 组').join('，')
        exp = '空：库里没有（' + (r.missingChips || []).join('、') + '）' + (rel ? '；相近栏：' + rel : '')
      } else if (r.expectedOutcome === 'no-text-match') exp = '空：全文无匹配，按工单逐词放宽'
      else exp = topStr(r) + more(r)
      md.push(`| ${r.id} | ${esc(r.query)} | \`${esc(chipStr(r.expectedChips))}\` | ${esc(r.expectedLeftover) || '—'} | ${esc(exp)} | ${esc(r.expectedNotice) || '—'} | ${r.confidence}${r.guessedIntent ? ' ⚑' : ''} | ${esc(r.fieldDependency || '')} | ${esc(r.note)} |`)
    }
  }
  md.push('')
}
md.push(fs.readFileSync(path.join(__dirname, 'tail.md'), 'utf8'))
md.push('\n## 附：逐组清单\n')
// appendix: one row per group, from the inventory
const L = ['\nid 省略前缀 `group:paper-gaokao-`。卷别为建索引时从 paperId 归一的值。词数 0/空 = 无数据。主题只列子主题（主题群/子主题）。听力的主题来自片段级 listening-materials，用 `听:` 标出。\n', '| id | 年-月 | 卷别 | 类型 | 篇 | 体裁 | 词数 | 题数 | 主题 | 其它 |', '|---|---|---|---|---|---|---|---|---|---|']
for (const g of E.inv) {
  let topics = g.topics.map((t) => t.split('-').slice(1).join('/')).join('；')
  if (g.listening) topics = '听:' + [...new Set(g.listening.map((s) => s.topic.split('-').slice(2).join('')))].join('、')
  let other = ''
  if (g.writing && g.writing.form) other = g.writing.form + '：' + g.writing.function
  else if (g.writing) other = '续写情境有'
  if (g.readingProfiles) other = [...new Set(g.readingProfiles.map((p) => p.split('/')[1]))].join(',')
  if (g.summary === g.title && !g.listening && !g.writing) other += (other ? '；' : '') + '无简介'
  L.push(`| ${E.short(g.id)} | ${g.year}-${g.month} | ${E.PAPER_FAMILY[g.paperId]} | ${E.TYPE_OF(g)} | ${g.slot || ''} | ${g.genre || ''} | ${g.wordCount || ''} | ${g.questionCountCard} | ${topics} | ${other.replace(/\|/g, '/')} |`)
}
md.push(L.join('\n') + '\n')
const out = md.join('\n')
fs.writeFileSync(path.join(__dirname, '..', 'golden-queries-v2.md'), out)
console.log('md chars', out.length)
