// 字帖 (copybook): recipe validation, line breaking, pagination and the HTML
// the editor and the server PDF share. Pure checks, no browser.
import assert from 'node:assert/strict'
import { GUANGDONG_LINE_PITCH, NATIONAL_LINE_PITCH } from '../shared/answer-sheet/answerSheetLayout.mjs'
import { cleanPaperSourceText, createCopybookBlock, defaultCopybookRecipe, validateCopybookRecipe } from '../shared/copybook/copybookRecipe.mjs'
import {
  COPYBOOK_PAGE, CopybookRecipeError, autoLineCount, baselineOffset, guideLines, layoutCopybook, textWidthEm, wrapText,
} from '../shared/copybook/copybookLayout.mjs'
import { renderCopybookDocumentHtml, renderCopybookPagesHtml } from '../shared/copybook/copybookHtml.mjs'

const recipeWith = (...blocks) => ({ ...defaultCopybookRecipe('测试'), blocks })
const essay = "Dear Mr. Smith,\nI am writing to invite you to our school's English Poetry Evening, which will be held in the lecture hall at 7 p.m. this Friday.\nYours,\nLi Hua"

// Validation: defaults fill unknown options, structure problems are errors.
{
  const { ok, recipe } = validateCopybookRecipe(recipeWith({ id: 'a', text: ' Hello  world \r\n', layout: 'bogus' }))
  assert.equal(ok, true)
  assert.equal(recipe.blocks[0].text, 'Hello world')
  assert.equal(recipe.blocks[0].layout, 'trace')
  assert.deepEqual(recipe.blocks[0].source, { kind: 'input' })
  const bad = validateCopybookRecipe({ ...recipeWith({ id: 'a' }, { id: 'a' }), tool: 'other' })
  assert.equal(bad.ok, false)
  assert.ok(bad.errors.some(error => error.includes('tool')))
  assert.ok(bad.errors.some(error => error.includes('重复')))
  assert.equal(validateCopybookRecipe(recipeWith({ id: 'a', lines: 99 })).ok, false)
  assert.equal(validateCopybookRecipe(recipeWith({ id: 'a', text: 'x'.repeat(4001) })).ok, false)
  assert.equal(validateCopybookRecipe(null).ok, false)
}

// Metrics: the hand face's advance widths (2048 units/em).
assert.equal(textWidthEm('a'), 1050 / 2048)
assert.equal(textWidthEm(' '), 512 / 2048)
assert.equal(textWidthEm('中'), 1)

// The four guide lines bracket the font: baseline at ≈ 0.711P, x line one
// step above it, top 1.7 steps above, bottom 0.7 below; only the baseline solid.
{
  const P = 10
  const { solid, dashed } = guideLines('four', P)
  assert.equal(solid.length, 1)
  assert.ok(Math.abs(solid[0] - 0.711 * P) < 0.01, `baseline ${solid[0]}`)
  assert.ok(Math.abs(baselineOffset('hand', 0.666 * P, P) - solid[0]) < 1e-9)
  const z = P / 3.2
  assert.deepEqual(dashed.map(y => Math.round(y * 1000)), [solid[0] - 1.7 * z, solid[0] - z, solid[0] + 0.7 * z].map(y => Math.round(y * 1000)))
  // x-height 0.469 em of F = 0.666P is one guide step.
  assert.ok(Math.abs(0.469 * 0.666 * P - z) < 0.02)
  assert.deepEqual(guideLines('single', P).dashed, [])
}

// Wrapping: greedy, paragraphs kept, long words split, CJK breaks anywhere.
{
  const measure = text => text.length
  assert.deepEqual(wrapText('aaaa bbbb cccc\ndd', 9, measure), ['aaaa bbbb', 'cccc', 'dd'])
  assert.deepEqual(wrapText('abcdefgh', 3, measure), ['abc', 'def', 'gh'])
  assert.deepEqual(wrapText('中文中文', 2, measure), ['中文', '中文'])
}

