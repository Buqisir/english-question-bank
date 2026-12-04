// Renders ../heldout-queries-v1.md from ../heldout-queries-v1.json (run verify.js first) and the inventory.
// Same table layout as ../../golden/tools/render-md.js (that file cannot be required: it writes the v2 md on load).
const fs = require('fs'); const path = require('path')
const E = require(path.join(__dirname, '..', '..', 'golden', 'tools', 'engine'))
const doc = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'heldout-queries-v1.json'), 'utf8'))
const S = (id) => E.short(id)
const esc = (s) => String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\n/g, ' ')
const chipStr = (c) => Object.entries(c || {}).map(([k, v]) => k + '=' + (typeof v === 'object' ? JSON.stringify(v).replace(/"/g, '') : v)).join('; ')
const CLS = {
  a: 'a. 纯结构化（年份 + 月份 + 卷别 + 题型 + 篇位）', b: 'b. 题型 + 主题 / 体裁 / 考点（含年份组合）', c: 'c. 数字约束（词数、相对年份、排序）',
  d: 'd. 内容关键词（命中中文简介或英文原文）', e: 'e. 口语、简称、错字、同义说法', f: 'f. 库里没有（含组合缺失）',
  g: 'g. 有歧义（两种读法，标出优先；hg01、hg02 直接套用 Owner 规则，只有一种读法）', h: 'h. 听力',
}
const topStr = (u) => {
  const fc = u.facetCounts || {}
  const one = (id) => S(id) + (id in fc ? '（' + fc[id] + ' 空）' : '')
  if (u.relevanceTiers && u.relevanceTiers.length > 1) return u.relevanceTiers.map((t) => t.map(one).join(', ')).join('；其次 ')
  return u.expectedTop.map(one).join(', ')
}
const more = (u) => (u.relevantIds && u.relevantIds.length > u.expectedTop.length ? '（前 5，共 ' + u.relevantIds.length + '）' : '')
const conf = (r) => r.confidence + (r.guessedIntent ? ' ⚑' : '') + (r.judgement ? ' ◆' : '')
let md = []
md.push('# 留出查询集 v1\n')
md.push('**这是留出集，只给评审用。** 做找题实现的人不要读它，也不要按它调规则。评审拿冻结的实现跑这 40 行，看 v2 的 80 行之外规则能不能泛化，结果只作参考，没有「必须全过」的门槛。\n')
md.push('数据快照和 v2 完全相同：9 卷 98 组 585 题（`../golden/inventory-full.json`，考点 `../golden/tools/facets.json`）。规则全部沿用 `../golden/golden-queries-v2.md` 里 Owner 2026-12-03 的决定和别名表，本集不新增 Owner 决定；v2 规则定不下来的地方，行上标了 ◆，并列在文末「最没把握的几条」。\n')
md.push('- 机器可读版：`heldout-queries-v1.json`（同目录）。字段和 v2 的 JSON 一样，另加 `judgement`（是否需要判断）和 `judgementReason`（一句话理由）。')
md.push('- 重跑校验：在本目录运行 `node tools/verify.js && node tools/render-md.js`，会重新生成这两份文件，结果应与仓库里的逐字节相同，并打印 `ERRORS 0` 和 `rows 40`（每类 5 行）。脚本只读 `../golden` 里的清单、考点和参考引擎，不改那里的任何文件。')
md.push('- 本文题组 id 省略前缀 `group:paper-gaokao-`，如 `2025-i:reading-c` = `group:paper-gaokao-2025-i:reading-c`。行 id 用 `h` 开头（ha01 到 hh05），不会和 v2 的 a01 到 h10 混淆。')
md.push('- 顺序和 v2 相同：多组结果年份新的在前，同一年按 paperId 升序，同一套卷内按试卷顺序；明确的排序（词数、与 N 的距离、考点空数）优先，并列时再按默认顺序。关键词行先按相关程度分档（「；其次」隔开），档内按默认顺序。「期望前列」= 前 5 组（不足 5 组全列）；JSON 的 relevantIds 是完整的有序列表。')
md.push('- 「提示」列 = 结果旁边必须让老师看到的话，措辞可以不同，意思要到。')
md.push('- ⚑ = 老师意图是推测的（用的是别名表里标「推断」的说法，或照 v2 同类行类推）。◆ = v2 规则没定死，本集做了判断。信心：高 / 中 / 低。')
md.push('- 依赖字段：有些行只靠中文简介、听力片段摘要或片段主题命中；这些字段不进索引，该行必挂。表中「依赖」列标出。\n')
md.push('## 这 40 行在探什么\n')
md.push('每一行都换了 v2 没用过的说法、年份、卷别、题型组合、数值或话题，专门看规则是不是只对 v2 那 80 句有效：')
md.push('- 组合：题型 + 年份 + 体裁（hb01、hb04）、年 + 月 + 卷别 + 题型（ha01、ha02、ha04）、月份 + 卷别不带年份（hh03）、两条 Owner 规则叠加（hg02）。')
md.push('- 明说月份：「6月」「1月份」要拆成 month 条件（ha01、ha02、ha04、hh03）；库里没有的「7月」不能当 month 条件（hd05）；「2026年6月」是组合缺失（hf04）。')
md.push('- 含「找」的词：「寻找」「查找」是词的一部分，单独删掉「找」会把查询词弄坏（hd01、hh04）。')
md.push('- 数字：别的 ±10% 中心值（250，hc01），近五年要报两个缺失年份（hc02），「以上」（hc03），升序排序（hc04），词数区间（hc05）。')
md.push('- 话题和考点：换了 v2 没用过的子主题（社会热点问题、跨文化沟通、良好的人际关系、健康的生活方式、传统节日）和语法考点（谓语动词，最老的一篇反而排第一）。')
md.push('- 口语和错字：阅读还原、书面表达、二〇二〇、第三篇、20年、新一卷、完行。')
md.push('- 库里没有：前年、2022 年、上海卷、2026 年 6 月、传统节日。\n')
md.push('## 校验方式\n')
md.push('和 v2 用同一套检查（`tools/verify.js` 照搬 v2 的检查函数，引擎直接引用 `../golden/tools/engine.js`），0 错误：')
md.push('- 结构化行：按条件在清单上重算候选集，期望前列必须与脚本算出的前 N 名完全一致；另用单独写的比较规则逐对检查期望前列和完整候选列表的顺序。')
md.push('- 按考点空数排序的行（hb05）：说明里必须写出每个期望 id 的空数，脚本核对这些数字。')
md.push('- 关键词行：期望题组必须在条件候选集内，且文本里确实含校验词；分档拼起来必须等于期望前列，每档内必须是默认顺序；含校验词但没列入期望的组会被列出（本集为 0 组）。')
md.push('- 「库里没有」行：全部条件结果必须为 0，并证明是哪个条件或哪种组合造成 0；放宽后的相近结果存入 JSON。')
md.push('- 提示按规则查，不按行 id 查：「近N年」要点名区间里每个缺失年份；2020 年写成「全国一卷 / 全国Ⅰ卷」要带旧全国Ⅰ卷提示；2025 浙江不带月份时要提 1 月卷和新课标Ⅰ。')
md.push('- 防重复：查询去掉空格后不得与 v2 任何一句相同；条件 + 剩余词的组合不得与 v2 任何一行或读法相同，40 行之间也不得相同。')
md.push('- 每类恰好 5 行，共 40 行，id 不重复；标 ◆ 的行必须写理由。')
md.push('- 自检：把一行有序期望里的两个 id 对调，verify 会报错（已试过）。\n')

for (const c of 'abcdefgh') {
  md.push('## ' + CLS[c] + '\n')
  if (c === 'g') {
    md.push('| id | 查询 | 读法（★=优先）：条件 → 期望 | 提示 | 信心 | 说明 |\n|---|---|---|---|---|---|')
    for (const r of doc.rows.filter((x) => x.class === c)) {
      const rd = r.readings.map((u) => (u.preferred ? '★' : '') + esc(u.label) + '：`' + esc(chipStr(u.chips)) + (u.leftover ? '; 剩余词=' + u.leftover : '') + (u.verifyTerms ? '（校验词 ' + u.verifyTerms.join('/') + '）' : '') + '` → ' + (u.expectedTop.length ? esc(topStr(u)) + more(u) : '库里没有')).join('<br>')
      md.push(`| ${r.id} | ${esc(r.query)} | ${rd} | ${esc(r.expectedNotice) || '—'} | ${conf(r)} | ${esc(r.note)} |`)
    }
  } else {
    md.push('| id | 查询 | 期望条件 | 剩余词 | 期望前列 | 提示 | 信心 | 依赖 | 说明 |\n|---|---|---|---|---|---|---|---|---|')
    for (const r of doc.rows.filter((x) => x.class === c)) {
      let exp
      if (r.expectedOutcome === 'none-exists') {
        const rel = Object.entries(r).filter(([k]) => k.startsWith('relaxDrop_')).map(([k, v]) => '去掉' + k.slice(10) + '→' + v.count + ' 组').join('，')
        exp = '空：库里没有（' + (r.missingChips || []).join('、') + '）' + (rel ? '；相近栏：' + rel : '')
      } else exp = topStr(r) + more(r)
      const verify = r.verifyTerms ? '（校验词 ' + r.verifyTerms.join('/') + '）' : ''
      md.push(`| ${r.id} | ${esc(r.query)} | \`${esc(chipStr(r.expectedChips))}\` | ${esc(r.expectedLeftover) + esc(verify) || '—'} | ${esc(exp)} | ${esc(r.expectedNotice) || '—'} | ${conf(r)} | ${esc(r.fieldDependency || '')} | ${esc(r.note)} |`)
    }
  }
  md.push('')
}

md.push('## 最没把握的几条\n')
md.push('标 ◆ 的行：v2 的规则没定死，本集做了判断。评审时这几行出现分歧，先看是不是判断本身有问题，不要直接算实现的错：\n')
for (const r of doc.rows.filter((x) => x.judgement)) md.push('- ' + r.id + '（' + esc(r.query) + '）：' + esc(r.judgementReason))
md.push('\n另外这些行的老师意图是推测的（⚑），用的是别名表里标「推断」的说法，或照 v2 同类行类推：')
md.push(doc.rows.filter((x) => x.guessedIntent && !x.judgement).map((r) => r.id + '（' + esc(r.query) + '）').join('、') + '。\n')
md.push('v2 自身有两处不一致，本集在用到时按别名表和 Owner 原话处理，评审请留意：')
md.push('- v2 e05（完型 25年浙江）没有带「6 月浙江考生用新课标Ⅰ」的提示，而 g10 和别名表说 2025 浙江要带。本集 hg02 带了提示并标 ◆；不带月份的「2025 浙江」只用在这一行。')
md.push('- v2 c05（2020到2023年的七选五）区间里缺 2022 年却没有提示，而别名表说「区间里缺的年份要提示」。本集只把这条规则用在「近N年」（hc02，与 c02、h09 同类），明写的年份区间没有出题。\n')

md.push('## 附：逐组清单\n')
const L = ['\nid 省略前缀 `group:paper-gaokao-`。卷别为建索引时从 paperId 归一的值。词数 0/空 = 无数据。主题只列子主题（主题群/子主题）。听力的主题来自片段级 listening-materials，用 `听:` 标出。和 v2 附录相同。\n', '| id | 年-月 | 卷别 | 类型 | 篇 | 体裁 | 词数 | 题数 | 主题 | 其它 |', '|---|---|---|---|---|---|---|---|---|---|']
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
fs.writeFileSync(path.join(__dirname, '..', 'heldout-queries-v1.md'), out)
console.log('md chars', out.length)
