// 卷子短名（词条出处、听力题本题单、我的错题）：真题「2025 新课标 I 卷」、模拟「2026 太原二模」。
// 从 server/paper-dictionary/otter.mjs 搬来，前后端共用（听力题本规划 D，2026-12-10）。
const MONTHS = { jan: 1, feb: 2, jun: 6, jul: 7 }
const ROUNDS = { first: '一', second: '二', third: '三' }
const MOCK_SHORT_TITLES = {
  'paper-mock-zhejiang-zhenhai-2026-05-gaokao-mock-test': '2026 镇海中学 5 月模拟',
  'paper-mock-hubei-edongnan-2025-11-senior-three-midterm-joint-exam': '2025 鄂东南 11 月期中联考',
  'paper-mock-hunan-huaihua-2026-03-nine-school-alliance-second-joint-exam-first-gaokao-mock': '2026 湖南九校二联暨怀化一模',
  'paper-mock-hubei-five-cities-2025-09-senior-three-first-quality-monitoring': '2025 湖北五地市州质量监测',
  'paper-mock-zhejiang-2026-02-gaosan-fanxiao-liankao': '2026 浙江四联盟返校联考',
  'paper-mock-hubei-yuanchuang-alliance-2025-11-senior-three-stage-training': '2025 圆创联盟 11 月阶段训练',
  'paper-mock-zhejiang-zhedongbei-county-alliance-2025-11-senior-three-diagnostic-test': '2025 浙东北县域名校联盟 11 月诊断',
  'paper-mock-zhejiang-z20-alliance-2025-12-senior-three-second-joint-exam': '2025 Z20+ 名校联盟二联',
  'paper-mock-jiangsu-suzhou-nanjing-nine-schools-2025-12-senior-three-first-round-review-joint-assessment': '2025 苏州南京九校 12 月调研',
  'paper-mock-hubei-huazhong-normal-university-first-affiliated-high-school-2026-05-adaptability-test-v2': '2026 华师一附中 5 月适应性检测',
  'paper-mock-zhejiang-hangzhou-2026-april-three-province-joint-exam': '2026 三省三校联考',
  'paper-mock-fujian-2026-01-first-quality-test': '2026 福建六市 1 月检测',
  'paper-mock-jiangsu-nanjing-yancheng-2026-01-first-semester-final-survey': '2026 南京、盐城 1 月期末',
  // 一个市里的区自己出的卷，和全市的分开写。
  'paper-mock-chongqing-jiulongpo-2025-11-senior-three-first-semester-midterm-exam': '2025 重庆九龙坡 11 月期中',
  'paper-mock-zhejiang-shaoxing-keqiao-2025-12-senior-three-adaptability-exam': '2026 绍兴柯桥 1 月适应性检测',
  'paper-mock-zhejiang-jinhua-yiwu-shaoxing-keqiao-2026-05-adaptability-exam': '2026 义乌、柯桥 5 月适应性考试',
  // 同一个月考了两次以上，只写月份分不开（BUB-658）。
  'paper-mock-chongqing-bashu-2026-10-first': '2026 巴蜀中学第一次质量检测',
  'paper-mock-chongqing-bashu-2026-10-second': '2026 巴蜀中学第二次质量检测',
  'paper-mock-chongqing-bashu-2026-10-sixth': '2026 巴蜀中学第六次质量检测',
  'paper-mock-shandong-qingdao-2026-05-second-adaptability': '2026 青岛第二次适应性检测',
  'paper-mock-shandong-qingdao-2026-05-third-adaptive-test': '2026 青岛第三次适应性检测',
}

// 考试类别照卷名写全，不截成半个词（适应性 → 适应性检测、适应性考试、适应性练习；诊断 → 诊断性测试）；卷名没写后半截的给一个（BUB-658）。
const EXAM_NOUN = '考试|测试|检测|练习|联考|训练'
function examKind(compact) {
  const [found] = /模拟|适应性|期中|期末|联考|月考|调研|检测|诊断|摸底|(?:阶段|针对性)?训练/.exec(compact) ?? []
  if (found === '适应性') return `适应性${new RegExp(`适应性(${EXAM_NOUN})`).exec(compact)?.[1] ?? '检测'}`
  if (found === '诊断') return `诊断性${new RegExp(`诊断性?(${EXAM_NOUN})`).exec(compact)?.[1] ?? '考试'}`
  if (found === '摸底') return `摸底${new RegExp(`摸底(?:质量)?(${EXAM_NOUN})`).exec(compact)?.[1] ?? '考试'}`
  return found
}

