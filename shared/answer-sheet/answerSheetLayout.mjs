// Answer-sheet layout constants, in millimetres on an A4 page.
//
// Measured by the planning thread 「规划老师衡水体字帖编辑器和工具箱」 from the
// Owner's four photos (2025 Guangdong, 2023 national; 2026-12-10), spec in
// project files handwriting-editor/answer-sheet-spec.md. The photos are web
// screenshots, not scans: values are ±5% (national worse). Correct them here
// once real scans arrive. The handwriting editor's 「答题卡默写」 reuses the
// writing line pitch, so it lives in shared/.

export const A4 = Object.freeze({ width: 210, height: 297 })

// Writing line pitch (mm). Guangdong fits at full pitch. National steps down
// only when two faces cannot hold it after the non-writing parts are
// compacted: 10 → 9.5 → 9.0, and 8.5 as the very last step (planning thread
// 2026-12-10: never a third face, never fewer lines — the line count is how
// students judge their word count).
export const GUANGDONG_LINE_PITCH = 8.2
export const NATIONAL_LINE_PITCH = 10
export const NATIONAL_LINE_PITCH_9_5 = 9.5
export const NATIONAL_LINE_PITCH_9_0 = 9
export const NATIONAL_LINE_PITCH_LAST = 8.5
export const NATIONAL_LINE_PITCH_STEPS = Object.freeze([NATIONAL_LINE_PITCH, NATIONAL_LINE_PITCH_9_5, NATIONAL_LINE_PITCH_9_0, NATIONAL_LINE_PITCH_LAST])
export const APPLICATION_LINES_NATIONAL = 14
export const APPLICATION_LINES_GUANGDONG = 10
export const CONTINUATION_LINES_PER_PARAGRAPH = 9

// 短文改错 lines when the full pitch (common.correction) would need a third face.
const CORRECTION_COMPACT = Object.freeze({ fontPt: 12, wordSpacing: 0.8, linePitch: 9.5 })

const common = Object.freeze({
  // Content column: 12 mm side margins give the ~186 mm Guangdong writing line.
  contentLeft: 12,
  contentWidth: 186,
  // Content runs between the corner marks.
  contentTop: 21,
  contentBottom: 279,
  cornerMarkInset: 15,
  grammarFillPerRow: 3,
  continuationLinesPerParagraph: CONTINUATION_LINES_PER_PARAGRAPH,
  choiceBubble: Object.freeze({ width: 4, height: 2.6, gap: 0.9 }),
  // 短文改错 prints the passage to be corrected on it: 12 pt text, one row per
  // line, the room under each line for the added or changed word.
  correction: Object.freeze({ fontPt: 12, wordSpacing: 0.8, linePitch: 11 }),
  // Sign-off lines (Yours, / Li Hua) are text rows, not answer lines.
  closingRowHeight: 7,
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
    // Compact form, tried before any writing line gets narrower.
    compact: Object.freeze({ correction: CORRECTION_COMPACT, grammarFillRowPitch: 8.5, choiceBandGap: 1.8, boxPad: 2, headerHeight: 34 }),
    choiceGroupWidth: 41.5,
    choiceGroupSize: 5,
    choiceGroupsPerBand: 4,
    grammarFillRowPitch: 9.4,
    grammarFillLineLength: 45,
    linePitchSteps: NATIONAL_LINE_PITCH_STEPS,
    applicationLines: APPLICATION_LINES_NATIONAL,
  }),
  // 广东式: papers without listening. Columns of at most nine questions.
  guangdong: Object.freeze({
    ...common,
    id: 'guangdong',
    cornerMark: Object.freeze({ width: 4, height: 4 }),
    choiceRowPitch: 3.5,
    // Only a long 短文改错 passage needs it (「不含听力」 on an old national paper).
    compact: Object.freeze({ correction: CORRECTION_COMPACT }),
    choiceColumnSize: 9,
    choiceColumnGap: 5,
    grammarFillRowPitch: 11,
    grammarFillLineLength: 35,
    linePitchSteps: Object.freeze([GUANGDONG_LINE_PITCH]),
    applicationLines: APPLICATION_LINES_GUANGDONG,
  }),
})

// A writing task the sheet has no dedicated layout for (书面表达, old papers).
export const GENERIC_WRITING_LINES = 14
// A listening section the paper data does not carry (imported without audio):
// the gaokao standard is twenty three-option questions.
export const STANDARD_LISTENING = Object.freeze({ count: 20, options: Object.freeze(['A', 'B', 'C']) })
