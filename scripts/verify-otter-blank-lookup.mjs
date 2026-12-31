// 卷面带空的段落（完形、七选五、语法填空）和词典底座对得上（BUB-585）。
// 底座一律用真实索引器从发布的卷里取文字来建，不拿卷面文字代替：两边对空的写法不同（「60(reveal)」和「__60__ (reveal)」），
// 拿卷面文字建底座，这类对不上永远测不出来。卷：ticket-32 数据仓里的 28 份真题。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { createCanonicalConsumerRuntime } from '../server/paper-canonical/consumerRuntime.mjs'
import { withPublicationReader } from '../server/paper-canonical/visibility.mjs'
import { openOtterIndex } from '../server/paper-dictionary/otterIndex.mjs'
import { createIndexMatcher, indexPaper, matcherVersionFor, readMatchEntries } from '../server/paper-dictionary/otterIndexer.mjs'
import { listCurrentPublications, loadPaperForIndex } from '../server/paper-dictionary/otterPublications.mjs'
import { leafLocator } from '../server/paper-dictionary/otter.mjs'
import { matchSideRows, selectionSpans, spanArgs } from '../server/paper-dictionary/sideLookup.mjs'
import { hashPhraseBlock } from '../shared/paper-dictionary/phraseOccurrence.mjs'
import { classifyCompleteEnglishWord } from '../shared/paper-dictionary/wordToken.mjs'
import { alignIndexText, indexRangeOf, leafPieces, locateBlockWord, locateFocusWord, wordOrdinal } from '../shared/paper-selection/indexText.mjs'
import { consumptionTexts, reportTexts } from '../server/paper-dictionary/vocabGaps.mjs'
import { passageTextSha, reportFamilyOf } from '../server/paper-dictionary/vocabReport.mjs'
import { buildSelectionSourceFromConsumption, streamsFromProjectedGroup } from '../shared/paper-selection/sourceProjection.mjs'
import { anchorFromSelection, pagePlaces } from '../shared/vocabulary-notebook/anchor.mjs'
import { DEFAULT_FULL_SEED_STORE, seedFullCanonicalStore } from './lib/canonicalFullSeed.mjs'
import { heldBy } from './lib/threadHeld.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const temp = mkdtempSync(path.join(tmpdir(), 'eqb-otter-blank-'))
const bank = path.join(temp, 'bank.sqlite')
const assets = path.join(temp, 'assets')
const FAMILY = /(cloze|grammar|seven)/u
// 正式内容改正过原文错字的段落，底座还是旧字：按规矩算 stale，等底座吃到改正后的文字。
const REPAIRED = new Set(['para-2026-i-reading-c-2']) // 「一a major factor」改成「—a major factor」
const codePoints = (text, at) => [...text.slice(0, at)].length

