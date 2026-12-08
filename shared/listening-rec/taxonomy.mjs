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

// 听词联想占全部错项一半以上，同陷阱时只算半分，不然它会盖过设问类型和话题。
export const TRAP_WEIGHTS = Object.freeze({ ting_ci_lian_xiang: 0.5, other: 0 })

export const SCORE = Object.freeze({ stemType: 3, trap: 2, topic: 1.5, rate: 0.5, rateTolerance: 0.15 })
