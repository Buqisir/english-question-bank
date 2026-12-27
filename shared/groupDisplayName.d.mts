export type GroupSlot =
  | 'listening.1'
  | 'listening.2'
  | 'reading.a'
  | 'reading.b'
  | 'reading.c'
  | 'reading.d'
  | 'seven-choices'
  | 'cloze'
  | 'grammar-fill'
  | 'error-correction'
  | 'application'
  | 'legacy-application'
  | 'continuation'

export type GroupNameInput = {
  groupType?: string | null
  title?: string | null
  passageTitle?: string | null
  section?: string | null
  /** 整卷数据里的题位代号（如 listening.short-dialogue），有就优先用。 */
  slotId?: string | null
}

export declare function groupSlot(input: GroupNameInput): GroupSlot | null
export declare function groupSlotName(slot: GroupSlot): string
export declare function groupDisplayName(input: GroupNameInput): string
export declare function groupDisplayRank(input: GroupNameInput): number
export declare function sortByPaperOrder<T>(items: readonly T[], pick: (item: T) => GroupNameInput): T[]
export declare function readingLetter(input: GroupNameInput): string | null
