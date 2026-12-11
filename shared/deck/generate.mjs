// 从题库数据生成课件页。类型和说明见 generate.d.mts。（接口约定提交：实现随后补上。）
const pending = name => () => { throw new Error(`shared/deck/generate.mjs ${name} 还没实现（BUB-473 接口约定提交）`) }
export const deckPageKindOptions = pending('deckPageKindOptions')
export const generateDeckRecipe = pending('generateDeckRecipe')
export const generatePagesOfKind = pending('generatePagesOfKind')
export const regenerateDeckPage = pending('regenerateDeckPage')
export const generateDeckPage = pending('generateDeckPage')
export const createTextPage = pending('createTextPage')
export const createBlankPage = pending('createBlankPage')
export const DECK_PAGE_KIND_LABELS = Object.freeze({
  cover: '封面', structure: '语篇结构', passage: '原文', question: '每题一页', distractor: '干扰项错因',
  sentence: '长难句', vocab: '考点词', grammar: '语法填空单句', qr: '扫码回到题库', text: '文字页', blank: '空白页',
})
