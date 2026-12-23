// Live renderer font policy v1. Publication/semantic authority stays immutable.
export const paperFontStack = '"EQB Termes", "EQB Source Han Serif", serif'

// The characters of the Termes superscript/subscript supplement faces
// (paperTermesSubSupFonts.json ranges; verify-paper-font-assets checks both).
export const paperSubSupUnicodeRange = 'U+2070-2071,U+2074-208E,U+2090-209C'

export const paperFontFaces = Object.freeze([
  ['EQB Termes', 'normal', '400', 'termes/texgyretermes-regular.otf', '1ec66f0460a3f48280aa714ac9613f3dbe6c67a24727aba5c78b0b122d85f643'],
  ['EQB Termes', 'normal', '700', 'termes/texgyretermes-bold.otf', 'b6b1c2beae711d48653363a2152e22e9fe3721caec006b35e0fa64c7e98e3c7e'],
  ['EQB Termes', 'italic', '400', 'termes/texgyretermes-italic.otf', '7c4abfb949923dc2d860a93ee93d14ba194a3324ea0a3815ce2626aaa18b67bb'],
  ['EQB Termes', 'italic', '700', 'termes/texgyretermes-bolditalic.otf', '4cf2326825cf35d7bb537c2b01d62d32dd4a6d215581d1f322aa744d8c1cd769'],
  ['EQB Source Han Serif', 'normal', '400', 'source-han-serif/SourceHanSerifCN-Regular.otf', '3754ea669c530e2473354f8f6d9f79680a44d7e26ec7d00eeabee4a7e0753c5d'],
  ['EQB Source Han Serif', 'normal', '700', 'source-han-serif/SourceHanSerifCN-Bold.otf', '4ee555ae58b3d22f6a95c2c494f2c36b7cccfc1d2224635f6461a03756f0e3c1'],
  // BUB-372: superscripts/subscripts (CO₂, m³, 10⁴) neither face above has,
  // built from Termes' own glyphs by scripts/generate-paper-subsup-font.py.
  // Extra 'EQB Termes' faces limited by unicode-range: no font stack changes.
  ['EQB Termes', 'normal', '400', 'termes-subsup/eqb-termes-subsup-regular.otf', '9f4a2171e08763fc427b1d60ac7d29729479dbe77fa0b32ab716137d4aff2957', paperSubSupUnicodeRange],
  ['EQB Termes', 'normal', '700', 'termes-subsup/eqb-termes-subsup-bold.otf', 'dc84c3062280d77e44dadea16e025ab61aa1059c67ecd656adf12a3f523244a2', paperSubSupUnicodeRange],
  ['EQB Termes', 'italic', '400', 'termes-subsup/eqb-termes-subsup-italic.otf', 'c20af7e413b2e3fd8d798c50ca4ccb6b2d37271bffa8148718f8cdfd6440c67d', paperSubSupUnicodeRange],
  ['EQB Termes', 'italic', '700', 'termes-subsup/eqb-termes-subsup-bolditalic.otf', '63e975a59cce294725cb1d4a0483efb0c6a2a8ef18135bf534876ad37bfc7252', paperSubSupUnicodeRange],
].map(([family, style, weight, path, sha256, unicodeRange]) =>
  Object.freeze({ family, style, weight, path, sha256, ...(unicodeRange ? { unicodeRange } : {}) })))
