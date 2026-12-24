// Post-layout PDF rules shared by import QA (frozen products) and the online walk-through.
// Input is `pdftotext -bbox-layout` output, so the check sees what the reader sees on each page
// (the import step used to hand the Agent only 28 dpi thumbnails). Ideas from lua-typo and
// widows-and-orphans (LaTeX): flag post-layout flaws, never move content automatically.

export const PDF_LAYOUT_RULES_VERSION = 'pdf-layout-rules-v3'

const decode = (text) => text.replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&quot;/gu, '"')
  .replace(/&#39;/gu, "'").replace(/&amp;/gu, '&')

// → [{ page, width, height, lines: [{ text, xMin, yMin, xMax, yMax, words: [{ text, xMin, xMax }] }] }]
export function parseBboxLayout(xhtml) {
  const pages = []
  for (const pageMatch of String(xhtml).matchAll(/<page width="([\d.]+)" height="([\d.]+)">([\s\S]*?)<\/page>/gu)) {
    const lines = []
    for (const lineMatch of pageMatch[3].matchAll(/<line xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([\s\S]*?)<\/line>/gu)) {
      const words = [...lineMatch[5].matchAll(/<word xMin="([\d.]+)" yMin="[\d.]+" xMax="([\d.]+)"[^>]*>([\s\S]*?)<\/word>/gu)]
        .map((word) => ({ text: decode(word[3]), xMin: Number(word[1]), xMax: Number(word[2]) }))
      lines.push({ text: words.map((word) => word.text).join(' '), xMin: Number(lineMatch[1]), yMin: Number(lineMatch[2]),
        xMax: Number(lineMatch[3]), yMax: Number(lineMatch[4]), words })
    }
    pages.push({ page: pages.length + 1, width: Number(pageMatch[1]), height: Number(pageMatch[2]), lines })
  }
  return pages
}

const CJK = /[\u3400-\u9fff]/u
const onlyCjk = (text) => /^[\u3400-\u9fff）)」”。，]{1,2}$/u.test(text.replace(/\s+/gu, ''))

function finding(ruleId, level, page, line, message) {
  return { ruleId, level, page, text: line?.text ?? '', message }
}

// pdftotext splits one visual row into several <line>s when fonts change (a Chinese gloss in
// an English sentence), so rules judge visual rows: lines whose vertical extents overlap.
export function visualRows(lines) {
  const rows = []
  for (const line of [...lines].sort((a, b) => a.yMin - b.yMin || a.xMin - b.xMin)) {
    const row = rows.find((candidate) => Math.min(candidate.yMax, line.yMax) - Math.max(candidate.yMin, line.yMin)
      > 0.5 * Math.min(candidate.yMax - candidate.yMin, line.yMax - line.yMin))
    if (row) row.parts.push(line)
    else rows.push({ yMin: line.yMin, yMax: line.yMax, parts: [line] })
  }
  return rows.map((row) => {
    const parts = row.parts.sort((a, b) => a.xMin - b.xMin)
    return { text: parts.map((part) => part.text).join(' '), xMin: parts[0].xMin, xMax: Math.max(...parts.map((part) => part.xMax)),
      yMin: Math.min(...parts.map((part) => part.yMin)), yMax: Math.max(...parts.map((part) => part.yMax)) }
  }).sort((a, b) => a.yMin - b.yMin)
}

