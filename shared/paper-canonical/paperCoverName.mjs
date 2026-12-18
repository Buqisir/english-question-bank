// 卷头卷名（BUB-524 卷头规则，Owner 2026-12-17）：
// - 真题只印大字「英 语」，不印卷名。
// - 非真题不再印单独那行「英 语」，只印一行卷名：粗体从 18pt 起每次缩 0.5pt，
//   直到放进打印版心一行（482pt，学生卷 PDF 页边 20mm），最小 15pt。
// - 原名 15pt 放不下，先「轻删」（去学科、去学期、年月提前等机械删改）再试。
// - 仍放不下，用 Owner 过目过的对照表（paper-cover-names-v1.json，按 paperId）：
//   一行卷名，或「联盟名｜两行 10.5pt 小字方阵｜年份+卷名」。
// 宽度用字体文件的真实字宽（CSS 关了字距调整和连字，一行宽度 = 字宽之和），
// 屏幕整卷页和打印 HTML 用同一个函数。屏幕可以折行，「一行、18→15pt」只约束打印。
import boldAdvances from './termes-source-han-bold-advances-v1.json' with { type: 'json' }
import regularAdvances from '../papersurface/termes-source-han-advances-v1.json' with { type: 'json' }
import coverNames from './paper-cover-names-v1.json' with { type: 'json' }

export const PAPER_COVER_NAME_RULES = Object.freeze({
  rulesetId: 'paper-cover-name-v1',
  lineWidthPt: 482,
  maxFontSizePt: 18,
  minFontSizePt: 15,
  stepPt: 0.5,
  // 方阵：10.5pt 常规字重，两行，同一行内词间 0.8em；方阵与两边卷名各空 0.6em（按卷名字号）。
  matrixFontSizePt: 10.5,
  matrixLineHeightPt: 13.5,
  matrixItemGapEm: 0.8,
  segmentGapEm: 0.6,
})

function advanceMap(table) {
  const map = new Map()
  for (const [units, characters] of Object.entries(table.advanceUnitsByWidth)) {
    for (const character of characters) map.set(character, Number(units))
  }
  return { map, fallback: table.defaultAdvanceUnits, unitsPerEm: table.unitsPerEm }
}

const BOLD = advanceMap(boldAdvances)
const REGULAR = advanceMap(regularAdvances)

function widthEm(text, { map, fallback, unitsPerEm }) {
  let units = 0
  for (const character of text) units += map.get(character) ?? fallback
  return units / unitsPerEm
}

/** 粗体卷名在 sizePt 下的一行宽度（pt）。 */
export function boldTextWidthPt(text, sizePt) {
  return widthEm(text, BOLD) * sizePt
}

/** 方阵（10.5pt 常规字重）最宽那行的宽度（pt）。 */
export function matrixWidthPt(rows) {
  const { matrixFontSizePt: size, matrixItemGapEm: gap } = PAPER_COVER_NAME_RULES
  return Math.max(...rows.map(row =>
    row.reduce((sum, item) => sum + widthEm(item, REGULAR) * size, 0) + gap * size * (row.length - 1)))
}

function fittingSize(widthAt) {
  const { lineWidthPt, maxFontSizePt, minFontSizePt, stepPt } = PAPER_COVER_NAME_RULES
  for (let size = maxFontSizePt; size >= minFontSizePt - 1e-9; size -= stepPt) {
    if (widthAt(size) <= lineWidthPt) return size
  }
  return null
}

function collapseSpaces(text) {
  return text.replace(/\s+/gu, ' ').trim()
    // 数字和汉字之间的空格是排版残留（「2026 年 5 月」）。
    .replace(/(?<=\d) (?=\p{Script=Han})|(?<=\p{Script=Han}) (?=\d)/gu, '')
}

/**
 * 轻删（Owner 12-17 08:1x PT）：只做机械删改，不删学校名单。
 * 去「学科」、「试题卷」→「试题」、「学年度」→「学年」、「高三年级」→「高三」，
 * 去「第一学期 / 第二学期」，年月放最前。
 */
export function lightTrimPaperName(paperName) {
  let text = collapseSpaces(paperName)
  for (const [from, to] of [
    ['英语学科 试题卷', '英语试题'], ['英语学科试题卷', '英语试题'], ['英语学科试题', '英语试题'],
    ['试题卷', '试题'], ['学年度', '学年'], ['高三年级', '高三'],
  ]) text = text.replaceAll(from, to)
  text = text.replace(/(学年)\s*第[一二]学期/gu, '$1')
  text = text.replace(/^(?!20)(.*?)(20\d\d年\d{1,2}月)/u, '$2$1')
  return collapseSpaces(text)
}

function coverEntry(paperId, paperName) {
  const entry = Object.hasOwn(coverNames.papers, paperId) ? coverNames.papers[paperId] : undefined
  if (!entry) return undefined
  if (entry.sourceTitle !== paperName) {
    throw Object.assign(new Error(`卷头对照表里 ${paperId} 的原卷名和现在的卷名对不上：「${entry.sourceTitle}」≠「${paperName}」`), {
      code: 'PAPER_COVER_NAME_STALE',
    })
  }
  return entry
}

/**
 * 卷头卷名。真题、没有卷名时返回 null（照旧只印「英 语」）。
 * 返回 { kind: 'line', text, fontSizePt, fits } 或
 *      { kind: 'matrix', lead, matrix, rest, fontSizePt, fits }。
 * fits=false 表示 15pt 也放不下一行（导题收尾要报出来，等 Owner 过目后加对照表）；
 * 这时仍按 15pt 印，打印端允许折行，不丢字。
 */
export function paperCoverName({ sourceType, paperId, paperName }) {
  if (sourceType === '真题' || typeof paperName !== 'string' || !paperName.trim()) return null
  const name = collapseSpaces(paperName)
  const entry = typeof paperId === 'string' ? coverEntry(paperId, paperName) : undefined
  if (entry?.matrix) {
    const matrixPt = matrixWidthPt(entry.matrix)
    const { segmentGapEm } = PAPER_COVER_NAME_RULES
    const widthAt = size => boldTextWidthPt(entry.lead + entry.rest, size) + 2 * segmentGapEm * size + matrixPt
    const size = fittingSize(widthAt)
    return { kind: 'matrix', lead: entry.lead, matrix: entry.matrix, rest: entry.rest,
      fontSizePt: size ?? PAPER_COVER_NAME_RULES.minFontSizePt, fits: size !== null }
  }
  const candidates = entry ? [entry.title] : [name, lightTrimPaperName(name)]
  for (const text of candidates) {
    const size = fittingSize(s => boldTextWidthPt(text, s))
    if (size !== null) return { kind: 'line', text, fontSizePt: size, fits: true }
  }
  return { kind: 'line', text: candidates.at(-1), fontSizePt: PAPER_COVER_NAME_RULES.minFontSizePt, fits: false }
}

/** 纯文本形式（列表、无障碍名等用）：方阵按「联盟名（名单）年份+卷名」连起来。 */
export function paperCoverNameText(cover) {
  if (!cover) return null
  return cover.kind === 'matrix'
    ? `${cover.lead}（${cover.matrix.flat().join('、')}）${cover.rest}`
    : cover.text
}
