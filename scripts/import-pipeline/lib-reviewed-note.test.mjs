import { deepStrictEqual, equal, match } from 'node:assert/strict'
import test from 'node:test'
import { planReviewedNote, replaceNote } from './lib-reviewed-note.mjs'

const FULL = '哈佛医学院如今报告说，血液能变年轻。\n\n研究获得哈佛批准。'
const [ONE, TWO] = FULL.split('\n\n')
const range = (paragraphId, text, quote) => ({ textId: 'zh', paragraphId, start: text.indexOf(quote), end: text.indexOf(quote) + quote.length, quote })
const lecture = () => ({ groups: { g: { overview: '哈佛的研究', fullTranslationZh: FULL,
  selectedLongSentences: [{ translationZh: ONE }],
  teachingContent: { translation: { textId: 'zh', paragraphs: [{ ...range('p1', FULL, ONE), textId: undefined }, { ...range('p2', FULL, TWO), textId: undefined }] },
    annotations: [{ sourceRanges: [{ textId: 'en', start: 0, end: 7, quote: 'Harvard' }], translationRanges: [range('p1', ONE, '血液能变年轻'), range('p1', ONE, '医学院如今')] }, { kind: 'plain' }] } } } })
const detail = { file: 'analysis-reading-d.json', before: '哈佛', after: '斯坦福大学', places: 6, reason: '机构写错', ownerRef: 'cmsg_x' }
const plan = (more = {}, document = lecture(), paperTexts = ['Stanford']) => planReviewedNote({ document, paperTexts }, { detail: { ...detail, ...more } })

test('the whole lecture says the corrected words, and every offset still finds its quote', () => {
  const { document, reason } = plan()
  equal(reason, undefined)
  const { overview, fullTranslationZh, selectedLongSentences, teachingContent: { translation, annotations } } = document.groups.g
  equal(overview, '斯坦福大学的研究')
  equal(fullTranslationZh, FULL.replaceAll('哈佛', '斯坦福大学'))
  equal(selectedLongSentences[0].translationZh, translation.paragraphs[0].quote)
  for (const { start, end, quote } of translation.paragraphs) equal(fullTranslationZh.slice(start, end), quote)
  deepStrictEqual(annotations[0].translationRanges.map(({ start, end }) => translation.paragraphs[0].quote.slice(start, end)), ['血液能变年轻', '医学院如今'])
  deepStrictEqual(annotations[0].translationRanges.map(({ quote }) => quote), ['血液能变年轻', '医学院如今'])
  equal(annotations[0].sourceRanges[0].quote, 'Harvard')
  deepStrictEqual(plan({}, structuredClone(lecture())).document, document)
})

test('words added at the end of a paragraph or of a marked range stay inside it', () => {
  const { document, reason } = plan({ before: '血液能变年轻', after: '血液能变年轻（小鼠实验）', places: 4 })
  equal(reason, undefined)
  const { fullTranslationZh, teachingContent: { translation: { paragraphs }, annotations } } = document.groups.g
  for (const { start, end, quote } of paragraphs) equal(fullTranslationZh.slice(start, end), quote)
  equal(annotations[0].translationRanges[0].quote, '血液能变年轻（小鼠实验）')
  const last = plan({ before: '哈佛批准。', after: '哈佛批准。完', places: 2 }).document.groups.g
  equal(last.teachingContent.translation.paragraphs[1].quote, '研究获得哈佛批准。完')
  equal(last.fullTranslationZh.slice(last.teachingContent.translation.paragraphs[1].start), '研究获得哈佛批准。完')
})

test('only the characters that differ count as changed', () => {
  const { text, move, count } = replaceNote('那是2025年8月14日。', '2025年8月14日', '2010年8月14日')
  deepStrictEqual([text, count, move(2), move(5), move(6), move(12)], ['那是2010年8月14日。', 1, 2, null, 6, 12])
  const split = lecture()
  split.groups.g.teachingContent.annotations[0].translationRanges = [range('p1', ONE, '佛医学院')]
  match(plan({}, split).reason, /落在要改的字中间/u)
})

test('a note is left alone when the finding does not describe it, or when the paper prints those words', () => {
  match(plan({ places: 5 }).reason, /有 6 处，不是 5 处/u)
  match(plan({ before: 'Harvard', after: 'Stanford' }).reason, /要有中文/u)
  match(plan({}, lecture(), ['harvard (哈佛)']).reason, /用 X1 改/u)
  match(plan({ ownerRef: undefined }).reason, /要写明依据/u)
  match(plan({ reason: 'typo' }).reason, /中文理由/u)
  match(plan({}, null).reason, /没有 analysis-reading-d\.json/u)
})