export function checkPdfLayout(pages, { product = '' } = {}) {
  const findings = []
  for (const { page, width, lines: rawLines } of pages) {
    const lines = visualRows(rawLines)
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]
      const previous = lines[i - 1]
      // P1: the last line of a heading/paragraph holds only one or two Chinese characters.
      if (previous && onlyCjk(line.text) && CJK.test(previous.text)) {
        const height = previous.yMax - previous.yMin
        const continues = line.yMin - previous.yMax < height * 0.8
        // Only a heading counts (a centered title, or a 部分/节 line); a paragraph ending in one
        // character is ordinary Chinese typesetting.
        // A paragraph's last line starts at the left margin; a title's orphan sits centered.
        const centered = Math.abs((line.xMin + line.xMax) / 2 - width / 2) < width * 0.05
          && Math.abs((previous.xMin + previous.xMax) / 2 - width / 2) < width * 0.05
        const heading = centered || /^\s*第[一二三四五六七八九十]+(?:部分|节)/u.test(previous.text)
        if (continues && heading) {
          findings.push(finding('P1.orphan-chars', 'fail', page, line, `标题末行只剩「${line.text.trim()}」`))
        }
      }
      // P2: a Chinese gloss in brackets broken across lines: "insignia (徽" / "章)".
      if (/[(（]\s*[\u3400-\u9fff]*$/u.test(line.text.trim()) && !/[)）]$/u.test(line.text.trim())) {
        findings.push(finding('P2.gloss-bracket-split', 'fail', page, line, '中文注释括号跨行断开'))
      }
    }
  }
  findings.push(...questionOptionSplits(pages), ...optionBlockSplits(pages), ...singleColumnShortOptions(pages),
    ...splitTableDates(pages), ...dashAtRowStart(pages), ...blankAloneAtPageTop(pages), ...crowdedOptionItems(pages),
    ...optionTracksDiffer(pages), ...headingsAtPageFoot(pages))
  if (product === 'economy8') findings.push(...emptyPageBottoms(pages))
  return findings
}

// P3: a numbered question whose options (A.–D.) land on a later page than its stem.
function questionOptionSplits(pages) {
  const findings = []
  const flat = pages.flatMap(({ page, lines }) => lines.map((line) => ({ ...line, page })))
  for (let i = 0; i < flat.length; i += 1) {
    const stem = flat[i].text.match(/^(\d{1,2})\s*[.．]\s+\S/u)
    if (!stem || /^\d{1,2}\s*[.．]\s+A\s*[.．]/u.test(flat[i].text)) continue
    const optionPages = new Set()
    for (let j = i; j < flat.length && j < i + 12; j += 1) {
      if (j > i && /^\d{1,2}\s*[.．]\s+\S/u.test(flat[j].text)) break
      if (/(^|\s)[A-D]\s*[.．]\s*\S/u.test(flat[j].text)) optionPages.add(flat[j].page)
    }
    if (optionPages.size && [...optionPages].some((p) => p !== flat[i].page)) {
      findings.push({ ruleId: 'P3.stem-options-split', level: 'fail', page: flat[i].page, text: flat[i].text,
        message: `第 ${stem[1]} 题题干与选项分在不同页` })
    }
  }
  return findings
}

// P3b: a cloze/grammar option block ("41. A. … B. …" rows) running over a page break. The
// standard asks to keep it on one page where possible, so this is a candidate.
function optionBlockSplits(pages) {
  const findings = []
  // Running headers and footers (page numbers) sit in the top and bottom margins; skip them.
  const rows = pages.flatMap(({ page, height, lines }) => visualRows(lines)
    .filter((row) => row.yMin > height * 0.07 && row.yMax < height * 0.93).map((row) => ({ ...row, page })))
  let block = []
  const flush = () => {
    const pagesInBlock = [...new Set(block.map((row) => row.page))]
    if (block.length >= 3 && pagesInBlock.length > 1) {
      const numbers = block.map((row) => row.text.match(/^(\d{1,2})/u)[1])
      findings.push({ ruleId: 'P3.option-block-split', level: 'candidate', page: pagesInBlock[0], text: block[0].text,
        message: `第 ${numbers[0]}–${numbers.at(-1)} 题选项块跨页（第 ${pagesInBlock.join('、')} 页）` })
    }
    block = []
  }
  for (const row of rows) {
    if (/^\d{1,2}\s*[.．]\s*A\s*[.．]/u.test(row.text)) block.push(row)
    else if (block.length && !/^\s*$/u.test(row.text)) flush()
  }
  flush()
  return findings
}

const bodyRows = ({ height, lines }) => visualRows(lines).filter((row) => row.yMin > height * 0.07 && row.yMax < height * 0.93)

