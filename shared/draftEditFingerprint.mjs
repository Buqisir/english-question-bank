// Use stored edit fields, independent of response projections and SQLite's
// second-resolution timestamps. Export activity does not count as an edit.
export function draftEditFingerprint({ title, studentLabel, printForm, items }) {
  return JSON.stringify([
    title,
    studentLabel ?? null,
    printForm,
    items.map(({ id, groupId, orderIndex, pageBreakBefore }) => [
      id,
      groupId,
      orderIndex,
      pageBreakBefore,
    ]),
  ])
}