// 几个市合考的：「苏北七市」照写，「徐州、淮安、宿迁、连云港四地市」写「徐州等四地市」，两个市的都写出来。
function jointCities(compact) {
  const found = /^((?:\p{Script=Han}+?[、 ])*)([\p{Script=Han}]*?)([两二三四五六七八九十]地?市)/u.exec(compact.replace(/^[\p{Script=Han}]{2,3}省(?=.*、)/u, ''))
  if (!found) return null
  const names = [...found[1].split(/[、 ]/u), found[2]].filter(Boolean)
  if (names.length === 1) return `${names[0]}${found[3]}`
  return names.length === 2 ? names.join('、') : `${names[0]}等${found[3]}`
}

const HAN_MONTHS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二']

/** 月份一律写「10 月」：前后空一格，不用汉字数字。「月考」前面没有月份的不动。 */
function spacedMonth(short) {
  return short.replace(/\s*(?:(?<!\d)(1[0-2]|[1-9])|(?<![一二三四五六七八九十第])(十[一二]?|[一二三四五六七八九]))\s*月(?!\s*\d{1,2}\s*日)份?\s*/gu,
    (_all, digits, han) => ` ${digits ?? HAN_MONTHS.indexOf(han) + 1} 月`).trim()
}

export function shortPaperTitle(paperId, paperTitle) {
  if (Object.hasOwn(MOCK_SHORT_TITLES, paperId)) return MOCK_SHORT_TITLES[paperId]
  const title = paperTitle.normalize('NFKC')
  const exam = /^paper-gaokao-(\d{4})-(.+)$/.exec(paperId)
  if (exam) {
    const [, year, series] = exam
    const regional = /^(zhejiang|four-provinces|eight-provinces|nine-provinces)-([a-z]+)$/.exec(series)
    if (regional) {
      const names = { zhejiang: '浙江', 'four-provinces': '四省联考', 'eight-provinces': '八省联考', 'nine-provinces': '九省联考' }
      const name = series === 'eight-provinces-jan' && /适应性演练/.test(title) ? '八省适应性演练' : names[regional[1]]
      return `${year} ${name}${MONTHS[regional[2]] ? ` ${MONTHS[regional[2]]} 月` : ''}`
    }
    const volume = /(新高考|新课标|全国)\s*(?:全国)?\s*(I{1,3}|甲|乙|丙)\s*卷?(?=[)\s]|$)/.exec(title)
    if (volume) return `${year} ${volume[1]}${/[A-Z]/.test(volume[2]) ? ` ${volume[2]} ` : volume[2]}卷`
    // 卷面只写了考试全称、没写卷别（2021-i）：按卷号和年份补，2020–2022 叫新高考，2023–2025 叫新课标，2026 起叫全国。
    const numbered = /^(i{1,3})$/.exec(series)?.[1].toUpperCase()
    if (numbered) return `${year} ${year < 2023 ? '新高考' : year < 2026 ? '新课标' : '全国'} ${numbered} 卷`
    const national = /^national-(i{1,3}|a|b|c)$/.exec(series)?.[1]
    if (national) return `${year} 全国${{ a: '甲', b: '乙', c: '丙' }[national] ?? ` ${national.toUpperCase()} `}卷`
  }

  const date = /-(20\d\d)(?:-(0[1-9]|1[0-2]|mar|apr))?(?=-|$)/.exec(paperId)
  const printedYear = title.match(/(?:20\d\d\s*[-~—～]\s*)?(20\d\d)\s*(?:届|年|学年)/)?.[1]
  // 学生手里的卷子印的是卷名：卷名写了年月就按卷名，卷号里的只在卷名没写时用（绍兴柯桥卷号 2025-12，卷名 2026 年 1 月）。
  const printed = /(20\d\d)\s*年\s*(\d{1,2})\s*月/.exec(title)
  const printedMonth = Number(printed?.[2] ?? /(?<!\d)(1[0-2]|[1-9])\s*月/.exec(title)?.[1] ?? 0)
    || '零一二三四五六七八九'.indexOf(/(?<![十\p{Script=Han}])([一二三四五六七八九])月(?!考)/u.exec(title)?.[1] ?? '零')
  // 「2026届高三上学期开学」「2025-2026学年第一学期期中」「2026届10月」考在前一年秋天；1 月的期末、零模仍是 2026。
  // 单写「2025学年第一学期」的，2025 就是秋天那一年。
  const endYear = /20\d\d\s*[-~/—～]\s*(20\d\d)|(20\d\d)\s*届/.exec(title)
  const autumn = !printed && endYear && (/(?:上|第一)学期.*(?:开学|期中)/.test(title) || printedMonth >= 8) ? String((endYear[1] ?? endYear[2]) - 1) : null
  const year = printed?.[1] ?? autumn ?? date?.[1] ?? printedYear
  const month = printedMonth || (date?.[2] === 'mar' ? 3 : date?.[2] === 'apr' ? 4 : Number(date?.[2]))
  const compact = title
    .replace(/高?(?:20\d\d\s*[-~—～]\s*)?20\d\d\s*(?:学年度?|年度|届|年)?(?:\s*\d{1,2}\s*月)?/g, '')
    .replace(/普通高等学校招生全国统一考试|普通高中毕业班|高中毕业班|高三年级|高三|英语(?:学科)?[\s]*(?:试题卷?|试卷|试题)?/g, '')
    .replace(/杭州第二中学/, '杭州二中').replace(/高中\(县中\)发展共同体/, '县中')
    .replace(/(?:第[一二]|[上下])学期|高考考前/g, '').trim()
  const matched = /(?:[\p{Script=Han}]{2,6}省)?([\p{Script=Han}]{2,8})(?:市|区)(?=[\s、(]|第|[^\p{Script=Han}]|$)/u.exec(compact)
    ?? /^(?:[\p{Script=Han}]{2,6}省)?([\p{Script=Han}]{2,8}?)(?:市|区)/u.exec(compact)
  const place = jointCities(compact) ?? (/^大湾区/.test(compact) ? '大湾区' : matched?.[1].replace(/^.*高考科目考试/u, ''))
  const roundKey = paperId.split('-').findLast(part => Object.hasOwn(ROUNDS, part))
  const round = compact.match(/第([一二三四五六七八九十]+)次(?:高考)?模拟|([一二三四五六七八九十]+)模|模拟考试\(([一二三四五六七八九十])\)/)
  const roundNumber = round?.[1] ?? round?.[2] ?? round?.[3] ?? (roundKey && ROUNDS[roundKey])
  if (year && place && roundNumber && /模拟|[一二三四五六七八九十]模/.test(compact)) {
    return `${year} ${place}${roundNumber}模`
  }
  const kind = examKind(compact)
  // 没有月份可写时写第几次：同一年的第一次、第二次才分得开。
  const nth = month ? null : /第([一二三四五六七八九十]+)次/.exec(compact)?.[1] ?? /\(([一二三四五六七八九十])\)/.exec(compact)?.[1]
  if (year && place && kind) return `${year} ${place}${month ? ` ${month} 月` : nth ? `第${nth}次` : ''}${kind}`
  // 标题删完什么都不剩时用原标题；原标题自己带年份，不再加一遍。
  // 年份删掉时把月份也带走了的，补在考试名前面（浙江强基联盟 8 月联考）。
  const named = printedMonth && !/月(?!考)/.test(compact) ? compact.replace(/(?=(?:联考|(?:适应性)?月考|适应性(?:检测|考试|测试|练习)|阶段性检测|核心素养评估|基础测试|模拟考试)(?:\([一二三四五六七八九十]\))?$)/, ` ${printedMonth} 月`) : compact
  return named ? spacedMonth([year, named].filter(Boolean).join(' ')) : title.trim()
}

