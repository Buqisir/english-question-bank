import { isLetterEnd } from '../paper-qa/writingGivenRoles.mjs'

// 应用文框底部那几行靠哪边（BUB-615），整卷页、PDF、答题卡共用这一条。
// 信件和通知的落款靠右，包括「Yours sincerely, Li Hua」写成一行、或署名留空的；
// 只有结束语（发言稿的 Thank you!）时，原卷都印在左边、缩进两格。2026-12-23 按原稿
// 行坐标核过：157 份有署名的全在右，17 份只有结束语的全在左。
export function applicationClosingAlign(givenBottom) {
  return givenBottom.length > 0 && givenBottom.every(part => part?.role === 'closing' && !isLetterEnd(part.text)) ? 'left' : 'right'
}
