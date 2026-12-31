// 字帖 (copybook): recipe validation, line breaking, pagination and the HTML
// the editor and the server PDF share. Pure checks, no browser.
import assert from 'node:assert/strict'
import { GUANGDONG_LINE_PITCH, NATIONAL_LINE_PITCH } from '../shared/answer-sheet/answerSheetLayout.mjs'
import {
  cleanPaperSourceText, copybookSentences, copybookWords, createCopybookBlock, defaultCopybookRecipe, validateCopybookRecipe,
} from '../shared/copybook/copybookRecipe.mjs'
import {
  BLANK_MIN, COPYBOOK_PAGE, CopybookRecipeError, autoLineCount, baselineOffset, bookletSides, guideLines, layoutCopybook,
  textWidthEm, wrapSenseGroups, wrapText,
} from '../shared/copybook/copybookLayout.mjs'
import { renderCopybookDocumentHtml, renderCopybookPagesHtml } from '../shared/copybook/copybookHtml.mjs'
import { connectiveBlanks, everyNthBlanks, remapBlanks } from '../shared/copybook/copybookCloze.mjs'
import { planCopybookPdf } from '../server/workshop/copybookPdf.mjs'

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

// ── Phase 2 (schema 2): 挖空默写, 好句逐句练, 渐隐, 限时抄写, 一周练字册, A3 对折.

const columnRight = COPYBOOK_PAGE.contentLeft + COPYBOOK_PAGE.contentWidth
const assertInColumn = (items) => {
  for (const item of items.filter(each => each.type === 'hand')) {
    assert.ok(item.x + textWidthEm(item.text) * item.size <= columnRight + 1e-6, `overflow: ${item.text}`)
  }
  for (const item of items.filter(each => each.type === 'gap')) assert.ok(item.x + item.width <= columnRight + 1e-6, 'gap overflow')
}

// A saved phase-1 (v1) copybook reads as v2 with every new field at its
// default, and lays out exactly as before.
{
  const v1 = {
    schemaVersion: 1, tool: 'copybook', title: '旧字帖', paper: { size: 'A4', font: 'pen', nameField: 'blank' },
    blocks: [{ id: 'a', source: { kind: 'bank', paperId: 'p1', paperVersion: 3, groupId: 'g', part: 'passage', fingerprint: null, label: '卷 · 阅读' }, text: essay, layout: 'copy', rule: 'four', size: 'standard', ink: 'grey', lines: null, sheet: 'guangdong', prompt: '', starter: '' }],
  }
  const { ok, recipe, errors } = validateCopybookRecipe(v1)
  assert.equal(ok, true, errors.join())
  assert.equal(recipe.schemaVersion, 2)
  assert.deepEqual(recipe.paper, { size: 'A4', font: 'pen', nameField: 'blank', timer: null, week: false, fold: 'none', answerKey: true })
  const block = recipe.blocks[0]
  assert.deepEqual([block.blanks, block.hint, block.answerWords, block.picks, block.steps, block.day, block.variant], [[], 'none', [], null, 'model', null, null])
  assert.deepEqual(block.source, { ...v1.blocks[0].source, anchor: null })
  const before = layoutCopybook(v1)
  const after = layoutCopybook(recipe)
  assert.deepEqual(after.pages.map(page => page.items), before.pages.map(page => page.items))
  assert.equal(after.printPageCount, after.pageCount)
  assert.deepEqual([after.answerPages, after.answerPrintCount], [[], 0])
  assert.ok(!before.pages.some(page => page.timer || page.day))
  assert.equal(validateCopybookRecipe({ ...v1, schemaVersion: 3 }).ok, false)
}

// Words and sentences: punctuation stays printed, abbreviations and initials
// do not end a sentence, every line is a boundary.
{
  const words = copybookWords('“Fine,” she said — it’s 7 p.m.')
  assert.deepEqual(words.map(word => word.core), ['Fine', 'she', 'said', 'it’s', '7', 'p.m'])
  assert.deepEqual([words[0].lead, words[0].trail], ['“', ',”'])
  assert.deepEqual(copybookSentences(essay), [
    'Dear Mr. Smith,',
    "I am writing to invite you to our school's English Poetry Evening, which will be held in the lecture hall at 7 p.m. this Friday.",
    'Yours,', 'Li Hua',
  ])
  assert.deepEqual(copybookSentences('My name is Jonas E. Smith. Please turn to p. 55. “Go!” he said. Done.'),
    ['My name is Jonas E. Smith.', 'Please turn to p. 55.', '“Go!” he said.', 'Done.'])
  // Indexes past the text drop quietly; bad shapes are errors.
  const { recipe } = validateCopybookRecipe(recipeWith({ id: 'a', text: 'one two three', blanks: [2, 0, 0, 7], picks: [5] }))
  assert.deepEqual(recipe.blocks[0].blanks, [0, 2])
  assert.deepEqual(recipe.blocks[0].picks, [])
  assert.equal(validateCopybookRecipe(recipeWith({ id: 'a', blanks: 'x' })).ok, false)
  assert.equal(validateCopybookRecipe(recipeWith({ id: 'a', day: 8 })).ok, false)
  assert.equal(validateCopybookRecipe({ ...recipeWith(), paper: { timer: { minutes: 0 } } }).ok, false)
}

