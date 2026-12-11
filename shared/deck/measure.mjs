// 文字测量。类型和说明见 measure.d.mts。（接口约定提交：实现随后补上。）
export const DECK_TEXT_PADDING = 10
export const DECK_HEIGHT_MARGIN = 0.08
const pending = name => () => { throw new Error(`shared/deck/measure.mjs ${name} 还没实现（BUB-473 接口约定提交）`) }
export const estimateTextMeasurer = pending('estimateTextMeasurer')
export const createCanvasTextMeasurer = pending('createCanvasTextMeasurer')
