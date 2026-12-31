export function draftEditFingerprint(draft: {
  title: string
  studentLabel?: string | null
  printForm: string
  items: readonly { id: string; groupId: string; orderIndex: number; pageBreakBefore: boolean }[]
}): string
