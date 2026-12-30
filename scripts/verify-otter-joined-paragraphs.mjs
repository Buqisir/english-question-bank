#!/usr/bin/env node
// 合段和切句（BUB-603，契约 §3.1）：卷面合成一段的几截按一块进索引；重建时判过的义项、误配标记按块内位置换过去，
// 一处不丢、一处不错；拆回去也换得回来；没变的卷不动。读的一侧：点词在新旧两种库上给同样的词条和义项，
// 旧链接（按截的编号、按旧切句的句序）和生词本的锚点还落在原来的词上；换过位置的改挂批次不能再撤。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { openOtterIndex } from '../server/paper-dictionary/otterIndex.mjs'
import { buildPaperIndex, createIndexMatcher, indexPaper, paperIndexMeta, transcriptBlocks } from '../server/paper-dictionary/otterIndexer.mjs'
import { joinPrintedParagraphs } from '../server/paper-dictionary/otterPublications.mjs'
import { collocations } from '../server/paper-dictionary/otterInsights.mjs'
import { buildPaperVocabulary } from '../server/paper-dictionary/paperVocabulary.mjs'
import { createSenseMoveUndoPlanner } from '../server/paper-dictionary/senseMoves.mjs'
import { matchSideRows, selectionSpans, spanArgs } from '../server/paper-dictionary/sideLookup.mjs'
import { hashPhraseBlock } from '../shared/paper-dictionary/phraseOccurrence.mjs'
import { classifyCompleteEnglishWord } from '../shared/paper-dictionary/wordToken.mjs'
import { INDEX_SENTENCE_RULE, indexSentences, sentencesByRule } from '../shared/paper-selection/indexSentences.mjs'
import { blockWordLocator, locateFocusWord } from '../shared/paper-selection/indexText.mjs'
import { matchMovedBlocks, placeMover } from '../server/paper-dictionary/placeMoves.mjs'
import { splitSentences } from '../shared/paper-selection/segmentation.mjs'
import { sourcePartsOfInlines } from '../shared/paper-selection/sourceProjection.mjs'
import { anchorFromSelection } from '../shared/vocabulary-notebook/anchor.mjs'

// ---- 切句 ----
{
  const cut = text => indexSentences(text).map(item => item.text.trim())
  const whole = ['Mr. Lee met Dr. Smith.', 'Researchers in the U. S. and China agree.', 'The U.S. Department of Energy paid.',
    'A psychologist, Frank J. Infurna, agrees.', 'B. B. King was born in 1925.', 'It was by J.R.R. Tolkien.', '“What are those?” he asked.',
    'Plus, I’ve got my running\nbuddies.', 'She lives near St. Petersburg.', 'If one (or a few!) doesn’t make it, relax.']
  for (const text of whole) assert.deepEqual(cut(text), [text], text)
  for (const [first, second] of [['Prices rose in the U.S.', 'Their recovery was slow.'], ['It is about 24°C.', 'We ran.'], ['It is common in the U.S.', 'Scientists disagree.'], ['She is a Type B.', 'Type A is loud.'],
    ['It is a trend among Gen Z.', 'Many agree.'], ['I got an A.', 'The professor smiled.'], ['Kyle Field, Texas, U.S.', 'Capacity: 102,512.'],
    ['“Stop!” he said.', '“Why?” she asked.']]) assert.deepEqual(cut(`${first} ${second}`), [first, second], `${first} ${second}`)
  assert.deepEqual(cut('What is the order?\na. One.\nb. Two.').length, splitSentences('What is the order?\na. One.\nb. Two.').length, '步骤编号不并')
  assert.deepEqual(cut('“Out of order. Sorry.” He left.').length, 3, '引号里的几句不并')
  for (const text of [...whole, '', ' \n ']) {
    const pieces = indexSentences(text)
    assert.equal(pieces.map(item => item.text).join(''), text, '首尾相接')
    assert(pieces.every(item => text.slice(item.start, item.end) === item.text))
  }
  // index-2 补上的几类（BUB-761）；「|」是按 index-1 断开的地方，全是卷子里的原句。
  for (const marked of ['假定你是李华，外教Mr. |Smith请你参加。', 'ZooLights: 455 N. |Galvin Pkwy., Phoenix.', 'Location: 1071 Fifth Ave. |Manhattan, NY.', 'OdySea: 9500 E. |Via de Ventura, Scottsdale.', 'Marketing vs. |Science in the Food Industry',
    'CONSERVATION VS. |REWILDING', 'Top Targeted Countries: No. |1 China; No. |2 Turkey.', '“It is more dangerous,” says D. |Jay Smith.', 'On the morning of Aug. |24, Kit left.', 'It opens on Jan. |4-18.',
    '28 Aug. |2024—28 Aug. |2025', 'He drew a curve inside the circle (Fig. |1).', 'Elliot, a Ph. |D. student, agrees.']) {
    const text = marked.replaceAll('|', '')
    assert.deepEqual(cut(text), [text], text)
    assert.deepEqual(sentencesByRule(text, 'index-1').map(item => item.text).join('|'), marked, '旧块还按旧规则切')
  }
  for (const marked of ['It is rich in vitamin D. |Jay likes it.', 'It needs a force of 5 N. |Newton said so.', 'He lives at 12 E. |The road is long.', 'Is it cold? |No. |I like that.', 'Do you agree? |No. |10 Downing Street is old.',
    'He left in Aug. |The shop closed.', 'I live near Main St. |The shop is old.', 'We met on Fifth Ave. |Tom was late.', 'It is at 1071 Fifth Ave. |The museum is free.', 'We chose Plan B. |Tom agreed.']) {
    assert.deepEqual(cut(marked.replaceAll('|', '')), marked.split('|').map(part => part.trim()), marked)
  }
  // 整块原文没变、只换了切句规则：判过的位置换到新的句序。
  const text = 'Come on Aug. 24, Kit. We left.'
  const block = { locator: 'block:x', text }
  const move = placeMover({ old: { ...block, sentenceRule: 'index-1' }, next: { ...block, sentenceRule: INDEX_SENTENCE_RULE }, from: 0, to: text.length, shift: 0 })
  const kit = { locator: 'block:x', sentence: 2, start: 4, end: 7 }
  assert.deepEqual(move(kit), { locator: 'block:x', sentence: 1, start: text.indexOf('Kit'), end: text.indexOf('Kit') + 3 })
  assert.deepEqual(move({ ...kit, sentence: 3, start: 3, end: 7 }), { ...kit, sentence: 2, start: 3, end: 7 })
  console.log('ok 切句：只并不拆，缩写、引语、折行接回一句，真句界留着')
}

