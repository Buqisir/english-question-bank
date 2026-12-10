// Answer-sheet layout constants, in millimetres on an A4 page.
//
// Measured by the planning thread 「规划老师衡水体字帖编辑器和工具箱」 from the
// Owner's four photos (2025 Guangdong, 2023 national; 2026-12-10), spec in
// project files handwriting-editor/answer-sheet-spec.md. The photos are web
// screenshots, not scans: values are ±5% (national worse). Correct them here
// once real scans arrive. The handwriting editor's 「答题卡默写」 reuses the
// writing line pitch, so it lives in shared/.

export const A4 = Object.freeze({ width: 210, height: 297 })

const common = Object.freeze({
  // Content column: 12 mm side margins give the ~186 mm Guangdong writing line.
  contentLeft: 12,
  contentWidth: 186,
  // Content runs between the corner marks.
  contentTop: 21,
  contentBottom: 279,
  cornerMarkInset: 15,
  grammarFillPerRow: 3,
  continuationLinesPerParagraph: 9,
  choiceBubble: Object.freeze({ width: 4, height: 2.6, gap: 0.9 }),
  // Sign-off lines (Yours, / Li Hua) are text rows, not answer lines.
  closingRowHeight: 7,
  // When the full line pitch would need a third page, writing lines shrink
  // in these steps (pitch × scale) before a third page is used.
  writingScales: Object.freeze([1, 0.95, 0.9, 0.85]),
  maxPages: 2,
})

export const ANSWER_SHEET_LAYOUTS = Object.freeze({
  // 全国式: papers with listening. Five-question groups, four per band.
  national: Object.freeze({
    ...common,
    id: 'national',
    cornerMark: Object.freeze({ width: 6, height: 4 }),
    choiceRowPitch: 3.7,
    choiceBandGap: 3,
    choiceGroupWidth: 41.5,
    choiceGroupSize: 5,
    choiceGroupsPerBand: 4,
    grammarFillRowPitch: 9.4,
    grammarFillLineLength: 45,
    applicationLinePitch: 10,
    applicationLines: 14,
    continuationLinePitch: 10,
    closingAlign: 'left',
  }),
  // 广东式: papers without listening. Columns of at most nine questions.
  guangdong: Object.freeze({
    ...common,
    id: 'guangdong',
    cornerMark: Object.freeze({ width: 4, height: 4 }),
    choiceRowPitch: 3.5,
    choiceColumnSize: 9,
    choiceColumnGap: 5,
    grammarFillRowPitch: 11,
    grammarFillLineLength: 35,
    applicationLinePitch: 8.2,
    applicationLines: 10,
    continuationLinePitch: 8.2,
    closingAlign: 'right',
  }),
})

// A writing task the sheet has no dedicated layout for (书面表达, old papers).
export const GENERIC_WRITING_LINES = 14
// A listening section the paper data does not carry (imported without audio):
// the gaokao standard is twenty three-option questions.
export const STANDARD_LISTENING = Object.freeze({ count: 20, options: Object.freeze(['A', 'B', 'C']) })