try {
  seedFullCanonicalStore({ repositoryRoot: root, storeDir: DEFAULT_FULL_SEED_STORE, bankDbPath: bank, paperAssetsDir: assets })
  const openDatabase = () => new DatabaseSync(bank, { readOnly: true })
  const entries = readMatchEntries(root)
  const match = createIndexMatcher(entries)
  const matcherVersion = matcherVersionFor(entries)
  const index = openOtterIndex({ filePath: path.join(temp, 'otter.sqlite') })
  index.syncEntries(entries)
  const actor = { session: { role: 'owner', accountKind: 'human' } }
  let consumption
  const pageOf = paperId => withPublicationReader(actor, openDatabase, { setHeader() {} }, () => {
    const db = openDatabase()
    try {
      consumption = createCanonicalConsumerRuntime({ rootDir: assets, db }).load({ paperId, consumerId: 'screen' })
      return buildSelectionSourceFromConsumption(consumption)
    } finally { db.close() }
  })
  const otter = { entryById: id => ({ entryId: id, kind: entries.get(id).kind, senses: [{ senseId: 's', glossZh: '' }] }) } // 匹配器读的词条不带义项，这里只看词条

  const seen = { papers: 0, reports: 0, reworded: [], slowestChangedMs: 0, cloze: 0, grammar: 0, seven: 0, other: 0, glossed: 0, words: 0, phrases: 0, spots: 0 }
  // 没有空的块（阅读、题干、选项……）：哈希一样，或者只差中文注释的括号；每个词仍换到同一个词。
  function checkPlain(paperId, blocks, stream, leaf, piece) {
    const locator = leaf.sourceParts?.length ? piece.id : leafLocator(leaf)
    const block = blocks.find(item => item.groupId === stream.groupId && item.locator === locator)
    if (!block) return // 导语、说明这类不进底座
    seen.other += 1
    if (hashPhraseBlock(piece.text) !== block.blockHash) seen.glossed += 1
    const aligned = alignIndexText(piece, block.text)
    if (REPAIRED.has(locator)) { assert.equal(aligned, null, `${locator} 已经对得上，从名单里去掉`); return }
    assert(aligned, `${paperId} ${locator} 对不上\n卷面 ${piece.text}\n底座 ${block.text}`)
    for (const found of piece.text.matchAll(/[A-Za-z]+/gu)) {
      const there = aligned.toIndex(found.index, found.index + found[0].length)
      assert.equal(there && block.text.slice(...there), found[0], `${paperId} ${locator} ${found[0]}`)
    }
  }

  // 词汇报告给的是「这一块里第几个这样写的词」：正文里每个单词都要画在原词上，带空、带中文注释、折行合段的块都一样（BUB-634）。
  function checkSpots(paperId, blocks, rows, source, stream, leaf, piece) {
    if (leaf.kind !== 'paragraph') return
    const block = blocks.find(item => item.blockKind === 'paragraph' && item.groupId === stream.groupId && item.paragraphId === piece.id)
    const aligned = block && alignIndexText(piece, block.text)
    if (!aligned) return // 上面已经查过对不上的
    const points = [...block.text]
    for (const row of rows.filter(item => item.blockKey === block.blockKey && entries.get(item.entryId).kind === 'word')) {
      const start = points.slice(0, row.sentenceStart + row.start).join('').length
      const shown = locateBlockWord(source, { paragraphId: piece.id, word: row.surface, nth: wordOrdinal(block.text, row.surface, start) })
      assert.deepEqual(shown && [shown.streamId, shown.start - piece.start, shown.end - piece.start],
        [stream.streamId, ...aligned.toPage(start, start + row.surface.length)], `${paperId} ${piece.id} ${row.surface} 标错了地方\n卷面 ${piece.text}\n底座 ${block.text}`)
      seen.spots += 1
    }
  }

  for (const ref of listCurrentPublications(openDatabase)) {
    const paper = await loadPaperForIndex({ openDatabase, paperAssetsDir: assets }, ref)
    if (!paper) continue // 这份卷不在目录里，生产上也不进底座
    seen.papers += 1
    indexPaper(index, paper, { match, matcherVersion, recompute: false })
    const { blocks, rows } = index.listPaperOccurrences(ref.paper_id, { viewer: { staff: true } })
    const source = await pageOf(ref.paper_id)
    // 词汇报告（BUB-634）：完工单从卷面数据取每篇正文，判断表按底座的正文判，两边指纹要一样，不然没改过的篇也报「字变了」。
    // 这批旧样卷的篇编号是 group-2022-i-reading-a，按篇名认。
    const familyOf = groupId => reportFamilyOf(/(?:reading-[a-d]|seven-choices|cloze|grammar-fill|writing-continuation)$/u.exec(groupId)?.[0] ?? '')
    const [onPage, inIndex] = [consumptionTexts(consumption, familyOf), reportTexts(paper, familyOf)]
    assert.deepEqual(Object.keys(onPage).sort(), Object.keys(inIndex).sort(), `${ref.paper_id} 的篇`)
    for (const [family, written] of Object.entries(inIndex)) {
      seen.reports += 1
      // 这批旧样卷的底座没收续写的两句段首（线上都收了）。
      if (family !== 'writing-continuation' && passageTextSha(onPage[family]) !== passageTextSha(written)) seen.reworded.push(`${ref.paper_id}:${family}`)
    }
    for (const stream of source.streams) {
      if (!stream.groupId) continue
      const family = FAMILY.exec(stream.groupId)?.[1]
      for (const leaf of stream.leaves) for (const piece of leafPieces(stream.text, leaf)) {
        checkSpots(ref.paper_id, blocks, rows, source, stream, leaf, piece)
        if (!piece.blanks.length) { checkPlain(ref.paper_id, blocks, stream, leaf, piece); continue }
        seen[family] += 1
        const where = `${ref.paper_id} ${piece.id}`
        const block = blocks.find(item => item.blockKind === 'paragraph' && item.groupId === stream.groupId && item.paragraphId === piece.id)
        assert(block, `${where} 底座没有这一块`)
        const aligned = alignIndexText(piece, block.text)
        assert(aligned, `${where} 对不上\n卷面 ${piece.text}\n底座 ${block.text}`)
        // 卷返修了、底座还没重建：末词改掉要很快认出对不上（一条正则会指数回溯，点词的 worker 和服务主线程都会卡住）。
        const changed = block.text.replace(/([A-Za-z]+)([^A-Za-z]*)$/u, '$1x$2') // 整段只有一个空的没有词可改
        const answered = heldBy(() => changed === block.text ? null : alignIndexText(piece, changed))
        assert.equal(answered.value, null, `${where} 改了末词还认`)
        seen.slowestChangedMs = Math.max(seen.slowestChangedMs, answered.heldMs)
        // 段里每一个英文词都换到底座的同一个词，再换得回来。
        for (const found of piece.text.matchAll(/[A-Za-z]+/gu)) {
          const range = [found.index, found.index + found[0].length]
          const there = aligned.toIndex(...range)
          assert.equal(there && block.text.slice(...there), found[0], `${where} ${found[0]}`)
          assert.deepEqual(aligned.toPage(...there), range, `${where} ${found[0]} 换不回来`)
        }
        for (const row of rows.filter(item => item.blockKey === block.blockKey)) {
          const [from, to] = [row.sentenceStart + row.start, row.sentenceStart + row.end]
          const points = [...block.text]
          assert.equal(points.slice(from, to).join(''), row.surface)
          // 从词典页跳回来：标出来的正是这个词。
          const shown = locateFocusWord(source, { paragraphId: piece.id, sentence: row.sentence, start: row.start, end: row.end, word: row.surface })
          assert(shown, `${where} 跳不回 ${row.surface}`)
          const start = points.slice(0, from).join('').length
          assert.deepEqual([shown.start - piece.start, shown.end - piece.start], aligned.toPage(start, start + row.surface.length), `${where} ${row.surface} 标错了地方`)
          // 卷面上选这个词：拿回底座的同一行（worker 的 occurrencesAt + 主线程的 matchSideRows）。
          const isPhrase = entries.get(row.entryId).kind === 'phrase'
          const word = isPhrase ? null : classifyCompleteEnglishWord(stream.text, shown.start, shown.end)
          if (!isPhrase && !word) continue // author’s 里的 author：卷面要选全
          const spans = selectionSpans([{ stream, segment: { start: shown.start, end: shown.end } }])
          const answer = index.occurrencesAt(ref.paper_id, spanArgs(spans), { viewer: { staff: true } })
          assert.equal(answer.spans[0].state, 'ok', `${where} ${row.surface}`)
          const got = matchSideRows({ spans, answers: answer.spans, word, otter, senseOf: id => id })
          const ids = isPhrase ? got.hits.map(hit => hit.entry.entryId) : [got.match?.entry.entryId]
          if (!row.ambiguous) assert(ids.includes(row.entryId), `${where} 选 ${row.surface} 得到 ${ids}，应是 ${row.entryId}`)
          seen[isPhrase ? 'phrases' : 'words'] += 1
          // 生词本：同一处的锚点（卷面写法）也找到这一行。
          let anchor
          try { ({ anchor } = anchorFromSelection(stream, shown.start, shown.end)) } catch { continue } // 短语跨了卷面的句子
          const [place] = pagePlaces(stream, anchor)
          assert.deepEqual(indexRangeOf(place.piece, block.text, place.from, place.to), [from, to], `${where} 生词本 ${row.surface}`)
          // 生词本的标记按卷面写法画，画在原处。
          assert.deepEqual(locateFocusWord(source, { paragraphId: anchor.blockId, sentence: anchor.sentence, start: anchor.start, end: anchor.end }, 'page'),
            { streamId: stream.streamId, start: shown.start, end: shown.end })
        }
      }
    }
  }
  index.close()
  assert(seen.reports > 190 && seen.reworded.join() === 'paper-2026-i:reading-a', `正文两边不一样：${seen.reworded}`) // 这一篇旧样卷的表格是图，底座里是占位
  // 样本够不够：三种题都有几十段，单词和短语都真的查到过。
  assert(seen.papers >= 25 && seen.cloze >= 80 && seen.grammar >= 80 && seen.seven >= 80 && seen.words > 3000 && seen.phrases > 100 && seen.other > 1000 && seen.spots > 10000, JSON.stringify(seen))
  assert(seen.slowestChangedMs < 100, `改掉末词后 ${Math.round(seen.slowestChangedMs)} ms 才答对不上`)
  console.log(`ok blank paragraphs reach their dictionary rows, both ways: ${JSON.stringify(seen)}`)

  // 空的各种写法都认；除了空，任何一个字不同都不认。
  const text = 'He 41 out. “42(go), then,” she’s 43(be) told.'
  const at = needle => text.indexOf(needle)
  const piece = { text, blanks: [{ start: at('41'), end: at('41') + 2, no: 41 },
    { start: at('42'), end: at('42') + 2, no: 42, hint: 'go' }, { start: at('43'), end: at('43') + 2, no: 43, hint: 'be' }] }
  for (const [name, mark] of [['__41__', no => `__${no}__`], ['____', () => '____'], ['_____41_____', no => `_____${no}_____`],
    ['41. ____', no => `${no}. ____`], ['41 ____', no => `${no} ____`], ['____41', no => `____${no}`], ['(41)', no => `(${no})`], ['41', no => `${no}`]]) {
    const written = `He ${mark(41)} out.  “${mark(42)} (go), then,” she's ${mark(43)} (be) told.`
    const aligned = alignIndexText(piece, written)
    assert(aligned, `${name} 不认`)
    for (const word of ['He', 'out', 'then', 'told']) assert.equal(written.slice(...aligned.toIndex(at(word), at(word) + word.length)), word, name)
    assert.equal(aligned.toIndex(at('41'), at('41') + 2), null, '空本身不对应任何词')
    assert.equal(alignIndexText(piece, written.replace('told', 'tell')), null, `${name}：改了字还认`)
    assert.equal(alignIndexText(piece, written.replace('out', 'out there')), null, `${name}：多了字还认`)
    assert.equal(alignIndexText(piece, written.replace(mark(41), '')), null, `${name}：少了一个空还认`)
  }
  // 中文注释：卷面统一写成「word (中文) next」，原文的括号全半角、两侧空白各式各样；别的括号和空白不放松。
  const glossed = { text: 'Try judo (柔道) master, a cone (甜筒)60 costs (about 4) the (低价 引流): end (完)', blanks: [{ start: 33, end: 35, no: 60 }] }
  for (const written of ['Try judo（柔道）master, a cone（甜筒）__60__ costs (about 4) the（低价 引流）: end（完）',
    'Try judo(柔道) master, a cone (甜筒) ____ costs (about 4) the(低价 引流) : end (完) ', 'Try judo （ 柔道 ）master, a cone（甜筒） __60__ costs (about 4) the (低价 引流): end(完)']) {
    const aligned = alignIndexText(glossed, written)
    assert(aligned, written)
    for (const found of glossed.text.matchAll(/[A-Za-z]+|柔道|甜筒/gu)) {
      const there = aligned.toIndex(found.index, found.index + found[0].length)
      assert.equal(written.slice(...there), found[0], written)
      assert.deepEqual(aligned.toPage(...there), [found.index, found.index + found[0].length])
    }
    for (const [from, to] of [['柔道', '柔術'], ['(about 4)', '(about4)'], ['(about 4)', '（about 4）'], ['master', 'masters'], ['costs', 'cos ts']]) {
      assert.equal(alignIndexText(glossed, written.replace(from, to)), null, `${from} → ${to} 还认`)
    }
  }
  const table = { text: ' Rams v Cowboys', blanks: [] }
  assert.deepEqual(alignIndexText(table, '[表: fig-1] Rams v Cowboys').toIndex(1, 5), [11, 15], '图表占位不算字')
  assert.equal(alignIndexText(table, '[注: fig-1] Rams v Cowboys'), null)
  // 注释在前、同一句里同形词有两处：浏览器手上没有底座原文，回卷面时取离得近的那一处。
  const twice = 'In judo (柔道) a throw follows a throw.'
  const twiceSource = { streams: [{ streamId: 's', text: twice, leaves: [{ kind: 'paragraph', id: 'p', start: 0, end: twice.length }] }] }
  const inStore = 'In judo（柔道）a throw follows a throw.'
  for (const nth of [0, 1]) {
    const from = [...inStore.matchAll(/throw/gu)][nth].index
    const there = locateFocusWord(twiceSource, { paragraphId: 'p', sentence: 1, start: from, end: from + 5, word: 'throw' })
    assert.equal(there.start, [...twice.matchAll(/throw/gu)][nth].index, `第 ${nth + 1} 处 throw`)
  }

  // 空很多、末词对不上：各种写法都要很快答「对不上」。
  for (const mark of [() => '____', no => `__${no}__`, no => `_____${no}_____`, no => `${no}. ____`, () => '____ ____']) {
    const numbers = Array.from({ length: 40 }, (_, n) => n + 1)
    let many = ''
    const blanks = numbers.map(no => { many += 'word '; const start = many.length; many += `${no} `; return { start, end: start + String(no).length, no } })
    const written = `${numbers.map(no => `word ${mark(no)} `).join('')}changed`
    const answered = heldBy(() => alignIndexText({ text: `${many}last`, blanks }, written))
    assert.equal(answered.value, null)
    assert(answered.heldMs < 100, `40 个空对不上用了 ${Math.round(answered.heldMs)} ms`)
  }
  assert.equal(alignIndexText({ text: 'He 60 went', blanks: [{ start: 3, end: 5, no: 60 }] }, 'He __61__ went'), null, '别的题号不认')
  // 空后面紧跟数字、两个空挨着：数字归正文，不归空。
  const tight = { text: 'It rose 41 70% to 42 43 by May 30 44.', blanks: [[8, 41], [18, 42], [21, 43], [34, 44]].map(([start, no]) => ({ start, end: start + 2, no })) }
  const tightText = 'It rose ____ 70% to ____ ____ by May 30 ____.'
  assert.equal(tightText.slice(...alignIndexText(tight, tightText).toIndex(11, 13)), '70')
  assert.equal(tightText.slice(...alignIndexText(tight, tightText).toIndex(31, 33)), '30')

  // 印刷折行合成、又带空的段落：按原块切开，空跟着自己那一半。
  const inline = (block, no, value) => ({ kind: 'text', nodeId: `text:${block}:${no}`, text: value })
  const inlines = [inline('block:p:cloze:1', 1, 'She '), { kind: 'blank_ref', blankId: 'b1' }, inline('block:p:cloze:1', 3, ' home and'),
    { kind: 'text', nodeId: 'text:paragraph-join:j:separator:1', text: ' ' }, { kind: 'blank_ref', blankId: 'b2' }, inline('block:p:cloze:2', 2, ' the door.')]
  const nodes = inlines.map((item, n) => (item.kind === 'text' ? { type: 'text', text: item.text } : { type: 'blank', blankId: item.blankId, questionNo: 41 + (n > 1) }))
  const joinedGroup = { groupId: 'g:cloze', groupType: 'cloze', paragraphs: [{ paragraphId: 'block:p:cloze:1', nodes }] }
  const [joined] = streamsFromProjectedGroup(joinedGroup, new Map([['block:p:cloze:1', inlines]]))
  assert.deepEqual(leafPieces(joined.text, joined.leaves[0]).map(item => [item.id, item.text, item.blanks.map(blank => blank.no)]),
    [['block:p:cloze:1', 'She 41 home and', [41]], ['block:p:cloze:2', '42 the door.', [42]]])
  const back = locateFocusWord({ streams: [joined] }, { paragraphId: 'block:p:cloze:2', sentence: 1, start: 11, end: 15, word: 'door' })
  assert.equal(joined.text.slice(back.start, back.end), 'door', '后半块的位置也跳得回来')
  // 续写材料的折行合段也按原块切开（2026-12-22 生产统计剩下的 28 段都是这类）。
  const material = [inline('block:p:writing:3', 1, 'If you’re willing'), { kind: 'text', nodeId: 'text:paragraph-join:k:separator:1', text: ' ' }, inline('block:p:writing:4', 1, 'to try.')]
  const [writing] = streamsFromProjectedGroup({ groupId: 'g:writing', groupType: 'writing',
    materialBlocks: [{ kind: 'paragraph', nodeId: 'block:p:writing:3', role: 'body', text: 'If you’re willing to try.', inlines: material }] })
  assert.deepEqual(leafPieces(writing.text, writing.leaves[0]).map(item => [item.id, item.text]),
    [['block:p:writing:3', 'If you’re willing'], ['block:p:writing:4', 'to try.']])
  console.log('ok blank wordings, changed text, joined halves')
} finally {
  rmSync(temp, { recursive: true, force: true })
}
