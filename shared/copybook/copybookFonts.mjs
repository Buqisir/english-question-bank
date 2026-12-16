// 字帖（copybook）手写体：两款 MIT 衡水体，文件、许可和实测度量见
// app/public/fonts/copybook/README.md。屏幕、打印和服务端 PDF 共用这一份。

export const COPYBOOK_FONTS = Object.freeze({
  gel: Object.freeze({ key: 'gel', family: 'EQB Hengshui Gel', file: 'hengshui-gel.woff2', label: '中性笔' }),
  pen: Object.freeze({ key: 'pen', family: 'EQB Hengshui Pen', file: 'hengshui-pen.woff2', label: '钢笔' }),
})

export const DEFAULT_COPYBOOK_FONT = 'gel'

export const COPYBOOK_FONT_URL_PREFIX = '/fonts/copybook/'

// 两款都缺的字会回退到这里。用法：元素设 font-style: italic，
// 衡水体的 @font-face 同时登记 normal 和 italic，所以衡水体本身不会被浏览器再斜一次，
// 只有缺字时回退的无衬线字体是斜的，和手写体的倾斜一致。
export const COPYBOOK_FALLBACK_STACK = "'Helvetica Neue', Arial, sans-serif"

// 两款都没有的空白字符（不换行空格、细空格、窄不换行空格），排版前换成普通空格，
// 不让它们回退到别的字体、宽度跟着变。
const COPYBOOK_SPACE_LIKE = /[   ]/gu

export function normalizeCopybookText(text) {
  return String(text ?? '').replace(COPYBOOK_SPACE_LIKE, ' ')
}

export function copybookFontStack(key = DEFAULT_COPYBOOK_FONT) {
  const font = COPYBOOK_FONTS[key] ?? COPYBOOK_FONTS[DEFAULT_COPYBOOK_FONT]
  return `'${font.family}', ${COPYBOOK_FALLBACK_STACK}`
}
