// 獭獭 3000 词掺哪些模拟卷（BUB-793，Owner 2026-12-31 定）：认出卷名就自动归进五类里的一类，不用人点。
//   大市精选、名校、名联考：找题页对照表里有，或卷名写明是这些系列的，直接收；
//   其他大市和省统考、其他联考和区县、别的学校：再数超纲词，不超过 40 个才收；
//   卷名认不出是哪一类的不收，列出来给人看。
import { suggestPaperSeries } from './suggestPaperSeries.mjs'

export const MOCK_PAPER_CLASSES = { city: '大市精选', otherCity: '其他大市和省统考', school: '名校', alliance: '名联考', otherAlliance: '其他联考和区县' }
export const OFF_SYLLABUS_LIMIT = 40

const ALLIANCE = /[联星]盟|联考|协作体|联谊|共同体|名校|[一两二三四五六七八九十]+校|\d\+\d/u
// 地级市卷名写「X市」，县级市也写「X市」，只能列出来。不全也不要紧：两类收不收的标准一样。
const DISTRICT = /市[^市]{1,4}区|[^地]县|诸暨|嵊州|义乌|柯桥|慈溪|余姚|温岭|瑞安|乐清/u
const REGION = /市|省|大湾区|全国统一考试|[一二三]模/u
const SCHOOL = /中学|[一二三四五六七八九十]中|附中/u

/** → { key, featured }；认不出 → null。 */
export function classifyMockPaper({ paperId, paperName }) {
  const series = suggestPaperSeries({ paperId, paperName })
  if (series.status === 'listed' || series.status === 'sure') {
    const key = series.keys[0].split('.')[0]
    if (key in MOCK_PAPER_CLASSES) return { key, featured: true }
  }
  const name = String(paperName ?? '').replace(/\s+/gu, '')
  if (ALLIANCE.test(name) || /alliance/u.test(String(paperId ?? '')) || DISTRICT.test(name)) return { key: 'otherAlliance', featured: false }
  if (SCHOOL.test(name)) return { key: 'school', featured: false }
  if (REGION.test(name) || series.keys.includes('kangde')) return { key: 'otherCity', featured: false }
  return null
}

/** → { key, admit, reason }：reason 是 featured、within-limit、over-limit、unknown-name 之一。 */
export function admitMockPaper({ paperId, paperName, offSyllabusCount }) {
  const found = classifyMockPaper({ paperId, paperName })
  if (!found) return { key: null, admit: false, reason: 'unknown-name' }
  if (found.featured) return { key: found.key, admit: true, reason: 'featured' }
  if (!Number.isInteger(offSyllabusCount)) throw new Error(`${paperId} 没有超纲词数`)
  const admit = offSyllabusCount <= OFF_SYLLABUS_LIMIT
  return { key: found.key, admit, reason: admit ? 'within-limit' : 'over-limit' }
}