// ---- 一份卷：三截合成一段（第二截里有 Mr.、非 BMP 字符），一段没合，一段只有切句变 ----
const word = (headword, forms = [], kind = 'word') => [`w:${headword.replaceAll(' ', '-')}`, { entryId: `w:${headword.replaceAll(' ', '-')}`,
  kind, headword, variants: [], forms: forms.map(form => ({ form, tags: [] })), lists: ['3000'], pattern: null, version: 1 }]
const entries = new Map([word('town'), word('map', ['maps']), word('coin', ['coins']), word('ring'), word('hat'), word('number'), word('boat'),
  word('a number of', [], 'phrase')])
const match = createIndexMatcher(entries)
const G = 'g:joined'
const PARTS = [['block:x:1', 'The town 😀 has a map. People keep a'], ['block:x:2', 'number of coins there. Mr. Lee lost a ring and'], ['block:x:3', 'a hat. The town is old.']]
const JOINED = PARTS.map(([, text]) => text).join(' ')
const OTHER = 'A boat left the town. It had a map.'
const TITLED = 'Dr. Lee has a map. Mr. Bell has a hat. The boat sank.'
const paperOf = paragraphs => ({ paperId: 'paper-mock-joined', title: '合段 英语', tier: 'mock', year: 2026, versionName: 'v1', publicationDigest: 'sha256:a',
  visibility: 'public', groups: [{ groupId: G, groupType: 'reading', passage: { paragraphs }, questions: [] }] })
const asset = paperOf([...PARTS, ['block:x:7', OTHER], ['block:x:8', TITLED]].map(([paragraphId, text]) => ({ paragraphId, text })))
const inlines = PARTS.flatMap(([id, text], index) => [
  ...(index ? [{ kind: 'text', nodeId: `text:paragraph-join:j${index}:separator`, text: ' ' }] : []), { kind: 'text', nodeId: `text:${id}:0`, text }])
const canonical = [{ identity: { paperId: 'paper-mock-joined', groupId: G }, content: { blocks: [{ kind: 'paragraph', nodeId: 'block:x:1', inlines },
  ...[['block:x:7', OTHER], ['block:x:8', TITLED]].map(([nodeId, text]) => ({ kind: 'paragraph', nodeId, inlines: [{ kind: 'text', nodeId: `text:${nodeId}:0`, text }] }))] } }]
