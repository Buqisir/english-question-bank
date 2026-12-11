// 这组题能不能做成课件（整卷页静态引用这个小文件，不要改引 source.mjs）。
export type DeckGroupKind = 'reading' | 'grammar-fill'

/** 阅读理解和语法填空能做成课件，其他题型或题组不存在为 null（页面据此决定显不显示「做成课件」）。 */
export declare function deckGroupKind(
  asset: { content?: { groups?: Record<string, { groupType?: string } | undefined> } } | null | undefined,
  groupId: string,
): DeckGroupKind | null
