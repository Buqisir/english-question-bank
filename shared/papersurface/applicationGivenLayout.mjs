// 应用文框底部那几行靠哪边（BUB-615），整卷页、PDF、答题卡共用这一条。
// 有署名的信件和通知落款靠右；只有结束语（发言稿的 Thank you!）时，原卷都印在
// 左边、缩进两格。2026-12-23 按原稿行坐标核过：157 份有署名的全在右，17 份只有
// 结束语的全在左。只看角色，不看文字。
export function applicationClosingAlign(givenBottom) {
  return givenBottom.length > 0 && givenBottom.every(part => part?.role === 'closing') ? 'left' : 'right'
}