const joinedPaper = { ...asset, publicationDigest: 'sha256:b', groups: joinPrintedParagraphs(asset.groups, canonical) }
assert.deepEqual(joinedPaper.groups[0].passage.paragraphs.map(item => [item.paragraphId, item.text]), [['block:x:1', JOINED], ['block:x:7', OTHER], ['block:x:8', TITLED]])
assert.equal(joinPrintedParagraphs(asset.groups, null)[0], asset.groups[0], '没有合段结果的卷原样返回')

const directory = mkdtempSync(path.join(tmpdir(), 'eqb-otter-joined-'))
try {
  // 旧库：一截一块、splitSentences 的句序。行直接按旧口径写出来，不经过现在的匹配器。
  const index = openOtterIndex({ filePath: path.join(directory, 'otter.sqlite') })
  const db = index.db
  const cp = (text, at) => [...text.slice(0, at)].length
  const oldBlocks = [...PARTS, ['block:x:7', OTHER], ['block:x:8', TITLED]].map(([id, text], ordinal) => ({ blockKey: JSON.stringify([G, 'paragraph', id]), ordinal, groupId: G,
    groupType: 'reading', blockKind: 'paragraph', locator: id, paragraphId: id, text, blockHash: hashPhraseBlock(text) }))
  const forms = { town: 'w:town', map: 'w:map', coins: 'w:coin', ring: 'w:ring', hat: 'w:hat', number: 'w:number', boat: 'w:boat' }
  const oldRows = oldBlocks.flatMap(block => splitSentences(block.text).flatMap((sentence, at) => {
    const lead = sentence.start + sentence.text.length - sentence.text.trimStart().length
    return [...sentence.text.matchAll(/[a-z]+/gu)].filter(([surface]) => forms[surface]).map(found => {
      const from = cp(block.text, sentence.start + found.index) - cp(block.text, lead)
      return { blockKey: block.blockKey, sentence: at + 1, sentenceStart: cp(block.text, lead), start: from, end: from + found[0].length, surface: found[0], entryId: forms[found[0]] }
    })
  }))
  index.replacePaper(paperIndexMeta(asset, 'old'), oldBlocks, oldRows)
  // 每一处判成一个各不相同的义项，后面按义项认是不是还在原来的词上。
  const blockOf = new Map(oldBlocks.map(block => [block.blockKey, block]))
  const judged = oldRows.filter(row => row.surface !== 'boat').map((row, at) => ({ paperId: asset.paperId, blockKey: row.blockKey, sentence: row.sentence, start: row.start,
    end: row.end, entryId: row.entryId, senseId: `${row.entryId}#s${at + 1}`, blockHash: blockOf.get(row.blockKey).blockHash }))
  assert.equal(index.writeSenseAnnotations(judged, { source: 'agent', ruleVersion: 'r1' }).accepted, judged.length)
  const boat = oldRows.filter(row => row.surface === 'boat').map(row => ({ paperId: asset.paperId, blockKey: row.blockKey, sentence: row.sentence, start: row.start, end: row.end,
    entryId: row.entryId, blockHash: blockOf.get(row.blockKey).blockHash }))
  const marked = index.writeSenseMisfits(boat, { action: 'mark', actor: 'owner:u1', reason: 'other', ruleVersion: 'm1' })
  assert.equal(marked.accepted, 2, JSON.stringify(marked))
  const placesIn = file => file.prepare(`SELECT b.text, o.sentence_start + o.start_cp AS at, o.surface, o.sense_id FROM occurrence o JOIN block b ON b.paper_id = o.paper_id
    AND b.block_key = o.block_key WHERE o.sense_id IS NOT NULL ORDER BY o.sense_id`).all().map(row => {
    // 整段里第几个字：旧块按截的起点加上去。
    const part = PARTS.findIndex(([, text]) => text === row.text)
    const shift = part > 0 ? cp(JOINED, JOINED.indexOf(PARTS[part][1])) : 0
    return [part >= 0 ? JOINED : row.text, row.at + shift, row.surface, row.sense_id]
  })
  // 以前按没切断的句子判的死行（起止超出现在这一句）：和真有效的那条会撞到同一个新位置，要给它让位。
  const deadStart = TITLED.indexOf('map')
  assert(splitSentences(TITLED)[0].end < deadStart, '样例第一句要在 Dr. 后面被切断')
  db.prepare(`INSERT INTO sense_annotation (paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id, block_hash, sense_id, surface, source, rule_version, annotated_at)
    VALUES (?, ?, 'block:x:8', 1, ?, ?, 'w:map', NULL, 'w:map#dead', 'map', 'legacy', 'r0', '2026-11-01T00:00:00.000Z')`).run(asset.paperId, G, deadStart, deadStart + 3)
  const places = () => placesIn(db)
  const before = places()
  assert.equal(before.length, judged.length)

  const source = { streams: [{ streamId: 's', groupId: G, role: 'passage-body', text: JOINED, leaves: [{ kind: 'paragraph', id: 'block:x:1', start: 0, end: JOINED.length,
    sourceParts: sourcePartsOfInlines(inlines) }] }] }
  const [stream] = source.streams
  const otter = { entryById: id => entries.has(id) ? { ...entries.get(id), senses: [{ senseId: `${id}#s1`, glossZh: '义' }] } : null,
    judgedSense: (id, senseId) => ({ entry: { ...entries.get(id), senses: [] }, sense: { senseId } }) }
  const lookUp = (start, end) => {
    const spans = selectionSpans([{ stream, segment: { start, end } }])
    const answer = index.occurrencesAt(asset.paperId, spanArgs(spans), { viewer: { staff: true } })
    const got = matchSideRows({ spans, answers: answer.spans, word: classifyCompleteEnglishWord(JOINED, start, end), otter })
    return { spans: spans.length, state: answer.spans[0].state, via: answer.spans[0].via ?? null, entryId: got.match?.entry.entryId ?? null, senseId: got.match?.senseId ?? null, hits: got.hits }
  }
  const clicks = [...JOINED.matchAll(/[a-z]+/gu)].filter(([surface]) => forms[surface]).map(found => [found.index, found.index + found[0].length])
  const clicked = () => clicks.map(([start, end]) => { const { via, ...rest } = lookUp(start, end); return { via, rest: { state: rest.state, entryId: rest.entryId, senseId: rest.senseId } } })
  const oldClicks = clicked()
  assert(oldClicks.every(item => item.via === 'parts' && item.rest.state === 'ok' && item.rest.senseId), '旧库：整段对不上，按截查到')

  // ---- 重建 ----
  const write = paper => indexPaper(index, paper, { match, matcherVersion: 'new' })
  const result = write(joinedPaper)
  assert.deepEqual([result.places.annotation > 0, result.places.misfit > 0, result.places.left], [true, true, 0], JSON.stringify(result.places))
  assert.equal(result.places.replaced, 1, '死行让位，记一条日志')
  assert.deepEqual(places(), before, '判过的每一处还在原来的词上')
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sense_annotation').get().n, judged.length)
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM occurrence WHERE entry_id = 'w:boat'").get().n, 0, '误配标记也跟着走，那一行没有回来')
  const block = db.prepare("SELECT * FROM block WHERE locator = 'block:x:1'").get()
  assert.deepEqual([block.text, block.block_hash, JSON.parse(block.parts_json).map(part => [...JOINED].slice(part.start, part.end).join(''))],
    [JOINED, hashPhraseBlock(JOINED), PARTS.map(([, text]) => text)])
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM block WHERE locator IN ('block:x:2', 'block:x:3')").get().n, 0)
  assert.equal(db.prepare("SELECT parts_json FROM block WHERE locator = 'block:x:7'").get().parts_json, null, '没合段的块不带各截')
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM place_move_log WHERE old_locator = 'block:x:7'").get().n, 0, '没变的块不写日志')
  assert(db.prepare("SELECT COUNT(*) AS n FROM occurrence WHERE entry_id = 'w:a-number-of'").get().n === 1, '跨断点的短语找到了')

  const newClicks = clicked()
  assert(newClicks.every(item => item.via === null), '新库：整段一次查到')
  assert.deepEqual(newClicks.map(item => item.rest), oldClicks.map(item => item.rest), '新旧两种库点同一处，词条和义项一样')
  const phrase = lookUp(JOINED.indexOf('a number of'), JOINED.indexOf('a number of') + 'a number of'.length)
  assert.deepEqual([phrase.spans, phrase.hits.map(hit => [hit.entry.entryId, hit.exact])], [1, [['w:a-number-of', true]]], '跨断点划选短语算一字不差')

  // ---- 旧链接、生词本 ----
  const shown = target => { const found = locateFocusWord(source, target); return found && [found.start, JOINED.slice(found.start, found.end)] }
  for (const row of oldRows.filter(item => PARTS.some(([id]) => item.blockKey.includes(id)))) {
    const [, , id] = JSON.parse(row.blockKey)
    const at = PARTS.findIndex(part => part[0] === id)
    const text = PARTS[at][1]
    const wanted = JOINED.indexOf(text) + [...text].slice(0, row.sentenceStart + row.start).join('').length
    assert.deepEqual(shown({ paragraphId: id, sentence: row.sentence, start: row.start, end: row.end, word: row.surface }), [wanted, row.surface], `旧链接 ${id} ${row.surface}`)
  }
  for (const row of db.prepare("SELECT sentence, start_cp, end_cp, surface, sentence_start FROM occurrence WHERE block_key = ? ").all(JSON.stringify([G, 'paragraph', 'block:x:1']))) {
    const wanted = [...JOINED].slice(0, row.sentence_start + row.start_cp).join('').length
    assert.deepEqual(shown({ paragraphId: 'block:x:1', sentence: row.sentence, start: row.start_cp, end: row.end_cp, word: row.surface }), [wanted, row.surface], `新链接 ${row.surface}`)
  }
  for (const [start, end] of clicks) {
    const { anchor } = anchorFromSelection(stream, start, end)
    assert.equal(anchor.blockHash, block.block_hash, '生词本的锚点本来就按整段存')
    assert.deepEqual(locateFocusWord(source, { paragraphId: anchor.blockId, sentence: anchor.sentence, start: anchor.start, end: anchor.end }, 'page'), { streamId: 's', start, end })
  }
  const locate = blockWordLocator(source)
  assert.deepEqual([locate({ paragraphId: 'block:x:1', word: 'town', nth: 1 })?.start, locate({ paragraphId: 'block:x:3', word: 'town', nth: 0 })?.start],
    [JOINED.lastIndexOf('town'), JOINED.lastIndexOf('town')], '整段里第二个 town，就是第三截里的第一个')

  // ---- 再建一次不动；拆回去也对 ----
  const moves = () => db.prepare('SELECT COUNT(*) AS n FROM place_move_log').get().n
  const logged = moves()
  assert.equal(write(joinedPaper).places, undefined)
  assert.equal(moves(), logged, '没变的卷重建不写日志')
  const split = write(asset)
  assert.equal(split.places.left, 0)
  assert.deepEqual(places(), before, '返修又拆开：判过的回到各截')
  // 字也改了的那一截：没改到的词照样跟着走，紧挨着改动的（coins there → here）和正好在接缝上的（number）留在原处重判（textMoves.mjs）。
  const edited = structuredClone(asset)
  edited.groups[0].passage.paragraphs[1].text = 'number of coins here. Mr. Lee lost a ring and'
  const editedJoined = { ...edited, groups: joinPrintedParagraphs(edited.groups, canonical) }
  write(editedJoined)
  const kept = places().map(row => row[3])
  const inSecond = oldRows.filter(row => row.surface !== 'boat').flatMap((row, at) => ['coins', 'number'].includes(row.surface) ? [judged[at].senseId] : [])
  assert.deepEqual(kept.sort(), judged.map(row => row.senseId).filter(id => !inSecond.includes(id)).sort(), '紧挨着改动和接缝的两处要重判，别的不受影响')

  // ---- 换过位置以后，以前的改挂批次撤不了 ----
  db.prepare(`INSERT INTO sense_misfit_log (at, action, paper_id, group_id, locator, sentence, start_cp, end_cp, entry_id, block_hash, actor, reason, rule_version, detail)
    VALUES ('2026-12-01T00:00:00.000Z', 'move', ?, ?, 'block:x:8', 1, 0, 3, 'w:map', ?, 'owner:u1', NULL, 'moves-t', ?)`)
    .run(asset.paperId, G, hashPhraseBlock(TITLED), JSON.stringify({ blockKey: JSON.stringify([G, 'paragraph', 'block:x:8']), rematch: true, occurrence: null,
      ops: [{ op: 'delete', row: { paperId: asset.paperId, groupId: G, locator: 'block:x:8', sentence: 1, start: 0, end: 3, entryId: 'w:map', senseId: 'w:map#s1' } }] }))
  const undo = createSenseMoveUndoPlanner(db, { ruleVersion: 'moves-t', senseExists: () => true }).plan(asset.paperId)
  assert.deepEqual([undo.items.length, undo.rejected.map(item => item.reason)], [0, ['placesMoved']], '哈希没变、只换了切句的块也拒收')
  index.close()

  // ---- 旧块先没了再重建：建失败后重试、撤下再发、存旧块之前就没了的 ----
  for (const [name, drop] of [
    ['建失败后重试', next => { next.markPaperFailed(paperIndexMeta(asset, 'new'), new Error('disk')); next.markPaperFailed(paperIndexMeta(asset, 'new'), new Error('disk')) }],
    ['撤下再发', next => next.removePaper(asset.paperId)],
    ['上线前就撤下的', next => { next.removePaper(asset.paperId); next.db.exec('DELETE FROM retired_block') }],
  ]) {
    const next = openOtterIndex({ filePath: path.join(directory, `${name}.sqlite`) })
    next.replacePaper(paperIndexMeta(asset, 'old'), oldBlocks, oldRows)
    assert.equal(next.writeSenseAnnotations(judged, { source: 'agent', ruleVersion: 'r1' }).accepted, judged.length)
    assert.equal(next.writeSenseMisfits(boat, { action: 'mark', actor: 'owner:u1', reason: 'other', ruleVersion: 'm1' }).accepted, 2)
    drop(next)
    assert.equal(next.db.prepare('SELECT COUNT(*) AS n FROM block').get().n, 0)
    const built = indexPaper(next, joinedPaper, { match, matcherVersion: 'new' })
    assert.equal(built.places.left, 0, name)
    assert.deepEqual(placesIn(next.db), before, `${name}：判过的每一处还在原来的词上`)
    assert.equal(next.db.prepare("SELECT COUNT(*) AS n FROM occurrence WHERE entry_id = 'w:boat'").get().n, 0, `${name}：误配标记也跟着走`)
    assert(next.db.prepare("SELECT 1 FROM place_move_log WHERE kind = 'block' AND old_locator = 'block:x:8'").get(), `${name}：记了换位置，以前的改挂批次撤不了`)
    assert.equal(next.db.prepare('SELECT COUNT(*) AS n FROM retired_block').get().n, 0, '建成就清掉')
    next.close()
  }

  // ---- 还没重建的卷，例句按旧切句取 ----
  {
    const next = openOtterIndex({ filePath: path.join(directory, 'examples.sqlite') })
    next.syncEntries(entries)
    const text = 'Mr. Bell came. He lost a town map. Then he left.'
    const at = splitSentences(text).findIndex(item => item.text.includes('map'))
    const { start, text: sentence } = splitSentences(text)[at]
    const block = { ...oldBlocks[0], text, blockHash: hashPhraseBlock(text) }
    next.replacePaper(paperIndexMeta(asset, 'old'), [block], ['map', 'town'].map(surface => ({ blockKey: block.blockKey, sentence: at + 1, sentenceStart: start,
      start: sentence.indexOf(surface), end: sentence.indexOf(surface) + surface.length, surface, entryId: `w:${surface}` })))
    next.setMeta('index_enabled', '1')
    const wanted = 'He lost a town map.'
    const found = collocations(next, 'w:map', { viewer: { staff: true }, minPairs: 1, minArticles: 1, minScore: -100, minFormShare: 0 })
    const shownTexts = [...found.before, ...found.after].flatMap(item => item.examples.map(example => example.text))
    assert(shownTexts.length && shownTexts.every(item => item === wanted), JSON.stringify(shownTexts))
    const occurrences = next.listPaperOccurrences(asset.paperId, { viewer: { staff: true } })
    const vocabulary = JSON.stringify(buildPaperVocabulary({ occurrences, isOffSyllabus: () => true, paperId: asset.paperId, entryById: id => ({ entryId: id, kind: 'word', headword: id.slice(2),
      forms: [], lists: [], senses: [{ senseId: `${id}#s1`, glossZh: '义' }] }) }))
    assert(vocabulary.includes(wanted) && !vocabulary.includes('Then he left.'), vocabulary.slice(0, 400))
    console.log(`ok 还没重建的卷：搭配例句 ${shownTexts.length} 条、本卷词汇的例句都是原来那一句`)
    next.close()
  }
  console.log('ok 合段：判过的一处不丢，新旧库点词一样，旧链接和生词本还对，拆得回去，改挂批次换过位置后不能撤')
} finally { rmSync(directory, { recursive: true, force: true }) }

