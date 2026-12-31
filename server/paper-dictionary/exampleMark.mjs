// 例句里标的是哪一处：词条文件的 target 是卷面那一句里的位置，和出现位置台账逐字一致（增量更新拿它比，不能改数据）；
// 例句文字句首去掉过题号空格或圆点，读词条时在这里换算一次，写成 highlightRanges（例句文字里的 code point 区间）。
// 页面、背词都只读 highlightRanges，不直接用 target（BUB-701）。

// 存例句时去掉的题号空格是 6–7 格；放宽到 8，再远就可能撞上同一句里前面的同一个词。
const MAX_SHIFT = 8
const isLetter = char => /[\p{L}\p{M}]/u.test(char ?? '')

const formSets = new WeakMap()
function formsOf(entry) {
  if (!formSets.has(entry)) {
    formSets.set(entry, new Set([entry.headword, ...entry.variants ?? [], ...(entry.forms ?? []).map(({ form }) => form)].map(form => form.toLowerCase())))
  }
  return formSets.get(entry)
}

/** target 在这段原样例句文字里的 [起, 止, 偏了几格]；那里不是这个词条的词形就返回 null。 */
export function locateTarget(text, target, entry) {
  const forms = formsOf(entry)
  const points = [...text]
  const whole = (start, end) => start >= 0 && end <= points.length && !isLetter(points[start - 1]) && !isLetter(points[end])
    && forms.has(points.slice(start, end).join('').toLowerCase())
  for (let shift = 0; shift <= MAX_SHIFT; shift += 1) {
    if (whole(target.start - shift, target.end - shift)) return [target.start - shift, target.end - shift, shift]
  }
  // 台账只记了带点缩写的第一个字母（a.m. 记成 a）：从那里起的最长词形。
  const longest = [...forms].filter(form => form.includes('.')).map(form => target.start + [...form].length)
    .filter(end => end > target.end && whole(target.start, end)).sort((a, b) => b - a)[0]
  return longest ? [target.start, longest, 0] : null
}

/** 读词条时用：把例句文字换成去掉圆点的 shown，补上 highlightRanges 和 textOffset（比卷面那一句句首少几个字）。 */
export function markExample(example, entry, shown) {
  const cut = [...example.text.slice(0, example.text.lastIndexOf(shown))].length
  const place = example.target && !example.highlightRanges ? locateTarget(example.text, example.target, entry) : null
  if (place && place[0] >= cut) example.highlightRanges = [[place[0] - cut, place[1] - cut]]
  const offset = cut + (place?.[2] ?? 0)
  if (offset) example.textOffset = offset
  example.text = shown
}
