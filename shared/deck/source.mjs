// 课件的题库数据整理。类型和说明见 source.d.mts。（接口约定提交：实现随后补上。）
const pending = name => () => { throw new Error(`shared/deck/source.mjs ${name} 还没实现（BUB-473 接口约定提交）`) }
export const deckGroupKind = pending('deckGroupKind')
export const deckSourceFromPaper = pending('deckSourceFromPaper')
export const deckSourceFingerprint = pending('deckSourceFingerprint')
