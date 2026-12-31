// 划线词只画线、不加粗（金样卷，BUB-526）。早先导题常把划线词标成 bold+underline，
// 数据保持原样，显示时有 underline 就去掉 bold。卷页、打印、字体子集、课件共用这一处。
// Only marks that actually show change: a run without both marks keeps its exact
// attribute, so prints without such runs stay byte-identical.

/** @param {ReadonlyArray<string> | undefined} marks */
export function displaySourceMarks(marks) {
  if (!marks || !marks.includes('underline') || !marks.includes('bold')) return marks
  return marks.filter(mark => mark !== 'bold')
}

/** data-source-marks attribute value, or undefined when there are no marks. */
export function sourceMarksAttr(marks) {
  return displaySourceMarks(marks)?.join(' ')
}

/** Whether a run renders heavy: bold and not underlined. */
export function displaysBold(marks) {
  return Boolean(marks?.includes('bold') && !marks.includes('underline'))
}
