// Post-layout PDF rules shared by import QA (frozen products) and the online walk-through.
// Input is `pdftotext -bbox-layout` output, so the check sees what the reader sees on each page
// (the import step used to hand the Agent only 28 dpi thumbnails). Ideas from lua-typo and
// widows-and-orphans (LaTeX): flag post-layout flaws, never move content automatically.

export const PDF_LAYOUT_RULES_VERSION = 'pdf-layout-rules-v1'

const decode = (text) => text.replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&quot;/gu, '"')
  .replace(/&#39;/gu, "'").replace(/&amp;/gu, '&')

// → [{ page, width, height, lines: [{ text, xMin, yMin, xMax, yMax }] }]
export function parseBboxLayout(xhtml) {
  const pages = []
  for (const pageMatch of String(xhtml).matchAll(/<page width="([\d.]+)" height="([\d.]+)">([\s\S]*?)<\/page>/gu)) {
    const lines = []
    for (const lineMatch of pageMatch[3].matchAll(/<line xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([\s\S]*?)<\/line>/gu)) {
      const words = [...lineMatch[5].matchAll(/<word [^>]*>([\s\S]*?)<\/word>/gu)].map((word) => decode(word[1]))
      lines.push({ text: words.join(' '), xMin: Number(lineMatch[1]), yMin: Number(lineMatch[2]),
        xMax: Number(lineMatch[3]), yMax: Number(lineMatch[4]) })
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

export function checkPdfLayout(pages) {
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
  findings.push(...questionOptionSplits(pages), ...optionBlockSplits(pages))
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
