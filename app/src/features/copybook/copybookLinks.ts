// 「⋯ 做成字帖」的地址（字帖二期）。单独一个小文件：题组页、整卷页只引它，不把编辑器的代码带进来。
// 编辑器认 sourcePaper / sourceGroup：新开一张字帖、左边选好这套卷；带题组时把这一组的主素材
//（填好答案的全文 > 阅读原文 > 听力原文 > 范文）直接加到纸上。用过一次就从地址里去掉。
export function copybookFromSourceHref(paperId: string, groupId?: string | null) {
  const params = new URLSearchParams({ view: 'copybook', sourcePaper: paperId })
  if (groupId) params.set('sourceGroup', groupId)
  return `/?${params}`
}
