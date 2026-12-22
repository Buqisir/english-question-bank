// 新卷该进哪个特色分类（BUB-570）。导题送审时跑，只给建议，不改数据：
//   listed  对照表里已有这份卷；
//   sure    卷名自己写明了唯一一个系列（如「巴蜀中学」「浙江强基联盟」「嘉兴市2026届高三第一次模拟考试」）；
//   ask     有迹象但卷名没写明，要人看原卷确认（南开的卷名只写「重庆市高2026届高三第X次质量检测」）；
//   none    没有迹象，或不是高三卷。
import { PAPER_SERIES, paperInSeries } from './paperSeries.mjs'

// 城市：卷名要写「X市」并且是全市的统考、调研或模拟；带学校、区县、「N 校」字样的只算迹象。
// 「普通高中（学校）」「部分学校」是全市统考卷名里的套话，先去掉再看。
const CITY_BOILERPLATE = /普通高中(?:学校)?|部分学校|高中毕业|高中(?=三年级)/gu
const NOT_CITYWIDE = /[一二三四五六七八九十]中|附中|中学|学校|附属|实验|外国语|高中|联盟|联考|协作|[\p{Script=Han}]校|[区县]/u
const CITYWIDE_EXAM = /调研|模拟|检测|测试|统考|统一考试|适应性|诊断|[一二三]模|期[中末初]|阶段训练|开学考试/u
const city = name => ({
  sure: { test: text => text.includes(`${name}市`) && CITYWIDE_EXAM.test(text) && !NOT_CITYWIDE.test(text.replace(CITY_BOILERPLATE, '')) },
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
const SENIOR_THREE = /高三|高中三年级|毕业|高考|高等学校招生|[一二三]模/u
const NOT_SENIOR_THREE = /高[一二](?!三)|高20\d\d级|(?:^|-)(?:g|gao|grade-?|senior-)(?:1[01]|[12]|one|two)(?:-|$)/u
// 几个学校、几个地方一起考的卷不直接归给其中一家，要人确认。
const JOINT = /[两二三四五六七八九十]+(?:校|地市|市)|市、[^、]{2,4}市/u

export function paperSeriesLabel(key) {
  const [seriesId, childId] = key.split('.')
  const series = PAPER_SERIES.find(item => item.id === seriesId)
  const child = series?.children?.find(item => item.id === childId)
  return child ? `${series.label} · ${child.label}` : series?.label ?? key
}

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
  const joint = /分校/u.test(name) || JOINT.test(name.replace(/江南十校|九校联盟|苏锡常镇四市/gu, ''))
  if (sure.length === 1 && !joint && SENIOR_THREE.test(name)) return { status: 'sure', keys: sure }
  return hinted.length > 0 ? { status: 'ask', keys: hinted } : { status: 'none', keys: [] }
}