// ---- 听力原文几句合回一句（BUB-751）：沿用首句定位，前半、后半和只剩一个词的半句都跟过去 ----
{
  const directory = mkdtempSync(path.join(tmpdir(), 'eqb-otter-cut-lines-'))
  try {
    const index = openOtterIndex({ filePath: path.join(directory, 'otter.sqlite') })
    const group = 'g:listening'
    const paper = { ...paperOf([]), paperId: 'paper-mock-cut-lines' }
    const blocksOf = lines => lines.map(([id, text], ordinal) => ({ blockKey: JSON.stringify([group, 'transcript', id]), ordinal, groupId: group, groupType: 'listening',
      blockKind: 'transcript', locator: id, paragraphId: id, text, blockHash: hashPhraseBlock(text), sentenceRule: INDEX_SENTENCE_RULE }))
    // 每个词一行，词条编号就是这个词；句序按现在的切法。
    const rowsOf = blocks => blocks.flatMap(block => indexSentences(block.text).flatMap((sentence, at) => {
      const lead = sentence.text.length - sentence.text.trimStart().length
      return [...sentence.text.matchAll(/[A-Za-z]+/gu)].map(found => ({ blockKey: block.blockKey, sentence: at + 1, sentenceStart: sentence.start + lead,
        start: found.index - lead, end: found.index - lead + found[0].length, surface: found[0], entryId: `w:${found[0].toLowerCase()}` }))
    }))
    const cut = [['listening:t:1', 'I can take Bus No.'], ['listening:t:2', '5 and get there in 15 minutes.'], ['listening:t:3', 'Written by J.'], ['listening:t:4', 'K.'], ['listening:t:5', 'Simmons.'], ['listening:t:6', 'I can take Bus No.'], ['listening:t:7', 'Nine will do.']]
    const whole = [['listening:t:1', `${cut[0][1]} ${cut[1][1]}`], ['listening:t:3', 'Written by J. K. Simmons.'], ['listening:t:6', cut[5][1]], ['listening:t:7', cut[6][1]]]
    const old = blocksOf(cut)
    const oldRows = rowsOf(old)
    index.replacePaper(paperIndexMeta(paper, 'old'), old, oldRows)
    const hashOf = new Map(old.map(block => [block.blockKey, block.blockHash]))
    const judged = oldRows.map((row, at) => ({ paperId: paper.paperId, blockKey: row.blockKey, sentence: row.sentence, start: row.start, end: row.end, entryId: row.entryId,
      senseId: `${row.entryId}#s${at + 1}`, blockHash: hashOf.get(row.blockKey) }))
    assert.equal(index.writeSenseAnnotations(judged, { source: 'agent', ruleVersion: 'r1' }).accepted, judged.length)
    const senses = () => index.db.prepare(`SELECT o.surface, o.sense_id FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
      WHERE o.sense_id IS NOT NULL ORDER BY b.ordinal, o.sentence_start + o.start_cp`).all().map(row => `${row.surface} ${row.sense_id}`)
    const before = senses()
    assert.equal(before.length, judged.length)
    const now = blocksOf(whole)
    index.replacePaper(paperIndexMeta({ ...paper, publicationDigest: 'sha256:b' }, 'new'), now, rowsOf(now))
    assert.deepEqual(senses(), before, '合回一句以后，每个词的判义还在原来的词上')
    assert.equal(index.db.prepare("SELECT COUNT(*) AS n FROM place_move_log WHERE kind LIKE 'annotation-%'").get().n, 0, '一处都没有留下')
    index.close()
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
  console.log('ok 听力原文合回一句：前后半句的判义都跟过去')
}

// ---- 录音稿挂到了「短文改错」下（BUB-779）：改错也有 1–10 题。挂回听力，判义、误配、专名标记跟过去；别的块不许跨题组 ----
{
  const directory = mkdtempSync(path.join(tmpdir(), 'eqb-otter-wrong-group-'))
  try {
    const LISTENING = 'group:p:listening.long-form'
    const EDITS = 'group:p:writing-short-error-correction'
    const numbers = [1, 2, 3]
    const lines = ['The town map is old. Mr. Lee has a ring.', 'A boat left the town.', 'I lost a hat.']
    const paper = { ...paperOf([]), paperId: 'paper-gaokao-wrong-group', groups: [
      { groupId: LISTENING, groupType: 'listening', questions: numbers.map(number => ({ questionId: `question:listening:${number}`, number })) },
      { groupId: EDITS, groupType: 'writing', questions: numbers.map(number => ({ questionId: `question:edits:${number}`, questionNo: number })) },
    ], listeningAnalysis: { materials: Object.fromEntries(lines.map((en, at) => [`text-${at + 1}`, { questionIds: [`question:listening:${at + 1}`], sentences: [{ id: `text-${at + 1}:1`, en }] }])) } }
    assert.deepEqual(transcriptBlocks(paper).map(block => block.groupId), lines.map(() => LISTENING), '改错的题号不抢听力的')
    assert.deepEqual(transcriptBlocks({ ...paper, groups: paper.groups.toReversed() }).map(block => block.groupId), lines.map(() => LISTENING), '题组谁先谁后都一样')

    const index = openOtterIndex({ filePath: path.join(directory, 'otter.sqlite') })
    const { db } = index
    const now = buildPaperIndex(paper, { match })
    // 旧库：同样的块和行，录音稿全挂在改错下。
    const toEdits = blockKey => JSON.stringify([EDITS, ...JSON.parse(blockKey).slice(1)])
    const isTranscript = block => block.blockKind === 'transcript'
    const wrong = now.blocks.map(block => isTranscript(block) ? { ...block, groupId: EDITS, groupType: 'errorCorrection', blockKey: toEdits(block.blockKey) } : block)
    const rows = now.rows.map(row => ({ ...row, blockKey: toEdits(row.blockKey) }))
    index.replacePaper(paperIndexMeta(paper, 'old'), wrong, rows)
    const hashOf = new Map(wrong.map(block => [block.blockKey, block.blockHash]))
    const place = row => ({ paperId: paper.paperId, blockKey: row.blockKey, sentence: row.sentence, start: row.start, end: row.end, entryId: row.entryId, blockHash: hashOf.get(row.blockKey) })
    const judged = rows.filter(row => row.surface !== 'boat').map((row, at) => ({ ...place(row), senseId: `${row.entryId}#s${at + 1}` }))
    assert(judged.length >= 5)
    assert.equal(index.writeSenseAnnotations(judged, { source: 'agent', ruleVersion: 'r1' }).accepted, judged.length)
    assert.equal(index.writeSenseMisfits(rows.filter(row => row.surface === 'boat').map(place), { action: 'mark', actor: 'owner:u1', reason: 'other', ruleVersion: 'm1' }).accepted, 1)
    const first = wrong.find(isTranscript)
    db.prepare(`INSERT INTO name_mark (paper_id, group_id, locator, sentence, start_cp, end_cp, surface, block_hash, kind, actor, rule_version, marked_at)
      VALUES (?, ?, ?, 2, 4, 7, 'Lee', ?, 'person', 'agent', 'n1', '2026-12-01T00:00:00.000Z')`).run(paper.paperId, EDITS, first.locator, first.blockHash)
    const senses = () => db.prepare(`SELECT o.surface, o.sense_id, b.locator FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key
      WHERE o.sense_id IS NOT NULL ORDER BY o.sense_id`).all().map(row => Object.values(row).join(' '))
    const before = senses()
    assert.equal(before.length, judged.length)

    const built = indexPaper(index, paper, { match, matcherVersion: 'new' })
    assert.deepEqual([built.places.annotation, built.places.misfit, built.places.name, built.places.left, built.places.replaced], [judged.length, 1, 1, 0, 0], JSON.stringify(built.places))
    assert.deepEqual(senses(), before, '每个词的判义还在原来的词上')
    for (const table of ['sense_annotation', 'sense_misfit', 'name_mark', 'occurrence', 'block']) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE group_id = ?`).get(EDITS).n, 0, `${table}：没有一行留在改错下`)
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM occurrence WHERE entry_id = 'w:boat'").get().n, 0, '误配标记也跟着走')
    const logged = db.prepare('SELECT DISTINCT group_id, new_group_id FROM place_move_log').all().map(row => ({ ...row }))
    assert.deepEqual(logged, [{ group_id: EDITS, new_group_id: LISTENING }], '日志记下换到了哪个题组')
    index.close()

    // 反例：只有录音稿、只有原文没变、只有一处对得上，才跨题组。
    const block = (groupId, kind, locator, text) => ({ blockKey: JSON.stringify([groupId, kind, locator]), groupId, locator, text, parts: null, sentenceRule: INDEX_SENTENCE_RULE })
    const crossed = (old, ...next) => matchMovedBlocks([old], next).length
    const said = block(EDITS, 'transcript', 'listening:t:1', 'The town map is old.')
    assert.equal(crossed(said, block(LISTENING, 'transcript', 'listening:t:1', said.text)), 1)
    assert.equal(crossed(said, block(LISTENING, 'transcript', 'listening:t:1', 'The town map is new.')), 0, '改过字的不跨')
    assert.equal(crossed(said, block(LISTENING, 'transcript', 'listening:t:2', said.text)), 0, '别的句不跨')
    assert.equal(crossed(said, block(LISTENING, 'transcript', 'listening:t:1', said.text), block('g:other', 'transcript', 'listening:t:1', said.text)), 0, '两处都像就不跨')
    for (const [kind, locator] of [['paragraph', 'block:x:1'], ['stem', 'question:listening:1'], ['option', 'question:listening:1#option=A'], ['bank', 'option-bank:A']]) {
      assert.equal(crossed(block(EDITS, kind, locator, said.text), block(LISTENING, kind, locator, said.text)), 0, `${kind} 不跨题组`)
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
  console.log('ok 录音稿从短文改错挂回听力：判义、误配、专名标记都跟过去，别的块不跨题组')
}
