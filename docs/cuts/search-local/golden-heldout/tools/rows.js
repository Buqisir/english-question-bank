// Held-out query rows v1 (reviewers only; implementers must not read or tune to these). Same schema as
// ../../golden/tools/rows.js: ids are short, the prefix 「group:paper-gaokao-」 is added in JSON.
// mode: filter = expected must equal the engine's top-N for the chips (deterministic order);
//       keyword = expected ⊆ chip candidates AND every expected group contains one of `terms`; order = `tiers`
//                 (relevance tiers, each in default order) or, without tiers, the default order;
//       none = chips must give 0 results; the chips listed in `missing` are the ones that empty it;
//       ambiguous = `readings`, exactly one with prefer: true.
// notice = the message the teacher must see with the result (same Owner rules as v2).
// judgement = this row needs a call that the v2 rules do not settle; judgementWhy says which one.
module.exports = [
  // ── a. pure structured ──
  { id: 'ha01', cls: 'a', q: '2023年6月新课标Ⅱ卷 阅读第二篇', chips: { year: 2023, month: 6, paper: '新课标Ⅱ', type: 'reading', slot: 'B' }, leftover: '', mode: 'filter', expect: ['2023-ii:reading-b'], conf: '高', why: '「6月」拆成 month 条件；「第二篇」按别名表（第一篇 = A，B–D 同理）落到 B 篇。' },
  { id: 'ha02', cls: 'a', q: '2025年6月新课标Ⅰ卷 语法填空', chips: { year: 2025, month: 6, paper: '新课标Ⅰ', type: 'grammar-fill' }, leftover: '', mode: 'filter', expect: ['2025-i:grammar-fill'], conf: '高', why: '年、月、卷别、题型四个条件唯一确定一组；「6月」不进剩余词。' },
  { id: 'ha03', cls: 'a', q: '2020 新课标Ⅰ 阅读 B D', chips: { year: 2020, paper: '新课标Ⅰ', type: 'reading', slot: ['B', 'D'] }, leftover: '', mode: 'filter', expect: ['2020-i:reading-b', '2020-i:reading-d'], conf: '高', why: '不连续的两个篇位；同一套卷内按试卷顺序 B 在前。2020 年这里写的是「新课标Ⅰ」，不是「全国一卷」，不带旧全国Ⅰ卷提示（同 v2 a04 的写法规则）。' },
  { id: 'ha04', cls: 'a', q: '2025年6月新课标Ⅱ卷 读后续写', chips: { year: 2025, month: 6, paper: '新课标Ⅱ', type: 'writing.continuation' }, leftover: '', mode: 'filter', expect: ['2025-ii:writing-continuation'], conf: '高', why: '写作组没有题号，靠 title 定题型；月份 6 与卷别一致。' },
  { id: 'ha05', cls: 'a', q: '2020年1月浙江卷 阅读理解', chips: { year: 2020, month: 1, paper: '浙江', type: 'reading' }, leftover: '', mode: 'filter', expect: ['2020-zhejiang-jan:reading-a', '2020-zhejiang-jan:reading-b', '2020-zhejiang-jan:reading-c'], conf: '高', why: '该卷只有 A–C 三篇阅读，不给篇位时直接给这三篇，按试卷顺序；不能因为缺 D 篇报「库里没有」。' },

  // ── b. type + topic / genre / 考点 ──
  { id: 'hb01', cls: 'b', q: '2025年 说明文阅读', chips: { year: 2025, type: 'reading', genre: '说明' }, leftover: '', mode: 'filter', expect: ['2025-i:reading-a', '2025-ii:reading-b', '2025-ii:reading-c', '2025-ii:reading-d', '2025-zhejiang-jan:reading-c'], conf: '高', why: '年份 + 体裁 + 题型三者组合；2025 年有三套卷，共 6 篇，同年按 paperId 升序、卷内按试卷顺序，2025-zhejiang-jan:reading-d 排第 6。' },
  { id: 'hb02', cls: 'b', q: '社会热点问题相关的阅读', chips: { type: 'reading', topic: '社会热点问题' }, leftover: '', mode: 'filter', expect: ['2026-zhejiang-jan:reading-c', '2025-i:reading-c', '2025-zhejiang-jan:reading-d'], conf: '高', why: '子主题原词；「相关」是噪声词。2025-ii 长对话的片段主题也有社会热点问题，但题型是听力，被「阅读」排除。' },
  { id: 'hb03', cls: 'b', q: '跨文化沟通 读后续写', chips: { type: 'writing.continuation', topic: '跨文化沟通' }, leftover: '', mode: 'filter', expect: ['2025-ii:writing-continuation', '2021-eight-provinces-jan:writing-continuation'], conf: '高', why: '子主题原词；2020 浙江应用文和 2023-ii 语法填空也有这个子主题，但题型不符。' },
  { id: 'hb04', cls: 'b', q: '2023年的应用文阅读', chips: { year: 2023, type: 'reading', genre: '应用' }, leftover: '', mode: 'filter', expect: ['2023-ii:reading-a', '2023-zhejiang-jan:reading-a'], conf: '高', why: '按 Owner 定的「应用文阅读 = 体裁为应用的阅读」（v2 g01），再加年份条件；不能读成应用文写作。' },
  { id: 'hb05', cls: 'b', q: '谓语动词 语法填空', chips: { type: 'grammar-fill', facet: 'grammar-fill.given.verb.finite', sort: { by: 'facetCount', dir: 'desc' } }, leftover: '', mode: 'filter', expect: ['2020-i:grammar-fill', '2025-i:grammar-fill', '2023-zhejiang-jan:grammar-fill', '2020-zhejiang-jan:grammar-fill', '2025-ii:grammar-fill'], conf: '高', why: '「谓语」→ 谓语动词考点（finite），不能被「非谓语」吃掉或混淆。按 Owner 定的规则（v2 b10）按该考点空数从多到少排，同数按默认顺序，所以最老的 2020-i 排第一。共 7 篇。空数：2020-i:grammar-fill 3 空，2025-i:grammar-fill 2 空，2023-zhejiang-jan:grammar-fill 2 空，2020-zhejiang-jan:grammar-fill 2 空，2025-ii:grammar-fill 1 空；另有 2025-zhejiang-jan、2023-ii 各 1 空。' },

  // ── c. numeric ──
  { id: 'hc01', cls: 'c', q: '250词左右的七选五', chips: { type: 'seven-choices', wordCount: { min: 225, max: 275 }, near: 250 }, leftover: '', mode: 'filter', expect: ['2023-ii:seven-choices', '2025-i:seven-choices', '2020-zhejiang-jan:seven-choices', '2025-zhejiang-jan:seven-choices', '2021-eight-provinces-jan:seven-choices'], conf: '高', why: '「左右」= ±10%，即 225–275 词，按与 250 的距离排（Owner 已定，v2 c01）。距离：246 词差 4；244、256 词都差 6，同距按默认顺序 2025 在前；235 差 15；234 差 16（2021、2020-i 两篇同距，2021 在前，2020-i 排第 6）。2023 浙江 276 词刚好在范围外。' },
  { id: 'hc02', cls: 'c', q: '近五年的语法填空', chips: { type: 'grammar-fill', yearRange: { min: 2022, max: 2026 } }, leftover: '', mode: 'filter', notice: '2022 年和 2024 年库里没有', expect: ['2026-zhejiang-jan:grammar-fill', '2025-i:grammar-fill', '2025-ii:grammar-fill', '2025-zhejiang-jan:grammar-fill', '2023-ii:grammar-fill'], conf: '高', why: '按 Owner 定的相对年份规则，近五年 = 2022–2026；区间里缺 2022、2024 两年，都要提示。共 6 篇，2023-zhejiang-jan:grammar-fill 排第 6。' },
  { id: 'hc03', cls: 'c', q: '210词以上的完形', chips: { type: 'cloze', wordCount: { min: 210 } }, leftover: '', mode: 'filter', expect: ['2026-zhejiang-jan:cloze', '2025-i:cloze', '2020-zhejiang-jan:cloze'], conf: '高', why: '213、220、246 词；没有哪篇完形恰好 210 词，「以上」含不含 210 不影响结果。按默认顺序。' },
  { id: 'hc04', cls: 'c', q: '词数最少的阅读', chips: { type: 'reading', sort: { by: 'wordCount', dir: 'asc' } }, leftover: '', mode: 'filter', expect: ['2025-i:reading-a', '2020-i:reading-a', '2023-zhejiang-jan:reading-a', '2021-eight-provinces-jan:reading-a', '2023-ii:reading-a'], conf: '中', why: '和 v2 c09「词数最多」方向相反的排序意图（176、179、181、200、205 词）；不能当成按年份排。共 35 篇。' },
  { id: 'hc05', cls: 'c', q: '330到350词的读后续写', chips: { type: 'writing.continuation', wordCount: { min: 330, max: 350 } }, leftover: '', mode: 'filter', expect: ['2025-zhejiang-jan:writing-continuation', '2023-zhejiang-jan:writing-continuation', '2020-zhejiang-jan:writing-continuation'], conf: '高', why: '词数区间（334、339、340 词）；没有续写恰好落在 330 或 350，两端含不含都一样。按默认顺序。' },

  // ── d. content keywords ──
  { id: 'hd01', cls: 'd', q: '寻找有利基因', chips: {}, leftover: '寻找有利基因', terms: ['寻找有利基因', '基因', 'genes'], mode: 'keyword', expect: ['2026-zhejiang-jan:reading-d'], conf: '高', why: '中文简介原句「寻找有利基因」，英文原文和题干有 genes。「寻找」里的「找」是词的一部分，不能当噪声删掉。2025 浙江续写的情境里也有「寻找」，但和基因无关，不算命中。', dep: 'summary+material' },
  { id: 'hd02', cls: 'd', q: '围棋', chips: {}, leftover: '围棋', terms: ['围棋', 'weiqi', 'Go game'], mode: 'keyword', expect: ['2025-i:grammar-fill'], conf: '高', why: '中文只在简介；英文原文写 weiqi 和 Go game。单词 go 到处都有，不能用作校验词。', dep: 'summary+material' },
  { id: 'hd03', cls: 'd', q: '人口老龄化 语法填空', chips: { type: 'grammar-fill' }, leftover: '人口老龄化', terms: ['老龄化', 'aging', 'ageing'], mode: 'keyword', expect: ['2020-zhejiang-jan:grammar-fill'], conf: '高', why: '关键词 + 题型；中文在简介，英文原文写 aging。', dep: 'summary+material' },
  { id: 'hd04', cls: 'd', q: 'black bear 阅读', chips: { type: 'reading' }, leftover: 'black bear', terms: ['black bear', 'black bears'], mode: 'keyword', expect: ['2021-eight-provinces-jan:reading-d'], conf: '高', why: '英文短语 + 题型；原文是复数 black bears，需要简单词形归并（同 v2 的 panda/pandas，但换了词）。中文简介写「美洲黑熊」。', dep: 'material' },
  { id: 'hd05', cls: 'd', q: '7月的夏令营', chips: {}, leftover: '7月 夏令营', terms: ['夏令营', 'camp'], mode: 'keyword', tiers: [['2023-zhejiang-jan:reading-a'], ['2025-ii:listening.long-form']], expect: ['2023-zhejiang-jan:reading-a', '2025-ii:listening.long-form'], conf: '中', why: '「7月」不是试卷月份（库里只有 1 月、6 月），应当作内容词，不能变成 month 条件后报「库里没有」。2023 浙江 A 篇是 7 月开营的夏令营广告（简介写「7月」，原文 camp），排前；2025-ii 长对话只有一段讲暑期夏令营，没有提 7 月，排后。', dep: 'summary+material+listeningSummary', judgement: true, judgementWhy: 'v2 只定了「北京」不能当地区条件（d05），没有定库外月份怎么处理；分档（提到 7 月的排前）也是本集自己的判断。', guess: true },

  // ── e. colloquial / abbreviations / typos / synonyms ──
  { id: 'he01', cls: 'e', q: '阅读还原 23年浙江卷', chips: { year: 2023, paper: '浙江', type: 'seven-choices' }, leftover: '', mode: 'filter', expect: ['2023-zhejiang-jan:seven-choices'], conf: '中', why: '「阅读还原」是七选五的别称（别名表里标为推断），整体是题型，不能拆出「阅读」。', guess: true },
  { id: 'he02', cls: 'e', q: '二〇二〇 浙江 阅读第三篇', chips: { year: 2020, paper: '浙江', type: 'reading', slot: 'C' }, leftover: '', mode: 'filter', expect: ['2020-zhejiang-jan:reading-c'], conf: '高', why: '中文数字年份「二〇二〇」；「第三篇」= C 篇。' },
  { id: 'he03', cls: 'e', q: '书面表达 八省', chips: { paper: '八省联考', type: 'writing.application' }, leftover: '', mode: 'filter', expect: ['2021-eight-provinces-jan:writing-application'], conf: '中', why: '「书面表达」= 应用文（别名表里标为推断）；「八省」简称。', guess: true },
  { id: 'he04', cls: 'e', q: '20年新一卷 续写', chips: { year: 2020, paper: '新课标Ⅰ', type: 'writing.continuation' }, leftover: '', mode: 'filter', expect: ['2020-i:writing-continuation'], conf: '高', why: '两位年份「20年」→2020；「新一卷」= 新课标Ⅰ；「续写」→读后续写。写的是「新一卷」不是「全国一卷」，不带旧全国Ⅰ卷提示。' },
  { id: 'he05', cls: 'e', q: '2023新课标二卷 完行填空', chips: { year: 2023, paper: '新课标Ⅱ', type: 'cloze' }, leftover: '', mode: 'filter', expect: ['2023-ii:cloze'], conf: '中', why: '错字「完行」→完形（和 v2 的「完型」不是同一个错字，别名表里没有）。', guess: true },

  // ── f. 库里没有 / partial miss ──
  { id: 'hf01', cls: 'f', q: '前年的听力', chips: { type: 'listening', year: 2024 }, leftover: '', mode: 'none', missing: ['year'], relax: ['year'], expect: [], conf: '中', why: '相对年份以库内最新年份 2026 为准（Owner 已定），前年 = 2024，库里没有；不能退成「全部听力」不加说明。', guess: true },
  { id: 'hf02', cls: 'f', q: '2022年6月新课标Ⅱ 读后续写', chips: { year: 2022, month: 6, paper: '新课标Ⅱ', type: 'writing.continuation' }, leftover: '', mode: 'none', missing: ['year'], relax: ['year'], expect: [], conf: '高', why: '卷别、月份、题型都有，只缺 2022 年。相近栏：放宽年份得 2025、2023 两套新课标Ⅱ续写。' },
  { id: 'hf03', cls: 'f', q: '上海卷 阅读B', chips: { paper: '上海卷', type: 'reading', slot: 'B' }, leftover: '', mode: 'none', missing: ['paper'], relax: ['paper'], expect: [], conf: '高', why: '库外卷名（上海），要认识才能明说「没有」；不能把「上海」当全文关键词去命中 2025-i 语法填空简介里的「上海久事美术馆」。' },
  { id: 'hf04', cls: 'f', q: '2026年6月 读后续写', chips: { year: 2026, month: 6, type: 'writing.continuation' }, leftover: '', mode: 'none', missing: ['year+month'], relax: ['year', 'month'], expect: [], conf: '高', why: '2026 年有（1 月浙江卷），6 月卷也有（2020–2025），组合 2026 年 6 月没有。相近栏：放宽月份得 2026 年 1 月浙江续写。' },
  { id: 'hf05', cls: 'f', q: '传统节日的阅读', chips: { type: 'reading', topic: '传统节日' }, leftover: '', mode: 'none', missing: ['topic'], relax: ['topic'], expect: [], conf: '高', why: '「传统节日」是主题词表里有、库内 0 组的主题（v2「数据现在答不了的」第 9 条），应报「库里没有」，不能退到全文。' },

  // ── g. ambiguous ──
  { id: 'hg01', cls: 'g', q: '2020全国Ⅰ卷 语法填空', mode: 'ambiguous', conf: '高', why: '直接套用 Owner 定的规则（v2 g03）：给 2020 新高考Ⅰ卷的语法填空，同时提示旧全国Ⅰ卷库里没有。v2 g03 是完形，这里换成语法填空，写法也换成「全国Ⅰ卷」。',
    readings: [
      { label: '归一为新课标Ⅰ，另加提示（按 Owner 规则）', chips: { year: 2020, paper: '新课标Ⅰ', type: 'grammar-fill' }, notice: '旧全国Ⅰ卷库里没有', expect: ['2020-i:grammar-fill'], prefer: true },
    ] },
  { id: 'hg02', cls: 'g', q: '2025 浙江 写作', mode: 'ambiguous', conf: '中', why: '两条 Owner 规则叠加：「2025 浙江」只给 1 月卷并提示 6 月浙江考生用新课标Ⅰ（v2 g10），「写作」两篇都给、应用文在前（v2 g04）。',
    judgement: true, judgementWhy: 'v2 e05（完型 25年浙江）同是 2025 浙江却没带提示，和 g10 及别名表不一致；本行按别名表带提示。',
    readings: [
      { label: '2025 年 1 月浙江卷两篇写作，另加提示（按 Owner 规则）', chips: { year: 2025, paper: '浙江', type: 'writing' }, notice: '库里的 2025 浙江卷是 1 月卷；6 月浙江考生用的是新课标Ⅰ卷', expect: ['2025-zhejiang-jan:writing-application', '2025-zhejiang-jan:writing-continuation'], prefer: true },
    ] },
  { id: 'hg03', cls: 'g', q: '短一点的完形', mode: 'ambiguous', conf: '低', guess: true, why: '「短」可指词数少，也可指空数少（完形 8 篇 15 空，2020 浙江 20 空）。照 v2 g06「长一点」的读法取词数升序。共 9 篇。另一读法只能用 questionCount 条件去掉 20 空那篇（v2 的 sort 只有词数和考点空数），剩 8 篇按默认顺序。',
    readings: [
      { label: '按词数升序（优先）', chips: { type: 'cloze', sort: { by: 'wordCount', dir: 'asc' } }, expect: ['2025-zhejiang-jan:cloze', '2021-eight-provinces-jan:cloze', '2020-i:cloze', '2025-ii:cloze', '2023-ii:cloze'], prefer: true },
      { label: '空数少的（15 空，去掉 20 空那篇）', chips: { type: 'cloze', questionCount: 15 }, expect: ['2026-zhejiang-jan:cloze', '2025-i:cloze', '2025-ii:cloze', '2025-zhejiang-jan:cloze', '2023-ii:cloze'] },
    ] },
  { id: 'hg04', cls: 'g', q: '1月卷 阅读D', mode: 'ambiguous', conf: '中', guess: true, why: '别名表把「1月卷」归到浙江；但 2021 八省联考也是 1 月考的。取别名表读法：浙江 1 月卷的 D 篇（2020 浙江没有 D 篇）。',
    readings: [
      { label: '卷别=浙江（优先，按别名表）', chips: { paper: '浙江', type: 'reading', slot: 'D' }, expect: ['2026-zhejiang-jan:reading-d', '2025-zhejiang-jan:reading-d', '2023-zhejiang-jan:reading-d'], prefer: true },
      { label: '月份=1（含八省联考）', chips: { month: 1, type: 'reading', slot: 'D' }, expect: ['2026-zhejiang-jan:reading-d', '2025-zhejiang-jan:reading-d', '2023-zhejiang-jan:reading-d', '2021-eight-provinces-jan:reading-d'] },
    ] },
  { id: 'hg05', cls: 'g', q: '人际关系', mode: 'ambiguous', conf: '低', guess: true, why: '可落到子主题「良好的人际关系」（别名表推断），也可落到含「人际」二字的主题群「社会服务与人际沟通」。取子主题读法：卡片主题 4 组，加上听力片段主题 5 组，共 9 组，前 5 按默认顺序。2023-ii 两组听力排第 4、5 的前提是片段主题进索引；不进索引时后面的卡片组前移。',
    readings: [
      { label: '子主题 良好的人际关系（优先）', chips: { topic: '良好的人际关系' }, expect: ['2026-zhejiang-jan:reading-b', '2025-i:reading-b', '2025-i:writing-continuation', '2023-ii:listening.short-dialogue', '2023-ii:listening.long-form'], prefer: true },
      { label: '主题群 社会服务与人际沟通', chips: { topic: '社会服务与人际沟通' }, expect: ['2026-zhejiang-jan:listening.short-dialogue', '2026-zhejiang-jan:listening.long-form', '2026-zhejiang-jan:reading-b', '2025-i:listening.long-form', '2025-i:reading-b'] },
    ] },

  // ── h. listening ──
  { id: 'hh01', cls: 'h', q: '2021八省联考 听力第一节', chips: { year: 2021, paper: '八省联考', type: 'listening.short-dialogue' }, leftover: '', mode: 'filter', expect: ['2021-eight-provinces-jan:listening.short-dialogue'], conf: '高', why: '「听力第一节」= 短对话（别名表）；「第一节」不能被当成篇位 A。' },
  { id: 'hh02', cls: 'h', q: '2020年的听力', chips: { year: 2020, type: 'listening' }, leftover: '', mode: 'filter', expect: ['2020-i:listening.short-dialogue', '2020-i:listening.long-form', '2020-zhejiang-jan:listening.short-dialogue', '2020-zhejiang-jan:listening.long-form'], conf: '高', why: '同一年两套卷，按 paperId 升序（2020-i 在 2020-zhejiang-jan 前），卷内短对话在前。' },
  { id: 'hh03', cls: 'h', q: '1月份浙江卷的听力长对话', chips: { month: 1, paper: '浙江', type: 'listening.long-form' }, leftover: '', mode: 'filter', expect: ['2026-zhejiang-jan:listening.long-form', '2025-zhejiang-jan:listening.long-form', '2023-zhejiang-jan:listening.long-form', '2020-zhejiang-jan:listening.long-form'], conf: '高', why: '「1月份」拆成 month 条件；不给年份时四套浙江卷都要，新的在前。' },
  { id: 'hh04', cls: 'h', q: '听力 查找行李', chips: { type: 'listening' }, leftover: '查找行李', terms: ['查找行李', '行李', 'suitcase'], mode: 'keyword', expect: ['2025-i:listening.short-dialogue'], conf: '高', why: '片段摘要写「以便查找行李」，题干选项有 suitcase。「查找」里的「找」是词的一部分，不能删。2020 浙江长对话摘要里也有「查找」（找护照），和行李无关，不算命中。', dep: 'listeningSummary+stems' },
  { id: 'hh05', cls: 'h', q: '健康生活的听力', chips: { type: 'listening', topic: '健康的生活方式' }, leftover: '', mode: 'filter', expect: ['2026-zhejiang-jan:listening.long-form', '2023-zhejiang-jan:listening.long-form', '2021-eight-provinces-jan:listening.short-dialogue', '2020-zhejiang-jan:listening.long-form'], conf: '中', why: '「健康」→子主题「健康的生活方式」（别名表推断），只在听力片段主题里。2021 八省这组是短对话，同年只有它命中。', dep: 'listeningSegmentTopic', guess: true },
]
