/**
 * 卷名短写：把库里的整卷全称收成一眼能认的短名，给详情页标题区的出处用。
 *   2026年普通高等学校招生全国统一考试（全国I卷）英语学科试题卷 → 2026 全国 I 卷
 *   2024年普通高等学校招生全国统一考试英语（新课标II卷）       → 2024 新课标 II 卷
 *   2026年1月普通高等学校招生全国统一考试英语试卷             → 2026 年 1 月高考
 *   2022 年 6 月浙江高考英语                                  → 2022 年 6 月浙江高考
 *   巴蜀中学2026届高考适应性月考卷（三）英语                  → 巴蜀中学2026届高考适应性月考卷（三）
 *   （模拟卷的括号原样留着，只有高考全称的括号才拼成「某某卷」。）
 * 只做显示，不当键用；认不出的写法原样去掉「英语…」尾巴后返回。
 * 和首页卷行的 concierge/paperShortName.ts 不是一回事：那边输入已去掉年份、年份另有一列；
 * 这里没有年份列（详情页出处、相似篇章卡），所以把年份和月份一起写进来。
 */
export function paperSourceName(paperName: string | null | undefined): string {
  let s = (paperName || '').replace(/\s+/g, '').replace(/�+/g, '（')
  s = s.replace(/英语(学科)?(试题卷|试题|试卷)?/g, '')
  s = s.replace(/Ⅲ/g, 'III').replace(/Ⅱ/g, 'II').replace(/Ⅰ/g, 'I')
  // 括号里的内容拼成「某某卷」只对高考全称成立（「（全国I卷）」「（新课标II）」）。模拟卷的括号是别的意思
  // （「月考卷（三）」「适应性考试（选考）」），拼了会变成「月考卷三卷」「考试选卷」，所以原样留着（统一成全角括号）。
  const gaokao = s.includes('普通高等学校招生全国统一考试')
  const paren = gaokao ? s.match(/[（(]([^）)]+)[）)]/) : null
  if (gaokao) s = s.replace(/[（(][^）)]*[）)]/g, '')
  else s = s.replace(/[（(]([^）)]*)[）)]/g, '（$1）')
  s = s.replace('普通高等学校招生全国统一考试', '高考')
  if (paren) {
    const scope = /卷$/.test(paren[1]) ? paren[1] : `${paren[1]}卷`
    s = s.replace(/高考$/, '') + scope
  }
  return s
    .replace(/^(\d{4})年(\d{1,2})月/, '$1 年 $2 月')
    .replace(/^(\d{4})年/, '$1 ')
    .replace(/([A-Z]+)卷$/, ' $1 卷')
    .trim()
}
