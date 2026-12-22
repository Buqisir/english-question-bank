// 新卷该进哪个特色分类（BUB-570）。导题送审时跑，只给建议，不改数据：
//   listed  对照表里已有这份卷；
//   sure    卷名自己写明了唯一一个系列（如「巴蜀中学」「浙江强基联盟」「嘉兴市2026届高三第一次模拟考试」）；
//   ask     有迹象但卷名没写明，要人看原卷确认（南开的卷名只写「重庆市高2026届高三第X次质量检测」）；
//   none    没有迹象，或不是高三卷。
import { paperInSeries } from './paperSeries.mjs'

// 城市：去掉「X市」、年份届次和统考卷名的套话以后什么都不剩，才算全市统考。剩下的字多半是区县、学校或联盟，只算迹象。
const CITY_BOILERPLATE = new RegExp([
  '普通高中(?:学校)?', '普通高考', '部分学(?:校|生)', '高中三年级', '高中(?=毕业)', '毕业(?:年级|班|生)?', '高三(?:年级)?', '年级',
  '第[一二三四五六七八九十]+(?:次|学期)', '[上下]学期', '学年度?', '20\\d\\d', '\\d+月?', '[一二三四五六七八九十]+月', '[年届]',
  '教学(?:质量|情况)?', '学业(?:质量|水平)?', '质量', '学情', '适应性', '基础', '摸底', '综合', '统一', '阶段', '期[初中末]', '开学',
  '调研', '检测', '测试', '模拟', '诊断', '训练', '统考', '考试', '练习', '[一二三]模', '高考',
  '英语', '学科', '试题卷', '试题', '试卷', '卷', '[（(][一二三四五六七八九十]+[）)]', '[-—~～－·、，]',
].join('|'), 'gu')
const CITYWIDE_EXAM = /调研|模拟|检测|测试|统考|考试|练习|训练|诊断|[一二三]模/u
const city = name => ({
  sure: { test: text => text.includes(`${name}市`) && CITYWIDE_EXAM.test(text) && text.replace(`${name}市`, '').replace(CITY_BOILERPLATE, '') === '' },
  ask: new RegExp(name, 'u'),
})

/** sure：卷名写明（同名的外省联盟、分校不算）；ask：只算迹象（卷名或 paperId）。 */
const RULES = {
  'city.wenzhou': city('温州'),
  'city.jiaxing': city('嘉兴'),
  'city.hangzhou': { ...city('杭州'), ask: /杭州(?!二中|第二中学)/u },
  'city.shenzhen': city('深圳'),
  'city.guangzhou': city('广州'),
  'city.wuhan': city('武汉'),
  'city.suxichangzhen': { sure: /苏锡常镇/u, ask: /苏州.{0,3}无锡.{0,3}常州.{0,3}镇江|suxichangzhen/u },
  'city.nanjing': city('南京'),
  'city.qingdao': city('青岛'),
  'city.xiamen': city('厦门'),
  'city.shijiazhuang': city('石家庄'),
  'alliance.qiangji': { sure: /浙江(?:省)?强基联盟/u, ask: /强基|qiangji/u },
  'alliance.z20': { sure: /Z20.{0,2}名校联盟/iu, ask: /Z20/iu },
  'alliance.jiuxiao': { sure: /湖南.*九校联盟/u, ask: /湖南.*九校|九校联盟|jiuxiao/u },
  'alliance.jiangnan10': { sure: /江南十校/u, ask: /jiangnan-?(?:10|shixiao|ten)/u },
  'alliance.t8': { sure: /(?<![A-Z0-9])T8(?!\d)/iu, ask: /八省八校/u },
  'school.bashu': { sure: /巴蜀中学/u, ask: /巴蜀|bashu/u },
  // 天津也有南开，只有写明重庆南开才算准。
  'school.nankai': { sure: /重庆(?:市)?南开中学/u, ask: /南开|nankai|重庆市高20\d\d届高三.{0,3}第.{1,3}次质量检测/u },
  'school.changjun': { sure: /长郡中学/u, ask: /长郡|changjun/u },
  'school.hangzhou2': { sure: /杭州(?:市)?(?:二中|第二中学)/u, ask: /杭二中/u },
  'school.yali': { sure: /雅礼中学/u, ask: /雅礼|yali(?!an)/u },
  'school.zhenhai': { sure: /镇海中学/u, ask: /镇海|zhenhai/u },
  kangde: { sure: /康德/u, ask: /kangde|重庆.*联合诊断检测/u },
}
export const PAPER_SERIES_RULE_KEYS = Object.keys(RULES)

// 名单只收高三卷。只写「2027届」不算写明高三：同一届在前一年还是高二。
const SENIOR_THREE = /高三|高中三年级|毕业|高考(?!备考)|高等学校招生|[一二三]模/u
const NOT_SENIOR_THREE = /高[一二](?!三)|高20\d\d级|(?:^|-)(?:g|gao|grade-?|senior-)(?:1[01]|[12]|one|two)(?:-|$)/u
// 几个学校、几个地方一起考的卷不直接归给其中一家，要人确认。
const JOINT = /[两二三四五六七八九十]+(?:校|地市|市)|市、[^、]{2,4}市/u

export function suggestPaperSeries({ paperId, paperName }) {
  const listed = PAPER_SERIES_RULE_KEYS.filter(key => paperInSeries(paperId, key))
  return listed.length > 0 ? { status: 'listed', keys: listed } : matchPaperSeries({ paperId, paperName })
}

/** 只按卷名和 paperId 判断，不看对照表。 */
export function matchPaperSeries({ paperId, paperName }) {
  const name = String(paperName ?? '').replace(/\s+/gu, '')
  const id = String(paperId ?? '')
  if (NOT_SENIOR_THREE.test(name) || NOT_SENIOR_THREE.test(id)) return { status: 'none', keys: [] }
  const sure = PAPER_SERIES_RULE_KEYS.filter(key => RULES[key].sure.test(name))
  const hinted = PAPER_SERIES_RULE_KEYS.filter(key => RULES[key].sure.test(name) || RULES[key].ask.test(name) || RULES[key].ask.test(id))
  const manySchools = sure.some(key => key.startsWith('school.')) && /联考|联合|等校|[、与和及]/u.test(name.replace('炎德·英才大联考', ''))
  const joint = manySchools || /分校/u.test(name) || JOINT.test(name.replace(/江南十校|九校联盟|苏锡常镇四市/gu, ''))
  if (sure.length === 1 && !joint && SENIOR_THREE.test(name)) return { status: 'sure', keys: sure }
  return hinted.length > 0 ? { status: 'ask', keys: hinted } : { status: 'none', keys: [] }
}
