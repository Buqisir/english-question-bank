export type PassageParagraph = { paragraphId: string; text: string }
export type PassagePart = { paragraphId: string; text: string; start: number }
export type JoinedPassageParagraph<T> = T & { parts?: ReadonlyArray<PassagePart> }
type PassageGroup = { passage?: { paragraphs?: ReadonlyArray<PassageParagraph> } | null }

export declare function joinPassageParagraphs<T extends PassageParagraph>(
  paragraphs: ReadonlyArray<T>,
  canonicalBlocks: ReadonlyArray<unknown> | null | undefined,
): Array<JoinedPassageParagraph<T>>
export declare function canonicalGroupBlocks(consumption: unknown, familyContractId: string, groupId: string): ReadonlyArray<unknown> | null
export declare function withJoinedPassage<G extends PassageGroup>(
  group: G,
  canonicalBlocks: ReadonlyArray<unknown> | null | undefined,
): G
export declare function passageJoins(
  group: { passage?: { paragraphs?: ReadonlyArray<{ paragraphId: string; text?: string }> } | null } | null | undefined,
  canonicalBlocks: ReadonlyArray<unknown> | null | undefined,
): string[][]
export declare function resolvePassageRange<T extends { paragraphId?: string; id?: string; text: string; parts?: ReadonlyArray<PassagePart> }>(
  paragraphs: ReadonlyArray<T>,
  range: { paragraphId: string; start: number; end: number; quote: string },
): { paragraph: T; start: number; end: number } | null
export declare function joinedParagraphId(
  paragraphs: ReadonlyArray<{ paragraphId: string; parts?: ReadonlyArray<PassagePart> }> | null | undefined,
  paragraphId: string,
): string