// P5: four short options stacked one per row although they would fit two per row: the layout
// fell back too far (standard: one row, else two rows two columns, else one column).
function singleColumnShortOptions(pages) {
  const findings = []
  for (const sheet of pages) {
    const rows = bodyRows(sheet)
    if (!rows.length) continue
    const textWidth = Math.max(...rows.map((row) => row.xMax)) - Math.min(...rows.map((row) => row.xMin))
    for (let i = 0; i + 3 < rows.length; i += 1) {
      const four = rows.slice(i, i + 4)
      if (!four.every((row, k) => new RegExp(`^${'ABCD'[k]}\\s*[.．]`, 'u').test(row.text) && !/\s[B-D]\s*[.．]\s*\S/u.test(row.text.slice(2)))) continue
      const widest = Math.max(...four.map((row) => row.xMax - row.xMin))
      if (widest > textWidth * 0.45) continue
      findings.push({ ruleId: 'P5.options-fell-to-one-column', level: widest <= textWidth * 0.4 ? 'fail' : 'candidate', page: sheet.page,
        text: four.map((row) => row.text).join(' | '), message: '短选项排成一列，应为一行或两行两列' })
    }
  }
  return findings
}

const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December'

// P6: a date broken inside a narrow table column ("September 23 – October" / "13").
function splitTableDates(pages) {
  const findings = []
  for (const sheet of pages) {
    const rows = bodyRows(sheet)
    for (const line of sheet.lines) {
      if (!new RegExp(`(?:${MONTHS})$`, 'u').test(line.text.trim())) continue
      const below = sheet.lines.find((other) => other !== line && Math.abs(other.xMin - line.xMin) < 6
        && other.yMin > line.yMax - 1 && other.yMin - line.yMax < (line.yMax - line.yMin) * 0.8)
      if (below && /^\d{1,2}\b/u.test(below.text.trim())) {
        findings.push({ ruleId: 'P6.date-split-in-cell', level: 'candidate', page: sheet.page, text: `${line.text} / ${below.text}`,
          message: '表格窄列把日期拆成两行' })
      }
    }
    void rows
  }
  return findings
}

// P7: a dash at the start of a row (it must stay with the word before it).
function dashAtRowStart(pages) {
  return pages.flatMap((sheet) => bodyRows(sheet).filter((row) => /^[–—]\s/u.test(row.text))
    .map((row) => ({ ruleId: 'P7.dash-at-line-start', level: 'fail', page: sheet.page, text: row.text, message: '破折号落在行首' })))
}

// P8: the paper-saving edition leaves more than 30% of a page empty before the last page.
function emptyPageBottoms(pages) {
  const findings = []
  for (const sheet of pages.slice(0, -1)) {
    const rows = bodyRows(sheet)
    if (!rows.length) continue
    const bottom = Math.max(...rows.map((row) => row.yMax))
    const empty = (sheet.height * 0.93 - bottom) / (sheet.height * 0.86)
    if (empty > 0.3) findings.push({ ruleId: 'P8.page-bottom-empty', level: 'candidate', page: sheet.page,
      text: rows.at(-1).text, message: `省纸版本页底空着约 ${Math.round(empty * 100)}%` })
  }
  return findings
}

// P9 (2023 four provinces, economy8 p.5): a blank number alone as the first row of a page, cut
// off from its sentence. Standard §6: a blank must show complete with its words at a row start/end.
function blankAloneAtPageTop(pages) {
  return pages.flatMap((sheet) => {
    const first = bodyRows(sheet)[0]
    return first && /^_*\d{1,2}_*$/u.test(first.text.trim())
      ? [{ ruleId: 'P9.blank-alone-at-page-top', level: 'fail', page: sheet.page, text: first.text,
        message: `空 ${first.text.replace(/_/gu, '').trim()} 单独落在页首` }]
      : []
  })
}

