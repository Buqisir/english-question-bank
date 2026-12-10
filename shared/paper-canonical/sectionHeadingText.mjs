// Golden spacing for a section heading line (exam-paper-format-standards.md §4):
// 「第一节 （共 15 小题；每小题 2.5 分，满分 37.5 分）」. One half-width space after 第X节 and
// between a number and the Chinese next to it; full-width brackets, semicolons and commas stay.
// Idempotent, and lines that are not 第X节（…） headings come back unchanged, so a source heading
// that is already golden is left byte for byte.
const SECTION = /^(\s*第[一二三四五六七八九十]+节)[ \t\u3000]*(?=[（(])/u
const HAN_THEN_DIGIT = /(?<=[\u3400-\u9fff])(?=\d)/gu
const DIGIT_THEN_HAN = /(?<=\d)(?=[\u3400-\u9fff])/gu

export function goldenSectionHeadingText(text) {
  if (typeof text !== 'string' || !SECTION.test(text)) return text
  return text
    .replace(SECTION, '$1 ')
    .replace(HAN_THEN_DIGIT, ' ')
    .replace(DIGIT_THEN_HAN, ' ')
}
