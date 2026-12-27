const SHORTEST = 220
const LONGEST = 560

/**
 * 荧光笔划过去的时间：一笔接一笔，速度均匀，短的不拖、长的不超过半秒多一点。英文和译文各算各的，同时起笔。
 * widths 里 0 的那段不划；返回的是给 CSS 用的 --sa-stroke-ms / --sa-stroke-wait（sentenceAnalysis.css 的 sa-sweep）。
 */
export function strokeTimes(widths: number[]) {
  const whole = widths.reduce((sum, width) => sum + width, 0)
  const total = Math.min(LONGEST, Math.max(SHORTEST, whole * 0.9))
  let done = 0
  return widths.map(width => {
    if (!width) return undefined
    const wait = total * done / whole
    done += width
    return { '--sa-stroke-ms': `${Math.round(total * width / whole)}ms`, '--sa-stroke-wait': `${Math.round(wait)}ms` }
  })
}