// 挖空 rules: connectives (phrases whole), every nth content word with A/B
// versions that share no blank, blanks following their words after an edit.
{
  const text = 'First, I love it. However, the plan failed. In addition, we tried again because we wanted to win the match.'
  const words = copybookWords(text)
  assert.deepEqual(connectiveBlanks(text).map(index => words[index].core), ['First', 'However', 'In', 'addition', 'because'])
  const a = everyNthBlanks(essay, 5, 'A')
  const b = everyNthBlanks(essay, 5, 'B')
  assert.ok(a.length > 2 && b.length > 2)
  assert.ok(a.every(index => !b.includes(index)))
  const firstSentenceWords = copybookWords(copybookSentences(essay)[0]).length
  assert.ok([...a, ...b].every(index => index >= firstSentenceWords))
  assert.deepEqual(remapBlanks(text, `Oh. ${text}`, [2, 4]), [3, 5])
}

// 挖空 layout: each blank leaves a stroke at least as wide as the word (and
// BLANK_MIN), the word is not printed, 首字母 prints its first letter, every
// word has a pick box; nothing runs past the column.
{
  const words = copybookWords(essay)
  const blanks = [5, 9, 14, 22]
  const layout = layoutCopybook(recipeWith(createCopybookBlock('c', { text: essay, layout: 'cloze', blanks, hint: 'first' })))
  const items = layout.pages.flatMap(page => page.items)
  const gaps = items.filter(item => item.type === 'gap')
  assert.equal(gaps.length, blanks.length)
  assert.ok(gaps.every(gap => gap.tone === 'blank' && gap.width >= BLANK_MIN))
  const hand = items.filter(item => item.type === 'hand')
  const printed = hand.filter(item => item.ink === 'dark').map(item => item.text).join(' ')
  const once = index => words.filter(word => word.core === words[index].core).length === 1
  for (const index of blanks.filter(once)) assert.ok(!new RegExp(`\\b${words[index].core}\\b`, 'u').test(printed), `blank printed: ${words[index].core}`)
  // 首字母 in the muted ink (read, not traced), whatever the trace ink is.
  assert.deepEqual(hand.filter(item => item.ink === 'hint').map(item => item.text), blanks.map(index => words[index].core[0]))
  assert.ok(!hand.some(item => item.ink === 'grey' || item.ink === 'red'))
  // Each blank numbered 1…n under the right end of its stroke.
  const numbers = items.filter(item => item.role === 'blank-number')
  assert.deepEqual(numbers.map(item => item.text), blanks.map((_, at) => String(at + 1)))
  numbers.forEach((item, at) => {
    assert.ok(item.x >= gaps[at].x && item.x + textWidthEm(item.text, 'serif') * item.size <= gaps[at].x + gaps[at].width + 1e-9)
    assert.ok(item.y > gaps[at].y)
  })
  // Answer page: once, listing the blanks by number; off when the teacher turns it off.
  assert.equal(layout.answerPages.length, 1)
  const answerText = layout.answerPages[0].items.map(item => item.text).join(' ')
  assert.ok(answerText.startsWith('第 1 段'))
  blanks.forEach((index, at) => assert.ok(answerText.includes(`${at + 1}\u00a0${words[index].core}`), words[index].core))
  const off = layoutCopybook({ ...recipeWith(createCopybookBlock('c', { text: essay, layout: 'cloze', blanks })), paper: { answerKey: false } })
  assert.deepEqual(off.answerPages, [])
  const doc = renderCopybookDocumentHtml(layout.recipe, { students: [{ id: 's1', displayName: 'A' }, { id: 's2', displayName: 'B' }, { id: 's3', displayName: 'C' }] })
  assert.equal(doc.match(/data-workshop-print-answers=""/gu).length, 1)
  assert.ok(doc.lastIndexOf('data-workshop-print-student') < doc.indexOf('data-workshop-print-answers=""'))
  assert.equal(doc.match(/class="workshop-print-page/gu).length, 3 * layout.pageCount + 1)
  assert.equal(planCopybookPdf({ layout, students: [{}, {}, {}] }).totalPages, 3 * layout.pageCount + 1)
  // A/B 卷 labelled in the margin and on the answer page.
  const b = layoutCopybook(recipeWith(createCopybookBlock('v', { text: essay, layout: 'cloze', blanks: everyNthBlanks(essay, 5, 'B'), variant: 'B' })))
  assert.ok(b.pages[0].items.some(item => item.role === 'number' && item.text === 'B卷'))
  assert.ok(b.answerPages[0].items[0].text.includes('B 卷'))
  const picks = items.filter(item => item.type === 'word')
  assert.equal(picks.length, words.length)
  assert.deepEqual(picks.filter(item => item.blank).map(item => item.index), blanks)
  assertInColumn(items)
  const html = renderCopybookPagesHtml(layout)
  assert.ok(html.includes(`data-cb-blanks="${blanks.length}"`))
  assert.ok(!html.includes('type="word"') && !html.includes('data-index'))
}

// 挖空 with a token wider than the line (a URL, a run of CJK): it splits,
// blanked it is capped at the line; nothing passes the column (review 12-10).
{
  const url = 'https://example.com/' + 'averyveryverylongpath'.repeat(6)
  const cjk = '中'.repeat(120)
  for (const size of ['standard', 'large']) {
    for (const blanks of [[], [0, 1, 2, 3]]) {
      const layout = layoutCopybook(recipeWith(createCopybookBlock('l', { text: `See ${url} and ${cjk} now.`, layout: 'cloze', size, blanks })))
      const items = layout.pages.flatMap(page => page.items)
      assertInColumn(items)
      for (const word of items.filter(item => item.type === 'word')) assert.ok(word.x + word.width <= columnRight + 1e-6, 'pick box overflow')
    }
  }
  const kept = layoutCopybook(recipeWith(createCopybookBlock('l', { text: cjk, layout: 'cloze', size: 'large' })))
  assert.equal(kept.pages.flatMap(page => page.items).filter(item => item.type === 'hand').map(item => item.text).join(''), cjk)
}

// 限时 word count per sitting: 周一, 周二, 周一 again are three sessions.
{
  const day = (id, value) => createCopybookBlock(id, { text: 'one two three', layout: 'write', day: value })
  const layout = layoutCopybook({ ...recipeWith(day('a', 1), day('b', 2), day('c', 1)), paper: { week: true, timer: { minutes: 5 } } })
  assert.deepEqual(layout.pages.map(page => page.timer?.words), [3, 3, 3])
}

// 好句逐句练: per chosen sentence 范字 rows (dark), optional 描 rows, as many
// blank rows, a number in the margin; long sentences break at sense groups.
{
  const measure = text => text.length
  assert.deepEqual(wrapSenseGroups('Since you taught us so much, we would be honoured if you could join us', 42, measure),
    ['Since you taught us so much,', 'we would be honoured if you could join us'])
  for (const steps of ['model', 'modelTrace']) {
    const layout = layoutCopybook(recipeWith(createCopybookBlock('s', { text: essay, layout: 'sentences', picks: [1], steps })))
    const items = layout.pages.flatMap(page => page.items)
    const rows = items.filter(item => item.type === 'rule').length
    const model = items.filter(item => item.type === 'hand' && item.ink === 'dark').length
    const trace = items.filter(item => item.type === 'hand' && item.ink === 'grey').length
    assert.ok(model >= 2)
    assert.equal(trace, steps === 'modelTrace' ? model : 0)
    assert.equal(rows, model * (steps === 'modelTrace' ? 3 : 2))
    assert.deepEqual(items.filter(item => item.role === 'number').map(item => item.text), ['1'])
    assertInColumn(items)
  }
  const all = layoutCopybook(recipeWith(createCopybookBlock('s', { text: essay, layout: 'sentences' })))
  assert.equal(all.pages.flatMap(page => page.items).filter(item => item.role === 'number').length, copybookSentences(essay).length)
}

// 渐隐: 全描, then every other word in the lighter ink with the others left
// as faint gaps at exactly their place in the first pass, then blank rows.
{
  const sentence = 'The quick brown fox jumps over the lazy dog.'
  const layout = layoutCopybook(recipeWith(createCopybookBlock('f', { text: sentence, layout: 'fade', ink: 'red' })))
  const items = layout.pages[0].items
  assert.equal(items.filter(item => item.type === 'rule').length, 3)
  const full = items.find(item => item.ink === 'red')
  const faint = items.filter(item => item.ink === 'redFaint')
  assert.deepEqual(faint.map(item => item.text), ['The', 'brown', 'jumps', 'the', 'dog.'])
  const holes = items.filter(item => item.type === 'gap')
  assert.ok(holes.every(hole => hole.tone === 'faint'))
  assert.equal(holes.length, 4)
  // Same x as in the full line: "The quick" → "brown" starts where it did.
  const size = full.size
  const xOf = word => full.x + textWidthEm(sentence.slice(0, sentence.indexOf(word)), 'hand') * size
  for (const item of faint.slice(1)) assert.ok(Math.abs(item.x - xOf(item.text.replace(/\.$/u, ''))) < 1e-9, item.text)
  assert.ok(Math.abs(holes[0].x - xOf('quick')) < 1e-9)
}

// 限时抄写: the first page of a session gets the strip and body starts below
// it; 抄写 and 临摹 lines carry running word counts in the right margin.
{
  const layout = layoutCopybook({
    ...recipeWith(createCopybookBlock('w', { text: essay, layout: 'write' }), createCopybookBlock('k', { text: 'Never give up.', layout: 'copy' })),
    paper: { timer: { minutes: 15 } },
  })
  assert.deepEqual(layout.pages[0].timer, { minutes: 15, words: copybookWords(essay).length + 3 })
  const ticks = layout.pages[0].items.filter(item => item.role === 'tick').map(item => Number(item.text))
  // Ticks run through the whole session (写到这里的词数), not per block.
  assert.equal(ticks.at(-2), copybookWords(essay).length)
  assert.equal(ticks.at(-1), copybookWords(essay).length + 3)
  assert.ok(ticks.every((tick, at) => tick > 0 && (at === 0 || tick > ticks[at - 1])))
  assert.ok(Math.min(...layout.pages[0].items.map(item => item.y)) >= COPYBOOK_PAGE.bodyTop + COPYBOOK_PAGE.timerStrip - 0.01)
  const html = renderCopybookPagesHtml(layout)
  assert.ok(html.includes('限时 15 分钟') && html.includes('data-copybook-timer'))
  const untimed = layoutCopybook(recipeWith(createCopybookBlock('w', { text: essay, layout: 'write' })))
  assert.ok(!untimed.pages[0].items.some(item => item.role === 'tick'))
}

// 一周练字册: each day starts a page, its header names the day; a block
// without a day stays with the day before.
{
  const day = (id, value) => createCopybookBlock(id, { text: 'Practice makes perfect.', layout: 'trace', day: value })
  const layout = layoutCopybook({ ...recipeWith(day('a', 1), day('b', null), day('c', 3), day('d', 5)), paper: { week: true } })
  assert.deepEqual(layout.pages.map(page => page.day), [1, 3, 5])
  assert.deepEqual(layout.pages.map(page => page.blocks.map(extent => extent.blockId)), [['a', 'b'], ['c'], ['d']])
  assert.ok(renderCopybookPagesHtml(layout).includes('周三'))
  const sheet = layoutCopybook(recipeWith(day('a', 1), day('c', 3)))
  assert.equal(sheet.pageCount, 1)
}

// A3 对折: pages pad to a multiple of 4 and pair for saddle stitching.
{
  assert.deepEqual(bookletSides(5), { total: 8, sides: [[8, 1], [2, 7], [6, 3], [4, 5]] })
  assert.deepEqual(bookletSides(1).sides, [[4, 1], [2, 3]])
  for (let n = 1; n <= 13; n += 1) {
    const { total, sides } = bookletSides(n)
    assert.equal(total % 4, 0)
    assert.deepEqual(sides.flat().sort((x, y) => x - y), Array.from({ length: total }, (_, i) => i + 1))
    sides.forEach(([left, right]) => assert.equal(left + right, total + 1))
  }
  const recipe = { ...recipeWith(...[1, 2, 3, 4, 5].map(d => createCopybookBlock(`d${d}`, { text: essay, layout: 'trace', day: d }))), paper: { week: true, fold: 'a3' } }
  const layout = layoutCopybook(recipe)
  assert.equal(layout.pageCount, 5)
  assert.equal(layout.printPageCount, 8)
  const doc = renderCopybookDocumentHtml(recipe, { students: [{ id: 's1', displayName: 'A' }, { id: 's2', displayName: 'B' }] })
  assert.ok(doc.includes('@page { size: A3 landscape; margin: 0; }'))
  assert.equal(doc.match(/class="workshop-print-page/gu).length, 16)
  assert.equal(doc.match(/class="cb-a3"/gu).length, 8)
  assert.equal(doc.match(/data-copybook-blank/gu).length, 6)
  // The server checks the printed page count, blank pages included.
  assert.deepEqual(planCopybookPdf({ layout, students: [{}, {}] }), { pagesPerCopy: 8, copies: 2, totalPages: 16 })
  assert.equal(planCopybookPdf({ layout: layoutCopybook(recipeWith(createCopybookBlock('x', { text: 'hi' }))), students: [] }).pagesPerCopy, 1)
}

console.log('verify-copybook-layout: ok')
