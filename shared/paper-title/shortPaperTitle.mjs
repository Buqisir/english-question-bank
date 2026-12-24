// 卷子短名（词条出处、听力题本题单、我的错题）：真题「2025 新课标 I 卷」、模拟「2026 太原二模」。
// 从 server/paper-dictionary/otter.mjs 搬来，前后端共用（听力题本规划 D，2026-12-10）。
const MONTHS = { jan: 1, feb: 2, jun: 6, jul: 7 }
const ROUNDS = { first: '一', second: '二', third: '三' }
const MOCK_SHORT_TITLES = {
  'paper-mock-zhejiang-zhenhai-2026-05-gaokao-mock-test': '2026 镇海中学 5 月模拟',
  'paper-mock-hubei-edongnan-2025-11-senior-three-midterm-joint-exam': '2025 鄂东南期中联考',
  'paper-mock-hunan-huaihua-2026-03-nine-school-alliance-second-joint-exam-first-gaokao-mock': '2026 湖南九校二联暨怀化一模',
  'paper-mock-hubei-five-cities-2025-09-senior-three-first-quality-monitoring': '2025 湖北五地市州质量监测',
  'paper-mock-zhejiang-2026-02-gaosan-fanxiao-liankao': '2026 浙江四联盟返校联考',
  'paper-mock-hubei-yuanchuang-alliance-2025-11-senior-three-stage-training': '2025 圆创联盟 11 月阶段训练',
  'paper-mock-zhejiang-zhedongbei-county-alliance-2025-11-senior-three-diagnostic-test': '2025 浙东北县域名校联盟诊断',
  'paper-mock-zhejiang-z20-alliance-2025-12-senior-three-second-joint-exam': '2025 Z20+ 名校联盟二联',
  'paper-mock-jiangsu-suzhou-nanjing-nine-schools-2025-12-senior-three-first-round-review-joint-assessment': '2025 苏州南京九校一轮调研',
  'paper-mock-hubei-huazhong-normal-university-first-affiliated-high-school-2026-05-adaptability-test-v2': '2026 华师一附中 5 月适应性检测',
  'paper-mock-zhejiang-hangzhou-2026-april-three-province-joint-exam': '2026 三省三校联考',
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
  const year = date?.[1] ?? printedYear
  const month = date?.[2] === 'mar' ? 3 : date?.[2] === 'apr' ? 4 : Number(date?.[2])
  const compact = title
    .replace(/(?:20\d\d\s*[-~—～]\s*)?20\d\d\s*(?:学年度?|届|年)?(?:\s*\d{1,2}\s*月)?/g, '')
    .replace(/普通高等学校招生全国统一考试|普通高中毕业班|高中毕业班|高三年级|高三|英语(?:学科)?[\s]*(?:试题卷?|试卷|试题)?/g, '')
    .replace(/^(?:第[一二]学期|\s)+/, '').trim()
  const place = /(?:[\p{Script=Han}]{2,6}省)?([\p{Script=Han}]{2,8})(?:市|区)(?=[\s、(]|第|[^\p{Script=Han}]|$)/u.exec(compact)
    ?? /^(?:[\p{Script=Han}]{2,6}省)?([\p{Script=Han}]{2,8}?)(?:市|区)/u.exec(compact)
  const roundKey = paperId.split('-').findLast(part => Object.hasOwn(ROUNDS, part))
  const round = compact.match(/第([一二三四五六七八九十]+)次(?:高考)?模拟|([一二三四五六七八九十]+)模/)
  const roundNumber = round?.[1] ?? round?.[2] ?? (roundKey && ROUNDS[roundKey])
  if (year && place && roundNumber && /模拟|[一二三四五六七八九十]模/.test(compact)) {
    return `${year} ${place[1]}${roundNumber}模`
  }
  const kind = /模拟|适应性|期中|期末|联考|月考|调研|检测|诊断|摸底|训练/.exec(compact)?.[0]
  if (year && place && kind) return `${year} ${place[1]}${month ? ` ${month} 月` : ''}${kind}`
  // 标题删完什么都不剩时用原标题；原标题自己带年份，不再加一遍。
  return compact ? [year, compact].filter(Boolean).join(' ') : title.trim()
}

// 导题时没有卷名，会拿占位名、卷号或卷面上的答题说明当标题：都当作没有卷名。
const NOT_A_TITLE = /^(?:source|paper|untitled|paper-asset 试卷|未命名试卷|paper-[\w-]+|第\s*[一二三四五六七八九十\dIVX]+\s*(?:[部节].*|卷(?:\s*[(:].*|\s*(?:听力|阅读|完形|语法|写作|书面|语言|选择题|非选择题).*)?)|阅读下.*|(?:听力|阅读|完形|语法|写作|书面|语言|短文|读后|概要|应用文|七选五)(?:理解|填空|运用|知识运用|表达|改错|续写|写作|测试)?(?:部分)?)$/isu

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
