// 原卷范文存进材料时按印刷折行断开，讲评页一行显示成一段（12-24 只读数：62 份带写作讲评的卷里有 27 份）。同一份卷的
// source-references 另存着这篇范文的整段。这里只动换行：落在整段中间的换行接回去，字和标点一个不改；
// 在范文里找不到、或字对不上的段，照原样显示。封存的文件不动。
const LETTER = /[\p{L}\p{N}]/gu
const letters = text => [...text.matchAll(LETTER)]

/** 范文里落在这些整段中间的换行接回去。 */
export function wholeEssayParagraphs(essay, paragraphs) {
  const own = letters(essay)
  const all = own.map(([letter]) => letter).join('')
  // 每个字符占几个 UTF-16 单位不一定是 1（少见），所以按字母个数定位，不按 `all` 的下标。
  const at = new Map()
  let units = 0
  own.forEach(([letter], index) => { at.set(units, index); units += letter.length })
  const joins = new Map()
  for (const text of paragraphs) {
    const printed = letters(text)
    const word = printed.map(([letter]) => letter).join('')
    const found = word ? all.indexOf(word) : -1
    if (found < 0 || all.indexOf(word, found + 1) >= 0 || !at.has(found)) continue
    const first = at.get(found)
    for (let index = 1; index < printed.length; index += 1) {
      const gap = [printed[index - 1], printed[index]]
      const between = text.slice(gap[0].index + gap[0][0].length, gap[1].index)
      const left = own[first + index - 1]
      const from = left.index + left[0].length
      const printedGap = essay.slice(from, own[first + index].index)
      // 行末的连字符是印刷断词（infor-⏎mation）时，接上会变成 infor-mation，照旧分两行。
      if (/-\s*\n/u.test(printedGap) && !between.includes('-')) continue
      if (printedGap.includes('\n')) joins.set(from, [own[first + index].index, /\s/u.test(between) ? ' ' : ''])
    }
  }
  let out = ''
  let end = 0
  for (const [from, [to, space]] of [...joins].sort(([a], [b]) => a - b)) {
    out += essay.slice(end, from) + essay.slice(from, to).replace(/[^\S\n]*\n\s*/gu, space)
    end = to
  }
  return end ? out + essay.slice(end) : essay
}

/**
 * writing-analysis-v1 读出来给人看时用；没有要接的就原样返回同一个对象。
 * `readSourceReferences` 只在范文里有换行时才叫；它读不出来或形状不对，也原样返回。
 */
export function writingAnalysisForReading(analysis, readSourceReferences) {
  const essayOf = group => typeof group?.writing?.officialModelAnswer === 'string' ? group.writing.officialModelAnswer : ''
  if (!Object.values(analysis?.groups ?? {}).some(group => essayOf(group).includes('\n'))) return analysis
  try {
    const sources = readSourceReferences()?.groups ?? []
    let changed = false
    const groups = Object.fromEntries(Object.entries(analysis.groups).map(([groupId, group]) => {
      const essay = essayOf(group)
      const paragraphs = (sources.find(entry => entry.groupId === groupId)?.essays?.entries ?? []).filter(entry => entry.provenance !== 'unofficial')
        .flatMap(entry => entry.blocks ? entry.blocks.flatMap(block => block.kind === 'paragraph' ? [block.paragraph] : []) : entry.paragraphs ?? [])
        .map(paragraph => paragraph.text)
      const whole = wholeEssayParagraphs(essay, paragraphs)
      if (whole === essay) return [groupId, group]
      changed = true
      return [groupId, { ...group, writing: { ...group.writing, officialModelAnswer: whole } }]
    }))
    return changed ? { ...analysis, groups } : analysis
  } catch { return analysis }
}
