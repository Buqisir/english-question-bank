interface FaceTable { unitsPerEm: number; ascender: number; descender: number; advances: string }
export const COPYBOOK_FONT_METRICS: Readonly<{ hand: FaceTable; serif: FaceTable; serifItalic: FaceTable }>
