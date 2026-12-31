// 「见图」 evidence (BUB-655): a reading question answered from a picture alone has no passage words to
// quote. Its evidence item names the picture and where to look on it instead of a paragraph and a quote:
//   { role, mediaId, figureZh: '海平面上升示意图', lookZh: '找到 HAMBURG 那级台阶，再看左边的年数' }
// The group must really show that picture; every other question still quotes the passage.

const words = value => (typeof value === 'string' ? value.trim() : '')
const items = value => (Array.isArray(value) ? value : [])

export const isFigureEvidence = item => item != null && typeof item === 'object' && Object.hasOwn(item, 'mediaId')

/** What the reader is told after 「见图」, one sentence for each item: which picture, and where to look on it. */
export function figureEvidenceTexts(evidence) {
  return items(evidence).filter(isFigureEvidence)
    .map(item => [words(item.figureZh), words(item.lookZh).replace(/[。.]$/u, '')])
    .filter(([figure, look]) => figure && look)
    .map(([figure, look]) => `${figure}，${look}。`)
}

/** The answer comes from the picture alone: no item quotes the passage. */
export const figureOnlyEvidence = evidence => figureEvidenceTexts(evidence).length > 0
  && !items(evidence).some(item => words(item?.quote))
