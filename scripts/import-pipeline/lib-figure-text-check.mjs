// BUB-616: 45 published papers showed printed tables or whole paragraphs as pictures, some with the
// page footer or another publisher's mark inside. A figure that looks like one needs a written reason.
// The whole footer, so that 「共 20 页」 in a book blurb is not one.
const FOOTER = /第\d+页[^\d]{0,3}共\d+页|共\d+页[^\d]{0,3}第\d+页|Page\d+of\d+/iu
const MARK = /公众号|微信|IAI\s*English/u
// Of 328 papers' 205 pictures, 73 are this wide and wordy; 36 of the 39 wrong ones are among them.
const MIN_WORDS = 9
const MIN_WIDTH = 0.5
// Words a full page of such text would hold: the sparsest table had 190, posters and logos up to 133.
const MIN_PAGE_WORDS = 160

/** Reasons to look again at one figure, { message, excusable }; [] when nothing stands out. A footer never belongs in a figure. `words`: every OCR word on the page. */
export function figureTextProblems({ words, pixels, pageWidth, pageHeight }) {
  const inside = words.filter(({ box }) => {
    const x = box.left + box.width / 2, y = box.top + box.height / 2
    return x >= pixels.x && x <= pixels.x + pixels.width && y >= pixels.y && y <= pixels.y + pixels.height
  }).map(word => word.text)
  const text = inside.join(' ')
  const tight = inside.join('')
  const count = (text.match(/[A-Za-z0-9]+/gu) ?? []).length
  return [
    FOOTER.test(tight) && { excusable: false, message: '图里带进了原卷页脚，请缩小 figureRegion' },
    (MARK.test(tight) || MARK.test(text)) && { excusable: true, message: '图里带着别的公众号的标记，请缩小 figureRegion；标记在图中间的，发布前用 V2.clean-picture 去掉' },
    count >= MIN_WORDS && pixels.width / pageWidth >= MIN_WIDTH
      && count / (pixels.width / pageWidth * pixels.height / pageHeight) >= MIN_PAGE_WORDS
      && { excusable: true, message: '图又宽、字又多，像是表格或整段文字：表格录成表格，文字录成正文' },
  ].filter(Boolean)
}

/** What `compile` stops on: a written Chinese reason answers every question but the footer. */
export function figureTextStops(figure, reason) {
  const explained = typeof reason === 'string' && /\p{Script=Han}/u.test(reason)
  return figureTextProblems(figure).filter(({ excusable }) => !excusable || !explained)
    .map(({ message, excusable }) => excusable ? `${message}；确实该是图的，在首个图形 item 写 figureReason（中文）` : message)
}
