// BUB-616: 45 published papers showed printed tables or whole paragraphs as pictures, some with the
// page footer or another publisher's mark inside. A figure that looks like one needs a written reason.
const FOOTER = /第\s*\d+\s*页|共\s*\d+\s*页/u
const MARK = /公众号|微信|IAI\s*English/u
// Of 328 papers' 205 pictures, 73 are this wide and wordy; 36 of the 39 wrong ones are among them.
const MIN_WORDS = 9
const MIN_WIDTH = 0.5
// Words a full page of such text would hold: the sparsest table had 190, posters and logos up to 133.
const MIN_PAGE_WORDS = 160

/** The one problem no written reason excuses. */
export const hasFooter = problem => problem.startsWith('图里带进了原卷页脚')

/** Reasons to look again at one figure; [] when nothing stands out. `words`: every OCR word on the page. */
export function figureTextProblems({ words, pixels, pageWidth, pageHeight }) {
  const inside = words.filter(({ box }) => {
    const x = box.left + box.width / 2, y = box.top + box.height / 2
    return x >= pixels.x && x <= pixels.x + pixels.width && y >= pixels.y && y <= pixels.y + pixels.height
  }).map(word => word.text)
  const text = inside.join(' ')
  const tight = inside.join('')
  const count = (text.match(/[A-Za-z0-9]+/gu) ?? []).length
  return [
    FOOTER.test(tight) && '图里带进了原卷页脚，请缩小 figureRegion',
    (MARK.test(tight) || MARK.test(text)) && '图里带着别的公众号的标记，请缩小 figureRegion；标记在图中间的，发布前用 V2.clean-picture 去掉',
    count >= MIN_WORDS && pixels.width / pageWidth >= MIN_WIDTH
      && count / (pixels.width / pageWidth * pixels.height / pageHeight) >= MIN_PAGE_WORDS
      && '图又宽、字又多，像是表格或整段文字：表格录成表格，文字录成正文',
  ].filter(Boolean)
}
