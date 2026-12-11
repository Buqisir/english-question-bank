// 这组题能不能做成课件。单独一个不带依赖的小文件：整卷页静态引它，不会把取数代码（和它引的讲评分句）带进整卷页的代码块。
// 类型和说明见 groupKind.d.mts。
export function deckGroupKind(asset, groupId) {
  const group = asset?.content?.groups?.[groupId]
  if (!group) return null
  if (group.groupType === 'reading') return 'reading'
  if (group.groupType === 'grammarFill') return 'grammar-fill'
  return null
}