// P10 (2023 four provinces, largeComplete p.1 Q3): column items so close that pdftotext reads two
// of them as one line: the next label sits under 1 em after the previous item's last word. The
// standard falls back to fewer columns instead (the reverse of P5).
function crowdedOptionItems(pages) {
  const findings = []
  for (const sheet of pages) {
    for (const line of sheet.lines) {
      const words = line.words || []
      const first = words[0]?.text.match(/^([A-F])[.．]$/u)
      if (!first) continue
      const em = line.yMax - line.yMin
      let expected = String.fromCharCode(first[1].charCodeAt(0) + 1)
      for (let k = 1; k < words.length; k += 1) {
        if (words[k].text !== `${expected}.` && words[k].text !== `${expected}．`) continue
        const gap = words[k].xMin - words[k - 1].xMax
        if (gap < em) findings.push({ ruleId: 'P10.option-items-crowded', level: 'fail', page: sheet.page, text: line.text,
          message: `选项 ${expected} 与前一项只隔 ${gap.toFixed(1)}pt，放不下应整组转少一列` })
        expected = String.fromCharCode(expected.charCodeAt(0) + 1)
      }
    }
  }
  return findings
}

// P11 (2023 four provinces, listening example vs questions): rows of three column items on one
// page that start at different x positions: one section, two column grids.
function optionTracksDiffer(pages) {
  const findings = []
  for (const sheet of pages) {
    const tracks = []
    const starts = sheet.lines.filter((line) => /^[A-C][.．]\s/u.test(line.text))
    for (const a of starts.filter((line) => /^A/u.test(line.text))) {
      const sameRow = (letter) => starts.find((line) => line.text.startsWith(letter) && Math.abs(line.yMin - a.yMin) < 2)
      const b = sameRow('B'), c = sameRow('C')
      const d = sheet.lines.some((line) => /^D[.．]\s/u.test(line.text) && Math.abs(line.yMin - a.yMin) < 2)
      if (b && c && !d) tracks.push([a.xMin, b.xMin, c.xMin])
    }
    const distinct = tracks.filter((track, i) => tracks.findIndex((other) => other.every((x, k) => Math.abs(x - track[k]) < 2)) === i)
    if (distinct.length > 1) findings.push({ ruleId: 'P11.option-tracks-differ', level: 'candidate', page: sheet.page,
      text: distinct.map((track) => track.map((x) => x.toFixed(1)).join('/')).join(' vs '),
      message: '同一页三列选项用了不同的列起点' })
  }
  return findings
}

// P12 (BUB-686): a page whose last printed rows are a part/section heading, its instruction or a
// passage letter, with the passage itself on the next page. A page-limited edition may have to
// keep one, so this is a candidate.
const SECTION_HEADING = /^第[一二三四五六七八九十]+(?:部分|节)/u
const INSTRUCTION = /^(?:阅读|听下面|听第|(?:根据.{0,12})?从.{0,12}选项)/u
const mostlyChinese = (text) => (text.match(/[\u3400-\u9fff]/gu) ?? []).length > (text.match(/[A-Za-z]/gu) ?? []).length
function headingsAtPageFoot(pages) {
  const findings = []
  for (const [index, sheet] of pages.entries()) {
    if (!pages[index + 1] || !bodyRows(pages[index + 1]).length) continue
    const rows = bodyRows(sheet).map((row) => row.text.trim()).filter((text) => text && !/第\s*\d+\s*页/u.test(text))
    let start = rows.length
    // Walk up: a passage letter, then instruction rows (which may wrap), then the headings.
    if (/^[A-D]$/u.test(rows[start - 1] ?? '')) start -= 1
    let top = start
    while (top > 0 && start - top < 4 && mostlyChinese(rows[top - 1]) && !SECTION_HEADING.test(rows[top - 1])) top -= 1
    const instruction = top < start && INSTRUCTION.test(rows[top])
    const under = instruction || top === start ? top : start
    let first = under
    while (first > 0 && SECTION_HEADING.test(rows[first - 1])) first -= 1
    if (first < under) start = first
    if (start === rows.length) continue
    findings.push({ ruleId: 'P12.heading-at-page-foot', level: 'candidate', page: sheet.page, text: rows[start],
      message: `标题单独留在第 ${sheet.page} 页底，正文在下一页` })
  }
  return findings
}
