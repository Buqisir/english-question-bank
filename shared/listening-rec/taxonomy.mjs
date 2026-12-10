// 听力「再练同类」用到的两套标签（Spec「听力题本 · 听后训练与相似推荐 Spec v2」第一刀，Owner 2026-12-08「开干」）。
// 设问类型：英文题干规则分类 v3（10 类，留出集 85% 一致）。陷阱：错项陷阱 v2（8 类 + other）。
// 两套都离线标好、按卷上传；服务器读时不调 AI。

export const LISTENING_REC_LABELS_SCHEMA = 'listening-rec-labels-v1'
export const LISTENING_REC_LABELS_FILE = 'listening-rec-labels-v1.json'

export const STEM_TYPES = Object.freeze({
  main_idea: '主旨话题',
  relationship: '人物关系',
  place: '地点场景',
  time_number: '时间数字',
  attitude: '观点态度',
  intention: '意图建议',
  next_action: '下一步计划',
  reason: '原因',
  implication: '言外之意',
  detail: '细节事实',
})

export const TRAP_TYPES = Object.freeze({
  ting_ci_lian_xiang: '听词联想',
  zhang_guan_li_dai: '张冠李戴',
  fou_ding_zhuan_zhe: '否定转折',
  shu_zi_ji_suan: '数字计算',
  shi_tai_wei_fa_sheng: '时态错位',
  yi_pian_gai_quan: '以偏概全',
  cai_ce_ti_wen: '猜测或提问',
  ji_hua_bei_gai: '原计划被改',
  other: '其他',
})

// 「我的错题」里每类坑的 ⓘ 说明：这类错项长什么样、下次听的时候盯什么。
export const TRAP_HINTS = Object.freeze({
  ting_ci_lian_xiang: '选项里有录音里出现过的词或近音词，意思却不对。别见词就选，要听整句在说什么。',
  zhang_guan_li_dai: '选项内容录音里有，但说的是另一个人或另一件事。听的时候记住“谁、对什么”。',
  fou_ding_zhuan_zhe: '选项被录音明确否定或被 but、actually 推翻。听到否定和转折词，答案多在后面。',
  shu_zi_ji_suan: '选项是录音里的另一个数字或时间，或要算一下才对。边听边记下所有数字。',
  shi_tai_wei_fa_sheng: '选项是过去或以后的事，题目问的却是另一个时间。注意时态和 used to、will。',
  yi_pian_gai_quan: '题目问主旨或目的，选项只是顺带提到的细节。先想整段为什么说这些。',
  cai_ce_ti_wen: '选项只是有人猜测、提问或建议，不是最后的结论。听到最后确定的说法再选。',
  ji_hua_bei_gai: '选项是原来的安排，录音后面改了或取消了。听到 change、instead、cancel 要留意。',
  other: '这道题的错项不属于常见的几类坑，回到原文找答案依据。',
})

// 听词联想占全部错项一半以上，同陷阱时只算半分，不然它会盖过设问类型和话题。
export const TRAP_WEIGHTS = Object.freeze({ ting_ci_lian_xiang: 0.5, other: 0 })

// weak：最弱格加分的上限（弱度 1 时），比话题小、比语速大：同类里先推弱项，不压过「同类」本身（底座 A，2026-12-10）。
export const SCORE = Object.freeze({ stemType: 3, trap: 2, topic: 1.5, rate: 0.5, weak: 1, rateTolerance: 0.15 })