// Layouts: every line fits the column; copy pairs a blank row; recall uses
// the answer sheet's pitch; 抄写 rows default to what the text needs.
{
  const layout = layoutCopybook(recipeWith(
    createCopybookBlock('t', { text: essay, layout: 'trace' }),
    createCopybookBlock('c', { text: 'What struck me most was not how difficult the task was.', layout: 'copy', size: 'large' }),
    createCopybookBlock('w', { text: essay, layout: 'write', size: 'exam' }),
    createCopybookBlock('r', { layout: 'recall', sheet: 'national', prompt: '默写上面的邀请信。' }),
  ))
  const items = layout.pages.flatMap(page => page.items)
  for (const item of items.filter(each => each.type === 'hand')) {
    const right = item.x + textWidthEm(item.text) * item.size
    assert.ok(right <= COPYBOOK_PAGE.contentLeft + COPYBOOK_PAGE.contentWidth, `overflow: ${item.text}`)
  }
  for (const page of layout.pages) {
    for (const item of page.items) assert.ok(item.y >= COPYBOOK_PAGE.bodyTop - 0.01 && item.y < COPYBOOK_PAGE.bodyBottom, `item off body: ${item.y}`)
  }
  const traceRows = items.filter(item => item.blockId === 't' && item.type === 'rule')
  const traceText = items.filter(item => item.blockId === 't' && item.type === 'hand')
  assert.equal(traceRows.length, traceText.length)
  assert.ok(traceText.every(item => item.ink === 'grey'))
  const copyRows = items.filter(item => item.blockId === 'c' && item.type === 'rule')
  const copyText = items.filter(item => item.blockId === 'c' && item.type === 'hand')
  assert.equal(copyRows.length, 2 * copyText.length)
  assert.ok(copyText.every(item => item.ink === 'dark'))
  const recallRows = items.filter(item => item.blockId === 'r' && item.type === 'rule')
  assert.equal(recallRows.length, 14)
  assert.ok(recallRows.every(item => item.pitch === NATIONAL_LINE_PITCH && item.rule === 'single'))
  const writeBlock = layout.recipe.blocks[2]
  assert.equal(items.filter(item => item.blockId === 'w' && item.type === 'rule').length, autoLineCount(writeBlock))
  assert.equal(layout.pageCount, layout.pages.length)
  assert.deepEqual(layout.errors, [])
  // Over a limit: printing refuses (throws); only the editor preview draws it, and says why.
  const tooLong = recipeWith({ id: 'x', text: 'y'.repeat(4001) })
  assert.throws(() => layoutCopybook(tooLong), CopybookRecipeError)
  assert.throws(() => renderCopybookDocumentHtml(tooLong), CopybookRecipeError)
  assert.ok(layoutCopybook(tooLong, { preview: true }).errors.length > 0)
  for (const fields of [{ prompt: 'p'.repeat(201) }, { starter: 's'.repeat(401) }, { source: { kind: 'bank', paperId: 'x', part: 'passage', label: 'l'.repeat(81) } }]) {
    assert.throws(() => layoutCopybook(recipeWith({ id: 'f', text: 'ok', ...fields })), CopybookRecipeError)
  }
  assert.throws(() => layoutCopybook({ ...recipeWith(), title: '字'.repeat(61) }), CopybookRecipeError)
  assert.equal(validateCopybookRecipe({ ...recipeWith(), title: '😀'.repeat(60) }).ok, true)
  const tooMuch = recipeWith(...Array.from({ length: 6 }, (_, index) => ({ id: `t${index}`, text: 'z'.repeat(3900) })))
  assert.throws(() => layoutCopybook(tooMuch), CopybookRecipeError)
}

// No orphan: a short last word goes down with the word before it.
{
  const measure = text => text.length
  assert.deepEqual(wrapText('aaaa bbbb February 1.', 17, measure), ['aaaa bbbb', 'February 1.'])
  assert.deepEqual(wrapText('aa bb cc dd ee ff art.', 8, measure), ['aa bb cc', 'dd ee', 'ff art.'])
}

// Paper text enters the recipe character for character: only Chinese glosses
// go, and only whitespace is normalized (a missing space after punctuation).
{
  const source = 'It opens on February 1. “Wonderland Illustrated” was 1l Il ll. Don’t interfere(妨碍) with it,said Tom.Next, 3:30 p.m. (see Fig. 1) U.S.A.'
  const cleaned = cleanPaperSourceText(source)
  assert.equal(cleaned, 'It opens on February 1. “Wonderland Illustrated” was 1l Il ll. Don’t interfere with it, said Tom. Next, 3:30 p.m. (see Fig. 1) U.S.A.')
  const strip = text => text.replace(/\s+/gu, '')
  assert.equal(strip(cleaned), strip(source.replace('(妨碍)', '')))
  assert.equal(cleanPaperSourceText('other predators（捕食者）in the wild'), 'other predators in the wild')
  assert.equal(cleanPaperSourceText('a toddler(幼儿).'), 'a toddler.')
  const { recipe } = validateCopybookRecipe(recipeWith({ id: 'p', text: cleaned, source: { kind: 'bank', part: 'passage' } }))
  assert.equal(recipe.blocks[0].text, cleaned)
}

// Pagination: a long block flows onto later pages; rows never straddle.
{
  const long = Array.from({ length: 30 }, () => 'The quick brown fox jumps over the lazy dog.').join(' ')
  const layout = layoutCopybook(recipeWith(createCopybookBlock('g', { text: long, layout: 'recall', sheet: 'guangdong', lines: 40 })))
  assert.ok(layout.pageCount >= 2)
  for (const page of layout.pages) {
    for (const rule of page.items.filter(item => item.type === 'rule')) {
      assert.equal(rule.pitch, GUANGDONG_LINE_PITCH)
      assert.ok(rule.y + rule.pitch <= COPYBOOK_PAGE.bodyBottom + 0.01)
    }
    assert.equal(page.blocks.length, 1)
    assert.equal(page.count, layout.pageCount)
  }
}

// HTML: one .workshop-print-page per page, text escaped, students each a copy.
{
  const recipe = recipeWith(createCopybookBlock('h', { text: 'Tom & <Jerry>', layout: 'trace', ink: 'red' }))
  const html = renderCopybookPagesHtml(layoutCopybook(recipe), { student: { displayName: '林晓' } })
  assert.equal(html.match(/class="workshop-print-page/gu).length, 1)
  assert.ok(html.includes('Tom &amp; &lt;Jerry&gt;'))
  assert.ok(html.includes('ink-red'))
  assert.ok(html.includes('林晓'))
  const doc = renderCopybookDocumentHtml(recipe, { students: [{ id: 's1', displayName: 'A' }, { id: 's2', displayName: 'B' }] })
  assert.equal(doc.match(/data-workshop-print-student="s\d"/gu).length, 2)
  assert.ok(doc.includes('@page { size: A4; margin: 0; }'))
  assert.ok(doc.includes("font-family: 'EQB Hengshui Gel'; src: url(\"/fonts/copybook/hengshui-gel.woff2\") format('woff2'); font-weight: 400; font-style: italic"))
  assert.ok(html.includes('font-family:&#39;EQB Hengshui Gel&#39;'))
}

console.log('verify-copybook-layout: ok')