// 导题时没有卷名，会拿占位名、卷号或卷面上的答题说明当标题：都当作没有卷名。
const NOT_A_TITLE = /^(?:source|paper|untitled|paper-asset 试卷|未命名试卷|paper-[\w-]+|第\s*[一二三四五六七八九十\dIVX]+\s*(?:[部节].*|卷(?:\s*[(:].*|\s*(?:听力|阅读|完形|语法|写作|书面|语言|选择题|非选择题|短文|读后|概要|应用文|七选五|第\s*[一二三四五六七八九十\dIVX]+\s*[部节]).*)?)|阅读下.*|(?:听力|阅读|完形|语法|写作|书面|语言|短文|读后|概要|应用文|七选五)(?:理解|填空|运用|知识运用|表达|改错|续写|写作|测试)?(?:部分)?)$/isu

/** 总能给学生看的卷名：没有卷名原文时按卷号写年份和类别（「2026 模拟卷」），不给卷号。 */
export function paperName(paperId, paperTitle) {
  const id = String(paperId ?? '')
  const title = String(paperTitle ?? '').trim()
  const short = shortPaperTitle(id, title === id || NOT_A_TITLE.test(title.normalize('NFKC')) ? '' : title)
  if (short && short !== id) return short
  const year = /(?:^|-)(20\d\d)(?=-|$)/.exec(id)?.[1]
  const kind = id.startsWith('paper-gaokao-') ? '高考真题' : id.startsWith('paper-mock-') ? '模拟卷' : '试卷'
  return [year, kind].filter(Boolean).join(' ')
}
