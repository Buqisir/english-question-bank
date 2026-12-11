// 导出 PPT。类型和说明见 export.d.mts。（接口约定提交：实现随后补上。）
const pending = name => async () => { throw new Error(`shared/deck/export.mjs ${name} 还没实现（BUB-473 接口约定提交）`) }
export const exportDeckPptx = pending('exportDeckPptx')
export const addClickReveal = pending('addClickReveal')
