// Golden query rows v2 (acceptance set for BUB-324). ids are short: prefix 「group:paper-gaokao-」 is added in JSON.
// mode: filter = expected must equal the engine's top-N for the chips (deterministic order);
//       keyword = expected ⊆ chip candidates AND every expected group contains one of `terms`; order = `tiers`
//                 (relevance tiers, each in default order) or, without tiers, the default order;
//       none = chips must give 0 results; the chips listed in `missing` are the ones that empty it.
// notice = the message the teacher must see with the result (Owner decision 2026-12-03).
module.exports = [
  // ── a. pure structured ──
  { id: 'a01', cls: 'a', q: '2025 新课标Ⅰ 阅读 C', chips: { year: 2025, paper: '新课标Ⅰ', type: 'reading', slot: 'C' }, leftover: '', mode: 'filter', expect: ['2025-i:reading-c'], conf: '高', why: '工单验收句；四个条件唯一确定一篇。' },
  { id: 'a02', cls: 'a', q: '2023年1月浙江卷 语法填空', chips: { year: 2023, month: 1, paper: '浙江', type: 'grammar-fill' }, leftover: '', mode: 'filter', expect: ['2023-zhejiang-jan:grammar-fill'], conf: '高', why: '「1月」应拆成 month 条件，不进剩余词。' },
  { id: 'a03', cls: 'a', q: '2021八省联考阅读D篇', chips: { year: 2021, paper: '八省联考', type: 'reading', slot: 'D' }, leftover: '', mode: 'filter', expect: ['2021-eight-provinces-jan:reading-d'], conf: '高', why: '无空格连写；「D篇」走篇位规则。' },
  { id: 'a04', cls: 'a', q: '2020 新高考Ⅰ卷 七选五', chips: { year: 2020, paper: '新课标Ⅰ', type: 'seven-choices' }, leftover: '', mode: 'filter', expect: ['2020-i:seven-choices'], conf: '高', why: '卷名原文写「新高考Ⅰ」，按工单归一到新课标Ⅰ。' },
  { id: 'a05', cls: 'a', q: '2025新课标Ⅱ卷完形填空', chips: { year: 2025, paper: '新课标Ⅱ', type: 'cloze' }, leftover: '', mode: 'filter', expect: ['2025-ii:cloze'], conf: '高', why: 'Ⅱ（罗马数字）经 NFKC 变 II，需等价表。' },
  { id: 'a06', cls: 'a', q: '2026年1月浙江 读后续写', chips: { year: 2026, month: 1, paper: '浙江', type: 'writing.continuation' }, leftover: '', mode: 'filter', expect: ['2026-zhejiang-jan:writing-continuation'], conf: '高', why: '该卷 paperName 不含「浙江」，只能靠 paperId 归一。' },
  { id: 'a07', cls: 'a', q: '2023 新课标二卷 应用文写作', chips: { year: 2023, paper: '新课标Ⅱ', type: 'writing.application' }, leftover: '', mode: 'filter', expect: ['2023-ii:writing-application'], conf: '高', why: '「二卷」中文数字；「应用文写作」整体是题型。' },
  { id: 'a08', cls: 'a', q: '25年1月浙江卷 阅读B', chips: { year: 2025, month: 1, paper: '浙江', type: 'reading', slot: 'B' }, leftover: '', mode: 'filter', expect: ['2025-zhejiang-jan:reading-b'], conf: '高', why: '两位年份「25年」→2025；该卷名也不含「浙江」。' },
  { id: 'a09', cls: 'a', q: '2020年1月浙江高考 阅读理解A篇', chips: { year: 2020, month: 1, paper: '浙江', type: 'reading', slot: 'A' }, leftover: '', mode: 'filter', expect: ['2020-zhejiang-jan:reading-a'], conf: '高', why: '「高考」是噪声词，应被吃掉而非进剩余词。' },
  { id: 'a10', cls: 'a', q: '2025 新课标一卷 阅读 A B C D', chips: { year: 2025, paper: '新课标Ⅰ', type: 'reading', slot: ['A', 'B', 'C', 'D'] }, leftover: '', mode: 'filter', expect: ['2025-i:reading-a', '2025-i:reading-b', '2025-i:reading-c', '2025-i:reading-d'], conf: '高', why: '多篇位；同一套卷内按试卷顺序 A→D。' },

  // ── b. type + topic / genre / 考点 ──
  { id: 'b01', cls: 'b', q: '环保主题的完形', chips: { type: 'cloze', topic: '环境保护' }, leftover: '', mode: 'filter', expect: ['2025-i:cloze', '2020-i:cloze'], conf: '高', why: '工单验收句；环保→主题群「环境保护」。' },
  { id: 'b02', cls: 'b', q: '记叙文完形', chips: { type: 'cloze', genre: '记叙' }, leftover: '', mode: 'filter', expect: ['2026-zhejiang-jan:cloze', '2025-i:cloze', '2025-ii:cloze', '2025-zhejiang-jan:cloze', '2023-ii:cloze'], conf: '中', why: '9 篇完形全是记叙，体裁条件不起区分作用；共 9 篇，前 5 按默认顺序（年份新在前，同年按 paperId）。' },
  { id: 'b03', cls: 'b', q: '说明文 语法填空', chips: { type: 'grammar-fill', genre: '说明' }, leftover: '', mode: 'filter', expect: ['2025-zhejiang-jan:grammar-fill', '2023-zhejiang-jan:grammar-fill', '2021-eight-provinces-jan:grammar-fill', '2020-i:grammar-fill', '2020-zhejiang-jan:grammar-fill'], conf: '高', why: '「说明文」→体裁说明；恰好 5 篇。' },
  { id: 'b04', cls: 'b', q: '人与动植物相关的阅读', chips: { type: 'reading', topic: '人与动植物' }, leftover: '', mode: 'filter', expect: ['2025-ii:reading-c', '2023-ii:reading-a', '2023-zhejiang-jan:reading-d', '2021-eight-provinces-jan:reading-d'], conf: '高', why: '子主题原词。' },
  { id: 'b05', cls: 'b', q: '议论文阅读', chips: { type: 'reading', genre: '议论' }, leftover: '', mode: 'filter', expect: ['2025-i:reading-c', '2025-zhejiang-jan:reading-b', '2023-zhejiang-jan:reading-b', '2023-zhejiang-jan:reading-c', '2021-eight-provinces-jan:reading-b'], conf: '中', why: '共 6 篇，前 5 按默认顺序，2020-i:reading-c 排第 6。' },
  { id: 'b06', cls: 'b', q: '科技类的阅读理解', chips: { type: 'reading', topic: '科学与技术' }, leftover: '', mode: 'filter', expect: ['2026-zhejiang-jan:reading-d', '2025-i:reading-a', '2025-zhejiang-jan:reading-d', '2023-zhejiang-jan:reading-c'], conf: '中', why: '「科技」→主题群科学与技术（含 科技发展、信息技术创新）。', guess: true },
  { id: 'b07', cls: 'b', q: '家庭生活话题的读后续写', chips: { type: 'writing.continuation', topic: '家庭生活' }, leftover: '', mode: 'filter', expect: ['2025-i:writing-continuation', '2020-zhejiang-jan:writing-continuation'], conf: '高', why: '子主题原词。' },
  { id: 'b08', cls: 'b', q: '关于志愿服务的七选五', chips: { type: 'seven-choices', topic: '志愿服务' }, leftover: '', mode: 'filter', expect: ['2025-ii:seven-choices'], conf: '高', why: '「关于」是停用词。' },
  { id: 'b09', cls: 'b', q: '新闻类阅读', chips: { type: 'reading', genre: '新闻' }, leftover: '', mode: 'filter', expect: ['2025-i:reading-d', '2021-eight-provinces-jan:reading-d'], conf: '中', why: '「新闻类」→体裁新闻；与写作 form「新闻报道」区分靠「阅读」。' },
  { id: 'b10', cls: 'b', q: '非谓语动词 语法填空', chips: { type: 'grammar-fill', facet: 'grammar-fill.given.verb.non-finite', sort: { by: 'facetCount', dir: 'desc' } }, leftover: '', mode: 'filter', expect: ['2026-zhejiang-jan:grammar-fill', '2021-eight-provinces-jan:grammar-fill', '2025-ii:grammar-fill', '2025-zhejiang-jan:grammar-fill', '2020-zhejiang-jan:grammar-fill'], conf: '高', why: '工单验收句；9 篇都有非谓语空。Owner 定按该考点空数从多到少排，同数再按默认顺序。空数：2026-zhejiang-jan:grammar-fill 3 空，2021-eight-provinces-jan:grammar-fill 3 空，2025-ii:grammar-fill 2 空，2025-zhejiang-jan:grammar-fill 2 空，2020-zhejiang-jan:grammar-fill 2 空；其余 4 篇各 1 空（2025-i、2023-ii、2023-zhejiang-jan、2020-i）。' },

  // ── c. numeric ──
  { id: 'c01', cls: 'c', q: '300词左右的阅读', chips: { type: 'reading', wordCount: { min: 270, max: 330 }, near: 300 }, leftover: '', mode: 'filter', expect: ['2025-zhejiang-jan:reading-d', '2025-ii:reading-b', '2020-i:reading-c', '2020-zhejiang-jan:reading-b', '2020-zhejiang-jan:reading-a'], conf: '高', why: '工单验收句；Owner 定「左右」= ±10%（270–330 词），按与 300 的距离排，距离相同再按默认顺序。' },
  { id: 'c02', cls: 'c', q: '近三年 读后续写', chips: { type: 'writing.continuation', yearRange: { min: 2024, max: 2026 } }, leftover: '', mode: 'filter', notice: '2024 年库里没有', expect: ['2026-zhejiang-jan:writing-continuation', '2025-i:writing-continuation', '2025-ii:writing-continuation', '2025-zhejiang-jan:writing-continuation'], conf: '高', why: '工单验收句；Owner 定以库内最新年份 2026 为基准，近三年 = 2024–2026。库里实际只有 2025、2026，结果要带提示「2024 年库里没有」。' },
  { id: 'c03', cls: 'c', q: '200词以内的语法填空', chips: { type: 'grammar-fill', wordCount: { max: 200 } }, leftover: '', mode: 'filter', expect: ['2026-zhejiang-jan:grammar-fill', '2023-ii:grammar-fill', '2023-zhejiang-jan:grammar-fill', '2021-eight-provinces-jan:grammar-fill', '2020-zhejiang-jan:grammar-fill'], conf: '中', why: '「以内」含 200（2026 卷恰好 200 词）。' },
  { id: 'c04', cls: 'c', q: '超过340词的长阅读', chips: { type: 'reading', wordCount: { min: 341 } }, leftover: '', mode: 'filter', expect: ['2026-zhejiang-jan:reading-c', '2023-zhejiang-jan:reading-b'], conf: '高', why: '347、344 词；「长」随数字一起吃掉。' },
  { id: 'c05', cls: 'c', q: '2020到2023年的七选五', chips: { type: 'seven-choices', yearRange: { min: 2020, max: 2023 } }, leftover: '', mode: 'filter', expect: ['2023-ii:seven-choices', '2023-zhejiang-jan:seven-choices', '2021-eight-provinces-jan:seven-choices', '2020-i:seven-choices', '2020-zhejiang-jan:seven-choices'], conf: '高', why: '年份区间，两端含。' },
  { id: 'c06', cls: 'c', q: '20个空的完形填空', chips: { type: 'cloze', questionCount: 20 }, leftover: '', mode: 'filter', expect: ['2020-zhejiang-jan:cloze'], conf: '高', why: '只有 2020 浙江 1 月卷完形是 20 空，其余 15 空。' },
  { id: 'c07', cls: 'c', q: '只有3道小题的阅读B篇', chips: { type: 'reading', slot: 'B', questionCount: 3 }, leftover: '', mode: 'filter', expect: ['2020-zhejiang-jan:reading-b'], conf: '高', why: 'B 篇通常 4 题，只有这一篇 3 题。' },
  { id: 'c08', cls: 'c', q: '2025年以后的语法填空', chips: { type: 'grammar-fill', yearRange: { min: 2025 } }, leftover: '', mode: 'filter', expect: ['2026-zhejiang-jan:grammar-fill', '2025-i:grammar-fill', '2025-ii:grammar-fill', '2025-zhejiang-jan:grammar-fill'], conf: '中', why: '「以后」按含 2025 处理。', guess: true },
  { id: 'c09', cls: 'c', q: '词数最多的七选五', chips: { type: 'seven-choices', sort: { by: 'wordCount', dir: 'desc' } }, leftover: '', mode: 'filter', expect: ['2023-zhejiang-jan:seven-choices', '2020-zhejiang-jan:seven-choices', '2023-ii:seven-choices', '2025-i:seven-choices', '2025-zhejiang-jan:seven-choices'], conf: '中', why: '排序意图（276、256、246、244、235 词），需要 sort 条件；sort 不在工单 §3 的拆词规则里，需补。' },
  { id: 'c10', cls: 'c', q: '去年新课标一卷的阅读', chips: { type: 'reading', year: 2025, paper: '新课标Ⅰ' }, leftover: '', mode: 'filter', expect: ['2025-i:reading-a', '2025-i:reading-b', '2025-i:reading-c', '2025-i:reading-d'], conf: '中', why: '去年 = 2025：Owner 定相对年份以库内最新年份 2026 为准，和 referenceDate=2026-12-03 算出来的一样。' },

  // ── d. content keywords ──
  { id: 'd01', cls: 'd', q: '微塑料', chips: {}, leftover: '微塑料', terms: ['微塑料', 'microplastic', 'microplastics'], mode: 'keyword', expect: ['2025-i:reading-d'], conf: '高', why: '工单验收句；中文只在简介，英文在原文。', dep: 'summary' },
  { id: 'd02', cls: 'd', q: 'climate change', chips: {}, leftover: 'climate change', terms: ['climate change'], mode: 'keyword', tiers: [['2026-zhejiang-jan:reading-d', '2023-zhejiang-jan:reading-d', '2021-eight-provinces-jan:reading-b'], ['2025-i:listening.long-form']], expect: ['2026-zhejiang-jan:reading-d', '2023-zhejiang-jan:reading-d', '2021-eight-provinces-jan:reading-b', '2025-i:listening.long-form'], conf: '中', why: '工单验收句；三篇阅读原文各出现一次，同等相关，按默认顺序；听力只在题干选项里出现，排最后。', dep: 'material+stems' },
  { id: 'd03', cls: 'd', q: '讲 AI 的说明文', chips: { genre: '说明' }, leftover: 'AI', terms: ['AI', '人工智能'], mode: 'keyword', tiers: [['2026-zhejiang-jan:reading-d'], ['2026-zhejiang-jan:reading-c']], expect: ['2026-zhejiang-jan:reading-d', '2026-zhejiang-jan:reading-c'], conf: '中', why: '工单验收句；SLEAP 篇以 AI 为主题排前，酒店评论篇只在结尾提到 AI 排后（相关度先于试卷顺序）；2023 浙江 C 篇讲 AI 但体裁是议论，被体裁条件排除。', dep: 'summary+material', guess: true },
  { id: 'd04', cls: 'd', q: '邀请信', chips: { type: 'writing.application' }, leftover: '邀请', terms: ['邀请'], mode: 'keyword', expect: ['2020-zhejiang-jan:writing-application'], conf: '中', why: '工单验收句；「信」→应用文，「邀请」作剩余词命中 form/function 与题面。', dep: 'writingMeta', guess: true },
  { id: 'd05', cls: 'd', q: '北京胡同', chips: {}, leftover: '北京胡同', terms: ['胡同', 'hutong', 'hutongs'], mode: 'keyword', expect: ['2023-zhejiang-jan:grammar-fill'], conf: '高', why: '「北京」不能被当成地区条件（库里没有北京卷）而报「库里没有」。', dep: 'summary' },
  { id: 'd06', cls: 'd', q: 'panda', chips: {}, leftover: 'panda', terms: ['panda', 'pandas'], mode: 'keyword', expect: ['2023-ii:grammar-fill'], conf: '高', why: '英文原文命中 8 次；需要简单词形归并 pandas。', dep: 'material' },
  { id: 'd07', cls: 'd', q: 'carbon footprint 阅读', chips: { type: 'reading' }, leftover: 'carbon footprint', terms: ['carbon footprint'], mode: 'keyword', expect: ['2021-eight-provinces-jan:reading-b'], conf: '高', why: '英文短语 + 题型。', dep: 'material' },
  { id: 'd08', cls: 'd', q: '魔术', chips: {}, leftover: '魔术', terms: ['魔术', 'magic'], mode: 'keyword', expect: ['2021-eight-provinces-jan:reading-c'], conf: '高', why: '中文只在简介；2023-ii 七选五原文有一次 magic，不应排前。', dep: 'summary' },
  { id: 'd09', cls: 'd', q: '向日葵农场 完形', chips: { type: 'cloze' }, leftover: '向日葵农场', terms: ['向日葵', 'sunflower'], mode: 'keyword', expect: ['2026-zhejiang-jan:cloze'], conf: '高', why: '中英都能命中。', dep: 'summary+material' },
  { id: 'd10', cls: 'd', q: 'food waste', chips: {}, leftover: 'food waste', terms: ['food waste'], mode: 'keyword', expect: ['2025-ii:reading-d'], conf: '高', why: '短语只在这一篇；单词 waste 另有 5 篇，短语优先。', dep: 'material' },

  // ── e. colloquial / abbreviations / typos / synonyms ──
  { id: 'e01', cls: 'e', q: '全国一卷 2025 七选五', chips: { year: 2025, paper: '新课标Ⅰ', type: 'seven-choices' }, leftover: '', mode: 'filter', expect: ['2025-i:seven-choices'], conf: '高', why: '工单验收句；全国一卷 = 新课标Ⅰ。' },
  { id: 'e02', cls: 'e', q: '7选5 浙江 2026', chips: { year: 2026, paper: '浙江', type: 'seven-choices' }, leftover: '', mode: 'filter', expect: ['2026-zhejiang-jan:seven-choices'], conf: '高', why: '「7选5」不能因 1 到 3 位数字被丢。' },
  { id: 'e03', cls: 'e', q: '23年新二卷 阅读七选五', chips: { year: 2023, paper: '新课标Ⅱ', type: 'seven-choices' }, leftover: '', mode: 'filter', expect: ['2023-ii:seven-choices'], conf: '高', why: '「阅读七选五」最长匹配为七选五，不能拆出阅读；「新二卷」= 新课标Ⅱ。' },
  { id: 'e04', cls: 'e', q: '语填 定从', chips: { type: 'grammar-fill', facet: 'grammar-fill.no-hint.conjunction.relative-clause', sort: { by: 'facetCount', dir: 'desc' } }, leftover: '', mode: 'filter', expect: ['2026-zhejiang-jan:grammar-fill', '2025-i:grammar-fill', '2025-ii:grammar-fill', '2025-zhejiang-jan:grammar-fill', '2021-eight-provinces-jan:grammar-fill'], conf: '中', why: '语填=语法填空，定从=定语从句；共 6 篇。和 b10 一样按考点空数排，但每篇都只有 1 空，结果就是默认顺序，2020-i 排第 6。空数：2026-zhejiang-jan:grammar-fill 1 空，2025-i:grammar-fill 1 空，2025-ii:grammar-fill 1 空，2025-zhejiang-jan:grammar-fill 1 空，2021-eight-provinces-jan:grammar-fill 1 空。' },
  { id: 'e05', cls: 'e', q: '完型 25年浙江', chips: { year: 2025, paper: '浙江', type: 'cloze' }, leftover: '', mode: 'filter', expect: ['2025-zhejiang-jan:cloze'], conf: '高', why: '常见错字「完型」→完形。' },
  { id: 'e06', cls: 'e', q: '小作文 2025 新课标2', chips: { year: 2025, paper: '新课标Ⅱ', type: 'writing.application' }, leftover: '', mode: 'filter', expect: ['2025-ii:writing-application'], conf: '高', why: '小作文 = 应用文；阿拉伯数字 2 = Ⅱ。' },
  { id: 'e07', cls: 'e', q: '大作文 23浙江', chips: { year: 2023, paper: '浙江', type: 'writing.continuation' }, leftover: '', mode: 'filter', expect: ['2023-zhejiang-jan:writing-continuation'], conf: '中', why: '新高考里大作文 = 读后续写（浙江卷也是）。', guess: true },
  { id: 'e08', cls: 'e', q: '八省 续写', chips: { paper: '八省联考', type: 'writing.continuation' }, leftover: '', mode: 'filter', expect: ['2021-eight-provinces-jan:writing-continuation'], conf: '高', why: '「八省」简称；「续写」→读后续写。' },
  { id: 'e09', cls: 'e', q: '2020山东卷阅读D', chips: { year: 2020, paper: '新课标Ⅰ', type: 'reading', slot: 'D' }, leftover: '', mode: 'filter', expect: ['2020-i:reading-d'], conf: '中', why: '2020 新高考Ⅰ卷即山东卷（导入来源记为「2020山东」），需要「山东(2020)」→新课标Ⅰ 的带年份别名。', guess: true },
  { id: 'e10', cls: 'e', q: 'Reading C 2025 卷一', chips: { year: 2025, paper: '新课标Ⅰ', type: 'reading', slot: 'C' }, leftover: '', mode: 'filter', expect: ['2025-i:reading-c'], conf: '中', why: '英文篇位写法 + 倒装「卷一」。' },

  // ── f. 库里没有 / partial miss ──
  { id: 'f01', cls: 'f', q: '2023 全国一卷 阅读 C', chips: { year: 2023, paper: '新课标Ⅰ', type: 'reading', slot: 'C' }, leftover: '', mode: 'none', missing: ['year+paper'], relax: ['year', 'paper'], expect: [], conf: '高', why: '工单验收句；2023 年有、新课标Ⅰ有，组合（2023 新课标Ⅰ）没有。相近栏：放宽卷别得 2023 两卷 C 篇，放宽年份得 2025/2020 新课标Ⅰ C 篇。' },
  { id: 'f02', cls: 'f', q: '2024年 七选五', chips: { year: 2024, type: 'seven-choices' }, leftover: '', mode: 'none', missing: ['year'], relax: ['year'], expect: [], conf: '高', why: '库里没有 2022、2024 年。' },
  { id: 'f03', cls: 'f', q: '2022 全国乙卷 完形', chips: { year: 2022, paper: '全国乙卷', type: 'cloze' }, leftover: '', mode: 'none', missing: ['year', 'paper'], relax: ['year', 'paper'], expect: [], conf: '高', why: '年份和卷别都不存在，两个都要报出。' },
  { id: 'f04', cls: 'f', q: '北京卷 阅读', chips: { paper: '北京卷', type: 'reading' }, leftover: '', mode: 'none', missing: ['paper'], relax: ['paper'], expect: [], conf: '高', why: '卷别词典要认识库外卷名（北京、天津、上海、全国甲乙）才能明说「没有」。' },
  { id: 'f05', cls: 'f', q: '短文改错', chips: { type: '短文改错' }, leftover: '', mode: 'none', missing: ['type'], relax: ['type'], expect: [], conf: '高', why: '旧全国卷题型，库里 0；不应退化成全文搜「短文」。' },
  { id: 'f06', cls: 'f', q: '模拟题 语法填空', chips: { sourceType: 'mock_exam', type: 'grammar-fill' }, leftover: '', mode: 'none', missing: ['sourceType'], relax: ['sourceType'], expect: [], conf: '高', why: '98 组全是真题（real_exam）。' },
  { id: 'f07', cls: 'f', q: '2020年1月浙江 阅读D篇', chips: { year: 2020, month: 1, paper: '浙江', type: 'reading', slot: 'D' }, leftover: '', mode: 'none', missing: ['slot'], relax: ['slot'], expect: [], conf: '高', why: '该卷只有 A–C 三篇阅读；局部缺失，卷存在、篇位不存在。' },
  { id: 'f08', cls: 'f', q: '关于太空探索的阅读', chips: { type: 'reading', topic: '宇宙探索' }, leftover: '', mode: 'none', missing: ['topic'], relax: ['topic'], expect: [], conf: '中', why: '「太空探索」→主题群「宇宙探索」（89 词表里有，含 地球奥秘探索、宇宙奥秘探索），库内 0 组；应报「库里没有」而不是退到全文（全文二字片段「探索」会误中 2023 浙江 A 篇「探索者营」）。', guess: true },
  { id: 'f09', cls: 'f', q: '讲 AI 的说明文，高难', chips: { genre: '说明', difficulty: '高' }, leftover: 'AI', terms: ['AI', '人工智能'], mode: 'keyword', outcome: 'unsupported-facet', notice: '暂不支持按难度找', tiers: [['2026-zhejiang-jan:reading-d'], ['2026-zhejiang-jan:reading-c']], expect: ['2026-zhejiang-jan:reading-d', '2026-zhejiang-jan:reading-c'], conf: '中', why: '工单验收句；难度全是 medium，显示「暂不支持按难度找」，其余条件照常，结果和顺序同 d03。' },
  { id: 'f10', cls: 'f', q: '九省联考 七选五', chips: { paper: '九省联考', type: 'seven-choices' }, leftover: '', mode: 'none', missing: ['paper'], relax: ['paper'], expect: [], conf: '中', why: '现有代码认识九省联考，但库里只有 2021 八省联考；不能把八省当九省。', guess: true },

  // ── g. ambiguous (two readings) ──
  { id: 'g01', cls: 'g', q: '应用文阅读', mode: 'ambiguous', conf: '高', why: 'Owner 已定：有「阅读」时，「应用文阅读」= 体裁为应用的阅读（A 篇那类广告、通知、说明）。另一种读法「应用文写作」不再作期望，只记在这里。共 7 篇，前 5 按默认顺序。',
    readings: [
      { label: '体裁=应用 的阅读（Owner 已定）', chips: { type: 'reading', genre: '应用' }, expect: ['2026-zhejiang-jan:reading-a', '2025-ii:reading-a', '2025-zhejiang-jan:reading-a', '2023-ii:reading-a', '2023-zhejiang-jan:reading-a'], prefer: true },
    ] },
  { id: 'g02', cls: 'g', q: '一卷 C篇', mode: 'ambiguous', conf: '中', guess: true, why: '新课标Ⅰ 在库里有 2020（新高考Ⅰ）和 2025 两套；不给年份时两套都算，新的在前。',
    readings: [
      { label: '两套新课标Ⅰ（优先）', chips: { paper: '新课标Ⅰ', type: 'reading', slot: 'C' }, expect: ['2025-i:reading-c', '2020-i:reading-c'], prefer: true },
      { label: '只取最新一套', chips: { year: 2025, paper: '新课标Ⅰ', type: 'reading', slot: 'C' }, expect: ['2025-i:reading-c'] },
    ] },
  { id: 'g03', cls: 'g', q: '2020 全国一卷 完形', mode: 'ambiguous', conf: '高', why: 'Owner 已定：给出 2020 新高考Ⅰ卷（山东卷）的完形，同时提示「旧全国Ⅰ卷库里没有」。2020 年的旧全国Ⅰ卷是另一套卷，不在库里；「只报库里没有」的读法不再作期望。',
    readings: [
      { label: '归一为新课标Ⅰ，另加提示（Owner 已定）', chips: { year: 2020, paper: '新课标Ⅰ', type: 'cloze' }, notice: '旧全国Ⅰ卷库里没有', expect: ['2020-i:cloze'], prefer: true },
    ] },
  { id: 'g04', cls: 'g', q: '2025新课标Ⅰ 作文', mode: 'ambiguous', conf: '高', why: 'Owner 已定：「作文」两篇写作都给，按试卷顺序应用文在前、读后续写在后。另一种读法「只要读后续写（大作文）」不再作期望，只记在这里。',
    readings: [
      { label: '两篇写作都要（Owner 已定）', chips: { year: 2025, paper: '新课标Ⅰ', type: 'writing' }, expect: ['2025-i:writing-application', '2025-i:writing-continuation'], prefer: true },
    ] },
  { id: 'g05', cls: 'g', q: 'AI 阅读', mode: 'ambiguous', conf: '中', guess: true, why: '「AI」字面只在原文出现；概念上「人工智能」还覆盖 2023 浙江 C 篇（原文写 artificial intelligence）。取概念读法。顺序：以 AI 为主题的篇目在前（新的在前），只在结尾提到 AI 的 2026 浙江 C 篇在后。',
    readings: [
      { label: '概念：AI = 人工智能 = artificial intelligence（优先）', chips: { type: 'reading' }, leftover: 'AI', terms: ['AI', '人工智能', 'artificial intelligence'], tiers: [['2026-zhejiang-jan:reading-d', '2023-zhejiang-jan:reading-c'], ['2026-zhejiang-jan:reading-c']], expect: ['2026-zhejiang-jan:reading-d', '2023-zhejiang-jan:reading-c', '2026-zhejiang-jan:reading-c'], prefer: true },
      { label: '字面 AI', chips: { type: 'reading' }, leftover: 'AI', terms: ['AI'], tiers: [['2026-zhejiang-jan:reading-d'], ['2026-zhejiang-jan:reading-c']], expect: ['2026-zhejiang-jan:reading-d', '2026-zhejiang-jan:reading-c'] },
    ] },
  { id: 'g06', cls: 'g', q: '长一点的阅读', mode: 'ambiguous', conf: '低', guess: true, why: '「长」可指词数多，也可指 D 篇（压轴长篇）。取词数降序（sort 不在工单拆词规则里）。',
    readings: [
      { label: '按词数降序（优先）', chips: { type: 'reading', sort: { by: 'wordCount', dir: 'desc' } }, expect: ['2026-zhejiang-jan:reading-c', '2023-zhejiang-jan:reading-b', '2025-zhejiang-jan:reading-b', '2025-ii:reading-d', '2021-eight-provinces-jan:reading-c'], prefer: true },
      { label: '理解为 D 篇', chips: { type: 'reading', slot: 'D' }, expect: ['2026-zhejiang-jan:reading-d', '2025-i:reading-d', '2025-ii:reading-d', '2025-zhejiang-jan:reading-d', '2023-ii:reading-d'] },
    ] },
  { id: 'g07', cls: 'g', q: '环境', mode: 'ambiguous', conf: '低', guess: true, why: '「环境」可落到主题群「环境保护」，也可落到子主题「自然环境」「生态环境」。取主题群读法：卡片主题 14 组，加上听力片段主题 1 组（2025-i 长对话，第 18–20 题，人与环境），共 15 组，前 5 按默认顺序。2025-i 长对话排第 2 的前提是听力片段主题进索引；不进索引时它不出现，后面各组前移一位。',
    readings: [
      { label: '主题群 环境保护（优先）', chips: { topic: '环境保护' }, expect: ['2026-zhejiang-jan:reading-d', '2025-i:listening.long-form', '2025-i:reading-a', '2025-i:reading-d', '2025-i:cloze'], prefer: true },
      { label: '子主题 自然环境/生态环境', chips: { topic: ['自然环境', '生态环境'] }, expect: ['2025-ii:grammar-fill', '2025-zhejiang-jan:reading-c', '2023-ii:reading-a', '2020-i:cloze'] },
    ] },
  { id: 'g08', cls: 'g', q: '新闻报道', mode: 'ambiguous', conf: '中', guess: true, why: '体裁「新闻」（5 组）或应用文写作任务「报道」（form 含报道的 2 篇）。「报道」更像写作任务，取写作读法。',
    readings: [
      { label: '写作 form 含「报道」（优先）', chips: { type: 'writing.application' }, leftover: '报道', terms: ['报道'], expect: ['2023-zhejiang-jan:writing-application', '2020-i:writing-application'], prefer: true },
      { label: '体裁=新闻', chips: { genre: '新闻' }, leftover: '报道', expect: ['2025-i:reading-d', '2025-i:grammar-fill', '2023-zhejiang-jan:writing-application', '2021-eight-provinces-jan:reading-d', '2020-i:writing-application'] },
    ] },
  { id: 'g09', cls: 'g', q: '图书馆', mode: 'ambiguous', conf: '低', guess: true, why: '笔试篇目（馆际互借、童年借书、爱护图书）与听力短对话都提到图书馆。取笔试读法。2026 浙江应用文（爱护图书馆书籍）和 2025 浙江 A 篇（馆际互借）以图书馆为主要内容，按默认顺序；2020 浙江 A 篇写童年借书，图书管理员只是背景，中文简介里没有「图书馆」，排最后。另有 3 篇原文只顺带出现 library 一次，不进前列。',
    readings: [
      { label: '笔试正文/写作（优先）', chips: {}, leftover: '图书馆', terms: ['图书馆', 'library'], tiers: [['2026-zhejiang-jan:writing-application', '2025-zhejiang-jan:reading-a'], ['2020-zhejiang-jan:reading-a']], expect: ['2026-zhejiang-jan:writing-application', '2025-zhejiang-jan:reading-a', '2020-zhejiang-jan:reading-a'], prefer: true },
      { label: '含听力片段', chips: { type: 'listening' }, leftover: '图书馆', terms: ['图书馆', 'library'], expect: ['2023-zhejiang-jan:listening.short-dialogue', '2020-zhejiang-jan:listening.short-dialogue'] },
    ] },
  { id: 'g10', cls: 'g', q: '2025 浙江卷 阅读C', mode: 'ambiguous', conf: '高', why: 'Owner 已定：只给 2025 年 1 月浙江卷，并提示 6 月浙江考生用的是新课标Ⅰ卷。「浙江 2025 年 6 月用新课标Ⅰ」是 Owner 认可的推断，库里没有存这条数据。另一种读法（给 2025-i:reading-c）不再作期望。',
    readings: [
      { label: '2025 年 1 月浙江卷，另加提示（Owner 已定）', chips: { year: 2025, paper: '浙江', type: 'reading', slot: 'C' }, notice: '库里的 2025 浙江卷是 1 月卷；6 月浙江考生用的是新课标Ⅰ卷', expect: ['2025-zhejiang-jan:reading-c'], prefer: true },
    ] },

  // ── h. listening ──
  { id: 'h01', cls: 'h', q: '2025 新课标一卷 听力', chips: { year: 2025, paper: '新课标Ⅰ', type: 'listening' }, leftover: '', mode: 'filter', expect: ['2025-i:listening.short-dialogue', '2025-i:listening.long-form'], conf: '高', why: '两组都要；按试卷顺序短对话在前、长对话在后。' },
  { id: 'h02', cls: 'h', q: '浙江2026 听力短对话', chips: { year: 2026, paper: '浙江', type: 'listening.short-dialogue' }, leftover: '', mode: 'filter', expect: ['2026-zhejiang-jan:listening.short-dialogue'], conf: '高', why: '「短对话」= 第一节。' },
  { id: 'h03', cls: 'h', q: '23新课标二卷 听力长对话', chips: { year: 2023, paper: '新课标Ⅱ', type: 'listening.long-form' }, leftover: '', mode: 'filter', expect: ['2023-ii:listening.long-form'], conf: '高', why: '「长对话」→第二节（long-form 也含独白）。' },
  { id: 'h04', cls: 'h', q: '关于手机的听力', chips: { type: 'listening' }, leftover: '手机', terms: ['手机', 'phone', 'phones', 'mobile'], mode: 'keyword', tiers: [['2026-zhejiang-jan:listening.long-form', '2025-ii:listening.long-form'], ['2025-zhejiang-jan:listening.long-form']], expect: ['2026-zhejiang-jan:listening.long-form', '2025-ii:listening.long-form', '2025-zhejiang-jan:listening.long-form'], conf: '中', why: '只在听力片段中文摘要里：2026 手机数据安全、2025Ⅱ 上课用手机，手机是话题本身，按默认顺序；2025 浙江只在招聘要求里提到手机，排最后。需要片段摘要进索引。另有 3 组听力题干含 phone（打电话），不算「手机」话题。', dep: 'listeningSummary' },
  { id: 'h05', cls: 'h', q: '听力 气候变化', chips: { type: 'listening' }, leftover: '气候变化', terms: ['气候变化', 'climate change'], mode: 'keyword', expect: ['2025-i:listening.long-form'], conf: '中', why: '中文摘要写「应对气候变化」，英文在选项里。', dep: 'listeningSummary+stems' },
  { id: 'h06', cls: 'h', q: '音乐相关的听力材料', chips: { type: 'listening' }, leftover: '音乐', terms: ['音乐', 'music', 'concert'], mode: 'keyword', tiers: [['2026-zhejiang-jan:listening.long-form', '2021-eight-provinces-jan:listening.long-form'], ['2020-i:listening.long-form']], expect: ['2026-zhejiang-jan:listening.long-form', '2021-eight-provinces-jan:listening.long-form', '2020-i:listening.long-form'], conf: '中', why: '前两组的片段主题是「音乐领域…」，按默认顺序；2020-i 只是送音乐会门票，排最后。', dep: 'listeningSummary+topics' },
  { id: 'h07', cls: 'h', q: '听力 职业规划 话题', chips: { type: 'listening', topic: '个人职业倾向' }, leftover: '', mode: 'filter', expect: ['2025-ii:listening.long-form', '2025-zhejiang-jan:listening.long-form', '2023-zhejiang-jan:listening.long-form', '2020-i:listening.long-form'], conf: '低', why: '「职业规划」需映射到子主题「个人职业倾向」（片段级主题）。', dep: 'listeningSegmentTopic', guess: true },
  { id: 'h08', cls: 'h', q: 'Seattle 听力', chips: { type: 'listening' }, leftover: 'Seattle', terms: ['Seattle'], mode: 'keyword', expect: ['2020-i:listening.long-form'], conf: '高', why: '英文专名只在听力题干里。', dep: 'stems' },
  { id: 'h09', cls: 'h', q: '近三年听力', chips: { type: 'listening', yearRange: { min: 2024, max: 2026 } }, leftover: '', mode: 'filter', notice: '2024 年库里没有', expect: ['2026-zhejiang-jan:listening.short-dialogue', '2026-zhejiang-jan:listening.long-form', '2025-i:listening.short-dialogue', '2025-i:listening.long-form', '2025-ii:listening.short-dialogue'], conf: '高', why: '近三年 = 2024–2026（同 c02），要提示「2024 年库里没有」。共 8 组，前 5 按默认顺序，同一套卷短对话在前。' },
  { id: 'h10', cls: 'h', q: '听力独白', chips: { type: 'listening.long-form' }, leftover: '', mode: 'filter', outcome: 'unsupported-facet', notice: '独白暂不能单独筛', expect: ['2026-zhejiang-jan:listening.long-form', '2025-i:listening.long-form', '2025-ii:listening.long-form', '2025-zhejiang-jan:listening.long-form', '2023-ii:listening.long-form'], conf: '低', why: '独白只能在片段层面区分，组层面只有长对话组（9 组，前 5 按默认顺序）；应提示「独白暂不能单独筛」。', guess: true },
]
