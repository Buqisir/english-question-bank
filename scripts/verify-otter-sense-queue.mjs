#!/usr/bin/env node
// 獭獭词典判义队列（第 4 期）。防住的错误：
// - 待判清单漏了歧义组、把歧义组拆成几处，或原句取错；
// - 预算算错：模拟卷每词每卷超过 2 处、真题和短语被限额；真题走了单义项捷径；
// - 写回把义项写到不是这一处候选的词条上，或写到不属于该词条的义项上；blockHash 不符仍写入；
// - 歧义组定案后其它候选没删、计数没跟着变；
// - 导题账号以外的成员能调队列接口；
// - 同形词表（shared-forms.json）漏了词条数据里新出现的同形词，或两张表互相打架。
import './lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openOtterIndex } from '../server/paper-dictionary/otterIndex.mjs'
import { createIndexMatcher, indexPaper, readMatchEntries } from '../server/paper-dictionary/otterIndexer.mjs'
import { listQueuePapers, staleCountsSteps, pendingForPaper, queuePage, readGaokaoSingleSenseAllow, readSensePriority, singleSenseOf, writeSenseRows } from '../server/paper-dictionary/senseQueue.mjs'
import { createSenseQueueRoutes } from '../server/paper-dictionary/senseQueueRoutes.mjs'
import { createInsightsWorkerClient } from '../server/paper-dictionary/otterInsightsClient.mjs'
import { senseProjectionOf } from '../server/paper-dictionary/otterEntryProjection.mjs'
import { findHomographs, readSharedForms, sharedFormProblems } from '../server/paper-dictionary/sharedForms.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'eqb-otter-sense-queue-')))
const word = (headword, forms = [], senses = 1) => [`w:${headword}`, { entryId: `w:${headword}`, kind: 'word', headword,
  variants: [], forms: forms.map(form => ({ form, tags: [] })), lists: ['3000'], pattern: null, version: 1 }]
const matchEntries = new Map([
  word('address', ['addresses', 'addressed']), word('leave', ['leaves', 'left']), word('leaf', ['leaves']),
  word('left'), word('sky'), word('problem'), word('look'), word('forward'),
  ['w:look-forward-to', { entryId: 'w:look-forward-to', kind: 'phrase', headword: 'look forward to', variants: [],
    forms: [], lists: [], pattern: null, version: 1 }],
])
matchEntries.sharedForms = { left: ['w:left', 'w:leave'] }
const senseEntry = (id, count, kind = 'word') => [id, { entryId: id, kind, headword: id.slice(2),
  senses: Array.from({ length: count }, (_, i) => ({ senseId: `${id}#s${i + 1}`, pos: 'v.', glossZh: `义${i + 1}`, folded: false })) }]
const senseEntries = new Map([senseEntry('w:address', 3), senseEntry('w:leave', 2), senseEntry('w:leaf', 1),
  senseEntry('w:left', 2), senseEntry('w:sky', 1), senseEntry('w:problem', 1), senseEntry('w:look', 2), senseEntry('w:forward', 2),
  senseEntry('w:look-forward-to', 1, 'phrase')])
const text = 'We must address the leaves. Address it now. They address it again and address it more. The sky left.'
const paperFor = (paperId, tier, body = text) => ({
  paperId, title: `${paperId} 英语`, versionName: 'v1', publicationDigest: `sha256:${paperId}`, visibility: 'staff', tier,
  year: 2026, groups: [{ groupId: `group:${paperId}:reading-a`, groupType: 'reading',
    passage: { paragraphs: [{ paragraphId: `block:${paperId}:reading-a:1`, text: body }] }, questions: [] }],
})

try {
  const match = createIndexMatcher(matchEntries)
  const index = openOtterIndex({ filePath: path.join(directory, 'otter.sqlite'), now: () => Date.UTC(2026, 11, 10) })
  index.syncEntries(matchEntries)
  indexPaper(index, paperFor('paper-mock-queue', 'mock'), { match, matcherVersion: 'test-1' })
  indexPaper(index, paperFor('paper-gaokao-2026-queue', 'gaokao'), { match, matcherVersion: 'test-1' })
  indexPaper(index, paperFor('paper-mock-phrase', 'mock', 'We look forward to the sky. Look at the sky and look forward. They look forward to it.'),
    { match, matcherVersion: 'test-1' })
  index.setMeta('index_enabled', '1')

  // ---- pending list ----
  const mock = pendingForPaper(index, senseEntries, 'paper-mock-queue')
  const addresses = mock.items.filter(item => item.candidates.includes('w:address'))
  assert.equal(addresses.length, 4, 'every pending address is listed')
  assert.equal(addresses.filter(item => item.inBudget).length, 2, 'mock: at most 2 per entry per paper go to the Agent')
  const budgetSentences = new Set(addresses.filter(item => item.inBudget).map(item => item.sentence))
  assert.equal(budgetSentences.size, 2, 'mock budget prefers different sentences')
  const leaves = mock.items.find(item => item.surface === 'leaves')
  assert.deepEqual(leaves.candidates.sort(), ['w:leaf', 'w:leave'], 'an ambiguous group is one item with all candidates')
  assert(leaves.ambiguous && leaves.inBudget, 'ambiguous groups are always in budget')
  assert.equal(leaves.sentenceText, 'We must address the leaves.')
  assert.equal(mock.items.find(item => item.surface === 'sky').singleSense, 'w:sky#s1', 'mock single-sense shortcut')
  assert.equal(mock.entries['w:address'].senses.length, 3)
  // 按词形停用（规划 12-20）：pendingForPaper 把表面形式交给 singleSenseOf，sky 是 form 时不直判。
  const skyForm = new Map(senseEntries)
  skyForm.set('w:sky', { ...senseEntries.get('w:sky'), senses: [...senseEntries.get('w:sky').senses, { senseId: 'w:sky#s9', pos: null, glossZh: '', folded: true, form: 'sky' }] })
  assert.equal(pendingForPaper(index, skyForm, 'paper-mock-queue').items.find(item => item.surface === 'sky').singleSense, null,
    'the queue passes the surface: a row whose surface is a form gets no single-sense shortcut')
  const gaokao = pendingForPaper(index, senseEntries, 'paper-gaokao-2026-queue')
  assert(gaokao.items.every(item => item.inBudget), 'gaokao: everything goes to the Agent')
  assert(gaokao.items.every(item => item.singleSense === null), 'gaokao never takes the single-sense shortcut')
  assert.equal(singleSenseOf(senseEntries.get('w:sky'), 'gaokao'), null)
  // 规划 12-19：真题单义项直判只放行名单里的词条（single-sense-gaokao-allow.json）；名单外、多义项、歧义组照旧不直判。
  const allowed = pendingForPaper(index, senseEntries, 'paper-gaokao-2026-queue', { gaokaoSingle: new Set(['w:sky', 'w:address']) })
  const pickOf = (result, surface) => result.items.find(item => item.surface === surface)?.singleSense
  assert.equal(pickOf(allowed, 'sky'), 'w:sky#s1', 'gaokao: an allow-listed single-sense entry takes the shortcut')
  assert(allowed.items.filter(item => item.candidates.includes('w:address')).every(item => item.singleSense === null),
    'gaokao: an allow-listed entry with several senses does not')
  assert(allowed.items.filter(item => item.ambiguous).every(item => item.singleSense === null), 'gaokao: ambiguous groups never do')
  assert(allowed.items.filter(item => !item.candidates.some(id => id === 'w:sky')).every(item => item.singleSense === null),
    'gaokao: entries off the allow list stay with the Agent')
  assert(allowed.items.every(item => item.inBudget), 'gaokao: the allow list does not change the budget')
  assert.equal(singleSenseOf(senseEntries.get('w:sky'), 'mock', new Set()), 'w:sky#s1', 'the allow list does not touch mock papers')
  assert.deepEqual([...readGaokaoSingleSenseAllow(path.join(tmpdir(), 'no-such-root'))], [], 'a missing list is an empty list')
  const brokenRoot = mkdtempSync(path.join(tmpdir(), 'otter-allow-'))
  mkdirSync(path.join(brokenRoot, 'scripts', 'paper-dictionary', 'sense-judge'), { recursive: true })
  writeFileSync(path.join(brokenRoot, 'scripts', 'paper-dictionary', 'sense-judge', 'single-sense-gaokao-allow.json'), '{oops')
  assert.deepEqual([...readGaokaoSingleSenseAllow(brokenRoot)], [], 'a broken list is an empty list')
  rmSync(brokenRoot, { recursive: true, force: true })
  const repoAllow = readGaokaoSingleSenseAllow(root)
  assert(repoAllow.size > 0 && !repoAllow.has('w:poppy') && !repoAllow.has('w:turner'), 'the repo allow list reads and leaves out name-like entries')
  const withFolded = { entryId: 'w:sky', senses: [{ senseId: 'w:sky#s1', folded: false }, { senseId: 'w:sky#s2', folded: true }] }
  assert.equal(singleSenseOf(withFolded, 'mock'), null, 'a folded sense still counts: one open sense plus folded ones is not single-sense')
  assert.equal(singleSenseOf({ entryId: 'w:sky', senses: [{ senseId: 'w:sky#s1', folded: true }] }, 'mock'), 'w:sky#s1')
  const withPriority = pendingForPaper(index, senseEntries, 'paper-mock-queue', { priority: new Set(['w:address']) })
  assert(withPriority.items.filter(item => item.candidates.includes('w:address')).every(item => item.inBudget),
    'priority entries are not capped')
  assert.equal(pendingForPaper(index, senseEntries, 'paper-missing'), null)
  const before = listQueuePapers(index).find(paper => paper.paperId === 'paper-mock-queue').pending
  // A file from before the per-paper counts: the list counts unfilled papers itself, the writer fills them once.
  const kept = JSON.stringify(listQueuePapers(index))
  index.db.exec('UPDATE paper_index SET occurrence_count = NULL, pending_count = NULL')
  const unfilled = listQueuePapers(index)
  assert(unfilled.length >= 2 && unfilled.every(paper => paper.pending === null && paper.total === null),
    'unfilled papers answer null (still counting) and are never counted on the main thread')
  let filled
  for (const steps = index.fillPaperCountsSteps(); !(filled = steps.next()).done;) { /* one paper per step */ }
  assert(filled.value.filled >= 2, 'the writer fills every indexed paper')
  assert.equal(index.db.prepare('SELECT COUNT(*) AS n FROM paper_index WHERE occurrence_count IS NULL AND status = ?').get('indexed').n, 0)
  assert.equal(JSON.stringify(listQueuePapers(index)), kept, 'filled counts give the same list')
  // Code from before the counts (a rollback) bumps only generation: the next fill redoes every paper.
  index.db.prepare("UPDATE meta SET value = '-1' WHERE key = 'paper_counts_generation'").run()
  index.db.exec('UPDATE paper_index SET pending_count = 999')
  for (const steps = index.fillPaperCountsSteps(); !(filled = steps.next()).done;) { /* one paper per step */ }
  assert.equal(JSON.stringify(listQueuePapers(index)), kept, 'a generation mismatch refills stale counts')
  // 实词待判（规划 12-16）：名单没同步前一直是 null；同步后 = pending 去掉名单里的词条；名单读不到退回 null。
  assert(listQueuePapers(index).every(paper => paper.pendingContent === null), 'no skip list yet: content pending is null')
  const drain = steps => { let step; while (!(step = steps.next()).done) { /* one paper per step */ } return step.value }
  const skipOf = ids => ({ digest: `test:${ids.join(',')}`, version: 'test', ids })
  const pendingOf = (paperId, skipped) => index.db.prepare(`SELECT COUNT(*) AS n FROM occurrence WHERE paper_id = ? AND sense_id IS NULL
    AND entry_id NOT IN (${skipped.map(() => '?').join(',') || "''"})`).get(paperId, ...skipped).n
  const synced = drain(index.syncSenseSkipSteps(skipOf(['w:address'])))
  assert(synced.filled >= 2, 'a new list refills every indexed paper')
  for (const paper of listQueuePapers(index)) {
    assert.equal(paper.pendingContent, pendingOf(paper.paperId, ['w:address']), `content pending of ${paper.paperId}`)
  }
  const mockPaper = () => listQueuePapers(index).find(paper => paper.paperId === 'paper-mock-queue')
  assert(mockPaper().pendingContent < mockPaper().pending, 'the listed entry is left out')
  assert.equal(drain(index.syncSenseSkipSteps(skipOf(['w:address']))).filled, 0, 'the same list does nothing')
  drain(index.syncSenseSkipSteps(skipOf(['w:address', 'w:sky'])))
  assert.equal(mockPaper().pendingContent, pendingOf('paper-mock-queue', ['w:address', 'w:sky']), 'a changed list recounts')
  drain(index.syncSenseSkipSteps(null))
  assert(listQueuePapers(index).every(paper => paper.pendingContent === null), 'a missing or broken list leaves the counts null, not the total')
  // A restart mid-refill: the digest is written, the papers still null are filled next time.
  const half = index.syncSenseSkipSteps(skipOf(['w:address']))
  half.next(); half.next()
  assert(listQueuePapers(index).some(paper => paper.pendingContent === null), 'stopped halfway')
  assert(drain(index.syncSenseSkipSteps(skipOf(['w:address']))).filled >= 1, 'the next run fills the rest')
  assert(listQueuePapers(index).every(paper => paper.pendingContent !== null))
  // A rollback to code without the column: writes there bump generation but leave the column stale. Forward again,
  // the generation mismatch recounts every paper (eqb-reviewer 12-16).
  {
    const fresh = JSON.stringify(listQueuePapers(index))
    index.db.prepare("UPDATE meta SET value = '-1' WHERE key = 'pending_content_generation'").run()
    index.db.exec('UPDATE paper_index SET pending_content_count = 999')
    assert(drain(index.syncSenseSkipSteps(skipOf(['w:address']))).filled >= 2, 'a generation mismatch recounts with the same list')
    assert.equal(JSON.stringify(listQueuePapers(index)), fresh, 'stale counts from a rollback are replaced')
  }
  const contentBefore = mockPaper().pendingContent
  {
    const { readSenseSkipList, SENSE_SKIP_LIST_FILE } = await import('../server/paper-dictionary/senseSkipList.mjs')
    const dir = mkdtempSync(path.join(tmpdir(), 'eqb-skip-'))
    try {
      assert.equal(readSenseSkipList(dir).missing, true)
      mkdirSync(path.dirname(path.join(dir, SENSE_SKIP_LIST_FILE)), { recursive: true })
      writeFileSync(path.join(dir, SENSE_SKIP_LIST_FILE), '{"version": "x", "groups": [')
      assert(readSenseSkipList(dir).error, 'a broken file is an error, not an empty list')
      writeFileSync(path.join(dir, SENSE_SKIP_LIST_FILE), JSON.stringify({ version: 'v', groups: [] }))
      assert(readSenseSkipList(dir).error, 'an empty list is an error')
      writeFileSync(path.join(dir, SENSE_SKIP_LIST_FILE), JSON.stringify({ version: 'v1', groups: [{ name: 'a', entryIds: ['w:the', 'w:a'] }, { name: 'b', entryIds: ['w:a'] }] }))
      const read = readSenseSkipList(dir)
      assert.deepEqual(read.ids, ['w:a', 'w:the'])
      writeFileSync(path.join(dir, SENSE_SKIP_LIST_FILE), JSON.stringify({ version: 'v2', groups: [{ name: 'a', entryIds: ['w:the', 'w:a'] }] }))
      assert.notEqual(readSenseSkipList(dir).digest, read.digest, 'a new version is a new digest')
    } finally { rmSync(dir, { recursive: true, force: true }) }
    const real = readSenseSkipList(process.cwd())
    assert(real.digest && real.ids.length > 50 && !real.ids.includes('w:as'), 'the repo list reads (agent-skip-entries.json)')
  }
  console.log('ok sense queue: pending items, ambiguous groups, budget, single-sense shortcut')

  // ---- write back ----
  const anchor = item => ({ paperId: item.paperId, blockKey: item.blockKey, sentence: item.sentence, start: item.start,
    end: item.end, blockHash: item.blockHash })
  // Two candidates of one ambiguous group in one batch: the first settles it, the second is refused and leaves no annotation.
  {
    const backup = path.join(directory, 'ambiguous-batch.sqlite')
    index.db.exec(`VACUUM INTO '${backup}'`)
    for (const order of [['w:leaf#s1', 'w:leave#s2'], ['w:leave#s2', 'w:leaf#s1']]) {
      for (const allowRejudge of [false, true]) {
        const file = `${backup}-${order[0].replace(/\W/gu, '-')}-${allowRejudge}`
        copyFileSync(backup, file)
        const copy = openOtterIndex({ filePath: file })
        try {
          const rows = order.map(senseId => ({ ...anchor(leaves), entryId: senseId.split('#')[0], senseId }))
          for (const dryRun of [true, false]) {
            const value = await writeSenseRows(copy, senseEntries, { source: 'agent', ruleVersion: 'agent-v1', rows, allowRejudge, dryRun })
            assert.deepEqual([value.accepted, value.added, value.rejected.map(item => item.reason)], [1, 1, ['notACandidate']])
          }
          assert.deepEqual(copy.db.prepare(`SELECT sense_id FROM sense_annotation WHERE paper_id = ? AND sentence = ? AND start_cp = ?
            AND entry_id IN ('w:leaf', 'w:leave')`).all(leaves.paperId, leaves.sentence, leaves.start).map(row => row.sense_id), [order[0]],
          'one annotation, so a re-index cannot switch the sense')
        } finally { copy.close() }
      }
    }
  }
  await assert.rejects(() => writeSenseRows(index, senseEntries, { source: 'legacy', ruleVersion: 'x', rows: [{}] }), /source/)
  await assert.rejects(() => writeSenseRows(index, senseEntries, { source: 'agent', ruleVersion: 'Bad Version', rows: [{}] }), /ruleVersion/)
  const result = await writeSenseRows(index, senseEntries, { source: 'agent', ruleVersion: 'agent-v1', rows: [
    { ...anchor(leaves), entryId: 'w:leave', senseId: 'w:leave#s2' },
    { ...anchor(addresses[0]), entryId: 'w:address', senseId: 'w:leave#s1' },
    { ...anchor(addresses[0]), entryId: 'w:sky', senseId: 'w:sky#s1' },
    { ...anchor(addresses[1]), entryId: 'w:address', senseId: 'w:address#s3', blockHash: 'stalehash0' },
    { ...anchor(addresses[1]), entryId: 'w:address', senseId: 'w:address#s3', blockHash: '' },
    { ...anchor(addresses[2]), entryId: 'w:address', senseId: 'w:address#s2' },
  ] })
  assert.equal(result.accepted, 2)
  assert.deepEqual(result.rejected.map(item => item.reason).sort(), ['blockHashMismatch', 'incomplete', 'notACandidate', 'unknownSense'])
  const after = pendingForPaper(index, senseEntries, 'paper-mock-queue')
  assert(!after.items.some(item => item.surface === 'leaves'), 'a settled ambiguous group leaves the queue')
  const settled = index.listPaperOccurrences('paper-mock-queue', { viewer: { staff: true } }).rows.filter(row => row.surface === 'leaves')
  assert.deepEqual(settled.map(row => [row.entryId, row.senseId, row.senseSource, row.ambiguous]),
    [['w:leave', 'w:leave#s2', 'agent', false]], 'the other candidate is dropped')
  assert.equal(listQueuePapers(index).find(paper => paper.paperId === 'paper-mock-queue').pending, before - 3,
    'pending falls by the settled group (2 rows) and one address')
  const single = await writeSenseRows(index, senseEntries, { source: 'single-sense', ruleVersion: 'single-sense-v1',
    rows: [{ ...anchor(after.items.find(item => item.surface === 'sky')), entryId: 'w:sky', senseId: 'w:sky#s1' }] })
  assert.equal(single.accepted, 1)
  assert.equal(mockPaper().pendingContent, pendingOf('paper-mock-queue', ['w:address']), 'sense writes keep content pending current')
  assert(mockPaper().pendingContent < contentBefore, 'settled content words leave the count')
  // 单义词条后来补了义项（BUB-604）：当初按单义项直写的处回到清单（带现挂义项、总在预算内），Agent 判完就离开；
  // 词条仍是单义项、或来源不是 single-sense 的不回来。
  const skyRows = entries => pendingForPaper(index, entries, 'paper-mock-queue').items.filter(item => item.surface === 'sky')
  assert.equal(skyRows(senseEntries).length, 0, 'a single-sense row of a single-sense entry stays judged')
  const grown = new Map([...senseEntries, senseEntry('w:sky', 2)])
  const [staleSky] = skyRows(grown)
  assert(staleSky && staleSky.staleSense === 'w:sky#s1' && staleSky.inBudget && staleSky.singleSense === null,
    'the entry got a second sense: its single-sense rows are listed again for a real choice')
  assert(pendingForPaper(index, grown, 'paper-mock-queue').items.filter(item => item.staleSense).length === 1, 'only the single-sense row is stale')
  assert.equal(index.db.prepare("SELECT sense_id FROM occurrence WHERE paper_id = 'paper-mock-queue' AND entry_id = 'w:sky'").get().sense_id, 'w:sky#s1',
    'the old sense stays until it is judged again')
  assert.equal(staleSky.agentOnly, true)
  // 总表的 stale：按卷数，和 pending 分开；索引没建好时是 null。
  const staleOf = (entries, skip) => { const steps = staleCountsSteps(index, entries, skip); let step; while (!(step = steps.next()).done) { /* one row per step */ } return step.value }
  assert.deepEqual(staleOf(senseEntries), {}, 'no entry has gained a sense')
  assert.deepEqual(staleOf(grown), { 'paper-mock-queue': 1 })
  assert.deepEqual(staleOf(grown, new Set(['w:sky'])), {}, 'function words nobody judges are not counted')
  assert.equal(listQueuePapers(index, staleOf(grown)).find(paper => paper.paperId === 'paper-mock-queue').stale, 1)
  assert.equal(listQueuePapers(index, staleOf(grown)).find(paper => paper.paperId === 'paper-gaokao-2026-queue').stale, 0)
  assert(listQueuePapers(index).every(paper => paper.stale === null), 'not counted is null, not 0')
  assert.deepEqual(index.pendingQueueIndexes(), [], 'a new file has the index')
  index.db.exec('DROP INDEX occurrence_single_sense')
  assert.equal(staleOf(grown), null, 'an older file without the index: not counted yet')
  assert.equal(index.pendingQueueIndexes().length, 1, 'the writer builds it')
  assert.equal(index.listsReady(), true, 'the entry lists do not wait for it')
  for (const sql of index.pendingQueueIndexes()) index.db.exec(sql)
  // 只收 Agent：近邻、单义项直写都拒收，旧义项不动。
  for (const source of ['neighbor', 'single-sense']) {
    const refused = await writeSenseRows(index, grown, { source, ruleVersion: 'x-1', rows: [{ ...anchor(staleSky), entryId: 'w:sky', senseId: 'w:sky#s1' }] })
    assert.deepEqual([refused.accepted, refused.rejected.map(item => item.reason)], [0, ['staleNeedsAgent']], `${source} may not settle a stale row`)
  }
  // 短语行要重判时，它的固定词仍算已判，不进清单。
  {
    indexPaper(index, paperFor('paper-mock-stale', 'mock', 'We look forward to the sky.'), { match, matcherVersion: 'test-1' })
    const itemsOf = entries => pendingForPaper(index, entries, 'paper-mock-stale').items
    const phrase = itemsOf(senseEntries).find(item => item.candidates.includes('w:look-forward-to'))
    await writeSenseRows(index, senseEntries, { source: 'single-sense', ruleVersion: 'single-sense-v1',
      rows: [{ ...anchor(phrase), entryId: 'w:look-forward-to', senseId: 'w:look-forward-to#s1' }] })
    assert.deepEqual(itemsOf(senseEntries).map(item => item.surface), ['sky'], 'a judged phrase covers its fixed words')
    const wider = new Map([...senseEntries, senseEntry('w:look-forward-to', 2, 'phrase')])
    assert.deepEqual(itemsOf(wider).map(item => [item.surface, item.staleSense ?? null]), [['look forward to', 'w:look-forward-to#s1'], ['sky', null]],
      'a stale phrase is listed, its fixed words are not')
    index.removePaper('paper-mock-stale')
  }
  // 客户端：NONE 记账后不再出题，义项编号集合变了才再出；模拟卷的重判处也进 Agent 题包。
  {
    const { agentPackItems, dropStaleNone, newStaleNoneLines, packetItem, staleNoneLine, stalePapers } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
    const queue = pendingForPaper(index, grown, 'paper-mock-queue')
    const asked = packetItem(staleSky, queue, 0)
    assert.deepEqual(asked.senseIds, ['w:sky#s1', 'w:sky#s2'])
    const line = staleNoneLine(asked, '2026-12-22T00:00:00Z')
    const listed = (entries, lines) => dropStaleNone(pendingForPaper(index, entries, 'paper-mock-queue'), lines).items.some(item => item.staleSense)
    assert.equal(listed(grown, []), true)
    assert.equal(listed(grown, [line]), false, 'answered NONE: not asked again')
    const swapped = new Map([...senseEntries, ['w:sky', { ...grown.get('w:sky'), senses: grown.get('w:sky').senses.map((sense, at) => at ? { ...sense, senseId: 'w:sky#s3' } : sense) }]])
    assert.equal(listed(swapped, [line]), true, 'one sense withdrawn and one added: asked again')
    // 旧判清掉后变回普通待判，也不出题；否则近邻会把旧义项写回来。
    const cleared = entries => ({ entries: Object.fromEntries(entries), items: [{ ...staleSky, staleSense: undefined, agentOnly: undefined }] })
    assert.equal(dropStaleNone(cleared(grown), [line]).items.length, 0, 'cleared by the storage side: still not asked')
    assert.equal(dropStaleNone(cleared(swapped), [line]).items.length, 1, 'cleared, then the senses changed: asked again')
    // A → B → A：再记一行 A，不反复出题；同一目录重跑 apply 不重复记。
    const other = { ...line, senseIds: ['w:sky#s1', 'w:sky#s3'] }
    assert.deepEqual(newStaleNoneLines([line, other], [line]), [line])
    assert.deepEqual(newStaleNoneLines([other, line], [line]), [])
    // --stale 选卷：待判已清零的卷也读；读过没有能出题的卷 7 天内不读，stale 变多就放回。
    const now = Date.parse('2026-12-23T00:00:00Z')
    const list = [{ paperId: 'done', tier: 'mock', visibility: 'public', pending: 0, stale: 7 }, { paperId: 'both', tier: 'gaokao', visibility: 'public', pending: 3, stale: 1 },
      { paperId: 'none', tier: 'gaokao', visibility: 'public', pending: 9, stale: 0 }]
    const picked = lines => stalePapers(list, lines, now).map(paper => paper.paperId)
    assert.deepEqual(picked([]), ['both', 'done'])
    assert.deepEqual(picked([{ at: '2026-12-22T00:00:00Z', paperId: 'done', stale: 7 }]), ['both'])
    assert.deepEqual(picked([{ at: '2026-12-22T00:00:00Z', paperId: 'done', stale: 6 }]), ['both', 'done'])
    assert.deepEqual(picked([{ at: '2026-12-22T00:00:00Z', paperId: 'done', stale: 7 }, { at: '2026-12-22T01:00:00Z', paperId: 'done', release: true }]), ['both', 'done'])
    assert.deepEqual(picked([{ at: '2026-12-10T00:00:00Z', paperId: 'done', stale: 7 }]), ['both', 'done'])
    assert.deepEqual(agentPackItems([[{ ...asked, sentenceText: 'one two three four five' }]], new Set()).map(item => item.staleSense), ['w:sky#s1'],
      'a stale row of a mock paper goes into the Agent packet')
  }
  // 客户端把要重判的处单独成批、带 allowRejudge：不带会被「不悄悄改判」拒收；维持原义项的，来源也不更新、一直留在清单里。
  {
    const { splitStale, annotationBody } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
    assert.deepEqual(splitStale([{ n: 1 }, { n: 2, staleSense: 'x' }, { n: 3 }])
      .map(part => [annotationBody('agent', part, {}).allowRejudge ?? false, part.map(row => row.n)]), [[false, [1, 3]], [true, [2]]])
    const send = (senseId, extra) => writeSenseRows(index, grown, { source: 'agent', ruleVersion: 'agent-v1', ...extra,
      rows: [{ ...anchor(staleSky), entryId: 'w:sky', senseId }] })
    assert.deepEqual((await send('w:sky#s2', {})).rejected.map(item => item.reason), ['alreadyJudged'])
    await send('w:sky#s1', {})
    assert.equal(skyRows(grown).length, 1, 'the same sense without allowRejudge leaves the row listed')
    assert.equal((await send('w:sky#s1', { allowRejudge: true, dryRun: true })).same, 1)
  }
  const rejudged = await writeSenseRows(index, grown, { source: 'agent', ruleVersion: 'agent-v1', allowRejudge: true,
    rows: [{ ...anchor(staleSky), entryId: 'w:sky', senseId: 'w:sky#s2', staleSense: 'w:sky#s1' }] })
  assert.deepEqual([rejudged.accepted, rejudged.rejudged], [1, 1], 'the Agent answer replaces the single-sense one')
  assert.equal(skyRows(grown).length, 0, 'judged again, the row leaves the list')
  // 同一目录重跑 apply：原样重发算相同；之后又被改判过的，旧答案盖不回去，预演报的一样。
  {
    const wider = new Map([...senseEntries, senseEntry('w:sky', 3)])
    const again = extra => writeSenseRows(index, wider, { source: 'agent', ruleVersion: 'agent-v1', allowRejudge: true, ...extra,
      rows: [{ ...anchor(staleSky), entryId: 'w:sky', senseId: 'w:sky#s2', staleSense: 'w:sky#s1' }] })
    const skySense = () => index.db.prepare(`SELECT sense_id, sense_source FROM occurrence WHERE paper_id = ? AND block_key = ? AND sentence = ?
      AND start_cp = ? AND entry_id = 'w:sky'`).get(staleSky.paperId, staleSky.blockKey, staleSky.sentence, staleSky.start)
    for (const dryRun of [true, false]) {
      const result = await again({ dryRun })
      assert.deepEqual([result.same, result.rejudged, result.rejected.length], [1, 0, 0], 'resent as is: the same, no error')
    }
    await writeSenseRows(index, wider, { source: 'agent', ruleVersion: 'agent-v2', allowRejudge: true,
      rows: [{ ...anchor(staleSky), entryId: 'w:sky', senseId: 'w:sky#s3' }] })
    assert.equal(skySense().sense_id, 'w:sky#s3', 'an approved rejudge without staleSense still replaces any judgement')
    for (const dryRun of [true, false]) {
      const result = await again({ dryRun })
      assert.deepEqual([result.accepted, result.rejected.map(item => [item.reason, item.senseId])], [0, [['alreadyJudged', 'w:sky#s3']]])
    }
    assert.equal(skySense().sense_id, 'w:sky#s3', 'the old answer does not come back')
    // 写入事务里也只认那一条旧判（发出后、写入前被别人改判）。
    const late = index.writeSenseAnnotations([{ ...anchor(staleSky), entryId: 'w:sky', senseId: 'w:sky#s2', staleSense: 'w:sky#s1', keepJudged: false }],
      { source: 'agent', allowRejudge: true, candidatesOnly: true })
    assert.deepEqual(late.rejected.map(item => item.reason), ['alreadyJudged'])
    const { dropStale } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
    assert.deepEqual(dropStale({ items: [staleSky, { surface: 'x' }] }).items.map(item => item.surface), ['x'], 'plain runs do not ask stale rows')
    // 后面的检查从改判成 s2 的状态接着走。
    index.writeSenseAnnotations([{ ...anchor(staleSky), entryId: 'w:sky', senseId: 'w:sky#s2' }], { source: 'agent', ruleVersion: 'agent-v1' })
  }
  console.log('ok sense queue: write back checks sense, candidate and block hash; ambiguous groups settle')

  // ---- a judged place is not overwritten by default (BUB-604) ----
  {
    const spot = { ...anchor(addresses[2]), entryId: 'w:address' }
    const storedAt = () => index.db.prepare(`SELECT a.sense_id, a.source, a.rule_version, a.annotated_at, o.sense_id AS shown FROM sense_annotation a
      JOIN block b ON b.paper_id = a.paper_id AND b.group_id = a.group_id AND b.locator = a.locator
      JOIN occurrence o ON o.paper_id = a.paper_id AND o.block_key = b.block_key AND o.sentence = a.sentence AND o.start_cp = a.start_cp AND o.entry_id = a.entry_id
      WHERE a.paper_id = ? AND b.block_key = ? AND a.sentence = ? AND a.start_cp = ? AND a.entry_id = 'w:address'`)
      .get(spot.paperId, spot.blockKey, spot.sentence, spot.start)
    const send = (rows, extra = {}) => writeSenseRows(index, senseEntries, { source: 'neighbor', ruleVersion: 'neighbor-t-v1', rows, ...extra })
    const tally = value => [value.accepted, value.added, value.rejudged, value.same, value.rejected.map(item => item.reason)]
    const before = storedAt()
    const generation = index.generation
    assert.equal(before.shown, 'w:address#s2')
    const other = { ...spot, senseId: 'w:address#s1' }
    const same = { ...spot, senseId: 'w:address#s2' }
    for (const dryRun of [true, false]) {
      const refused = await send([other], { dryRun })
      assert.deepEqual(tally(refused), [0, 0, 0, 0, ['alreadyJudged']])
      assert.equal(refused.rejected[0].senseId, 'w:address#s2', 'the refusal names the sense already there')
      assert.deepEqual(tally(await send([same], { dryRun })), [1, 0, 0, 1, []], 'the same sense again is a success')
    }
    assert.deepEqual(storedAt(), before, 'refused and repeated rows leave the stored judgment alone')
    assert.equal(index.generation, generation, 'and commit nothing')
    assert.deepEqual(tally(await send([other], { dryRun: true, allowRejudge: true })), [1, 0, 1, 0, []])
    assert.deepEqual(storedAt(), before, 'a dry run writes nothing')
    // An unjudged place sent twice in one batch with two senses: the first wins, the second is refused.
    const open = { ...anchor(addresses[0]), entryId: 'w:address' }
    const pair = ['w:address#s1', 'w:address#s2'].map(senseId => ({ ...open, senseId }))
    assert.deepEqual(tally(await send(pair, { dryRun: true })), [1, 1, 0, 0, ['alreadyJudged']])
    assert.deepEqual(tally(await send([other], { allowRejudge: true })), [1, 0, 1, 0, []])
    assert.deepEqual([storedAt().sense_id, storedAt().shown, storedAt().source], ['w:address#s1', 'w:address#s1', 'neighbor'])
    assert.deepEqual(tally(await send([same], { allowRejudge: true, ruleVersion: 'agent-v1', source: 'agent' })), [1, 0, 1, 0, []], 'put back')
    await assert.rejects(() => send([same], { allowRejudge: 'yes' }), error => error.status === 400)
    console.log('ok sense queue: a judged place keeps its sense unless allowRejudge; added, rejudged and same are counted apart')
  }

  // ---- routes: only Owner (human) and import accounts ----
  const routes = createSenseQueueRoutes({ rootDir: root })
  const call = async (method, url, session, body) => {
    const route = routes.find(item => item.method === method && item.pattern.test(new URL(url, 'http://x').pathname))
    const sent = {}
    const response = { setHeader() {} }
    const context = { authMode: 'enforced', session, otterIndex: index,
      sendJson: (_response, status, payload) => Object.assign(sent, { status, payload }),
      readJsonBody: async () => body }
    await route.handle({ request: {}, response, context, url: new URL(url, 'http://x'),
      match: new URL(url, 'http://x').pathname.match(route.pattern) })
    return sent
  }
  assert.equal((await call('GET', '/api/paper-dictionary/sense-queue', { role: 'member', accountKind: 'human' })).status, 403)
  assert.equal((await call('GET', '/api/paper-dictionary/sense-queue', { role: 'owner', accountKind: 'agent' })).status, 403,
    'an owner-role agent account (agent-cloud) is not an import account')
  assert.equal((await call('GET', '/api/paper-dictionary/sense-queue', { role: 'member', accountKind: 'import_agent' })).status, 200)
  assert.equal((await call('GET', '/api/paper-dictionary/sense-queue/bad%20id', { role: 'owner', accountKind: 'human' })).status, 400)
  assert.equal((await call('GET', '/api/paper-dictionary/sense-queue/paper-%E0', { role: 'owner', accountKind: 'human' })).status, 400)
  const notReady = await (async () => {
    const sent = {}
    const route = routes[0]
    await route.handle({ request: {}, response: { setHeader() {} }, url: new URL('http://x/api/paper-dictionary/sense-queue'),
      context: { authMode: 'enforced', session: { role: 'owner', accountKind: 'human' }, otterIndex: { ready: false },
        sendJson: (_r, status) => Object.assign(sent, { status }) } })
    return sent.status
  })()
  assert.equal(notReady, 503)
  console.log('ok sense queue routes: Owner and import accounts only, 503 before the index is enabled')

  // BUB-491: the paper route takes its entries from the dictionary the server loaded; while that is loading or
  // failed it answers 503 + retry-after; only with the dictionary switched off does it read the entries itself.
  const queueRoutes = createSenseQueueRoutes({ rootDir: root, logger: { info() {}, warn: console.warn } })
  const paperCall = async (paperDictionary, query = '', paperId = 'paper-mock-queue') => {
    const sent = {}
    const headers = {}
    const url = new URL(`http://x/api/paper-dictionary/sense-queue/${paperId}${query}`)
    const route = queueRoutes.find(item => item.method === 'GET' && item.pattern.test(url.pathname)
      && url.pathname.match(item.pattern)[1])
    await route.handle({ request: {}, url, match: url.pathname.match(route.pattern),
      response: { setHeader: (name, value) => { headers[name] = value },
        writeHead: (status, head) => Object.assign(sent, { status, head }),
        end: body => Object.assign(sent, { payload: JSON.parse(body), bytes: body.length }) },
      context: { authMode: 'enforced', session: { role: 'owner', accountKind: 'human' }, otterIndex: index, paperDictionary,
        sendJson: (_r, status, payload) => Object.assign(sent, { status, payload }) } })
    return { ...sent, headers }
  }
  const fromDictionary = await paperCall({ otter: { senseEntries }, otterStatus: () => 'ready' })
  assert.equal(fromDictionary.status, 200)
  const whole = pendingForPaper(index, senseEntries, 'paper-mock-queue', { priority: readSensePriority(root) })
  assert.deepEqual(fromDictionary.payload, JSON.parse(JSON.stringify(whole)), 'the route uses the loaded dictionary\'s sense entries')
  assert(fromDictionary.bytes > 0 && fromDictionary.head['content-type'].startsWith('application/json'), 'the worker\'s bytes go out as JSON')
  // 判义接口带进程启动时间（只在员工/导题账号接口上，不进公开 /api/health），集中判据此认出冷重启。
  assert(!Number.isNaN(Date.parse(fromDictionary.headers['x-eqb-started-at'])), 'the sense queue tells when the server process started')
  // kind / limit / cursor（规划线程 12-13）：worker 里筛选分页；inBudget 按整份卷算，翻完等于整份筛出来的。
  const phrasePaper = pendingForPaper(index, senseEntries, 'paper-mock-phrase', { priority: readSensePriority(root) })
  const isPhrase = item => item.candidates.some(id => phrasePaper.entries[id]?.kind === 'phrase')
  for (const [kind, keep] of [['phrase', isPhrase], ['word', item => !isPhrase(item)], [null, () => true]]) {
    const pages = []
    let cursor = null
    for (let turn = 0; turn < 500; turn++) {
      const query = `?limit=3${kind ? `&kind=${kind}` : ''}${cursor ? `&cursor=${cursor}` : ''}`
      const page = await paperCall({ otter: { senseEntries }, otterStatus: () => 'ready' }, query, 'paper-mock-phrase')
      assert.equal(page.status, 200, query)
      assert(page.payload.items.length <= 3)
      for (const item of page.payload.items) for (const id of item.candidates) assert(id in page.payload.entries, 'entries cover the page')
      assert.equal(Object.keys(page.payload.entries).length, new Set(page.payload.items.flatMap(item => item.candidates)).size, 'entries only for the page')
      pages.push(...page.payload.items)
      cursor = page.payload.nextCursor
      if (!cursor) break
    }
    const want = phrasePaper.items.filter(keep)
    assert(want.length > 0, `the sample paper has ${kind ?? 'any'} items`)
    assert.deepEqual(pages.map(({ inPhrase, ...item }) => item), JSON.parse(JSON.stringify(want)), `${kind ?? 'all'}: pages add up to the whole list`)
    if (kind === 'word') {
      const spans = phrasePaper.items.filter(isPhrase)
      // 同块同句、落在待判短语的固定词里（offsets 是句内的，不同句不比）。
      for (const item of pages) assert.equal(item.inPhrase, spans.some(span => span.blockKey === item.blockKey && span.sentence === item.sentence
        && (span.parts ?? [[span.start, span.end]]).some(([from, to]) => item.start >= from && item.end <= to)))
      assert(pages.some(item => item.inPhrase), 'some word sits inside a pending phrase in the sample')
    }
  }
  // 翻页中间判掉前面的处：游标按位置续，不跳不重。
  {
    const ready = { otter: { senseEntries }, otterStatus: () => 'ready' }
    const first = await paperCall(ready, '?limit=2', 'paper-mock-phrase')
    const judged = first.payload.items.find(item => item.candidates.length === 1)
    const id = judged.candidates[0]
    const written = await writeSenseRows(index, senseEntries, { source: 'agent', ruleVersion: 'test-1',
      rows: [{ ...anchor(judged), entryId: id, senseId: `${id}#s1` }] })
    assert.equal(written.accepted, 1)
    const rest = await paperCall(ready, `?cursor=${first.payload.nextCursor}`, 'paper-mock-phrase')
    const after = pendingForPaper(index, senseEntries, 'paper-mock-phrase', { priority: readSensePriority(root) })
    const key = item => `${item.blockKey}|${item.sentence}|${item.start}|${item.candidates.join()}`
    const firstKeys = new Set(first.payload.items.map(key))
    assert.deepEqual(rest.payload.items.map(key), after.items.map(key).filter(k => !firstKeys.has(k)),
      'after a write-back between pages the next page starts right after the last item seen')
    assert.equal(rest.payload.nextCursor, null)
  }
  assert.equal((await paperCall({ otter: { senseEntries }, otterStatus: () => 'ready' }, '', 'paper-missing')).status, 404, 'a paper the index lacks: 404 from the worker')
  // 一个出错的 worker 调用：可重试的回 503 + retry-after，别的照旧 500。
  for (const [code, status] of [['OTTER_INSIGHTS_DOWN', 503], ['OTTER_INSIGHTS_TIMEOUT', 503], ['OTTER_INSIGHTS_HALTED', 503], [null, 500]]) {
    const failing = { call: async () => { throw Object.assign(new Error('boom'), { code }) } }
    const route = createSenseQueueRoutes({ rootDir: root, insights: failing, logger: { info() {} } }).find(item => item.method === 'GET' && /:paperId|\(\[\^\/\]\+\)/.test(String(item.pattern)))
    const url = new URL('http://x/api/paper-dictionary/sense-queue/paper-mock-queue')
    const sent = {}
    const headers = {}
    await route.handle({ request: {}, url, match: url.pathname.match(route.pattern), response: { setHeader: (n, v) => { headers[n] = v } },
      context: { authMode: 'enforced', session: { role: 'owner', accountKind: 'human' }, otterIndex: index, paperDictionary: { otter: { senseEntries }, otterStatus: () => 'ready' },
        sendJson: (_r, st) => Object.assign(sent, { status: st }) } })
    assert.equal(sent.status, status, `${code}: ${status}`)
    assert.equal(headers['retry-after'], status === 503 && code !== 'OTTER_INSIGHTS_HALTED' ? '1' : undefined)
  }
  // 两份义项投影（词典重载前后）同时在送：各送各的，请求都答，不互相抢着重送（审查 Must Fix）。
  {
    const client = createInsightsWorkerClient({ rootDir: root, logger: { info() {}, warn: console.warn } })
    const a = senseProjectionOf(senseEntries)
    // 新投影（词典重载后）：词头改了，能分出回的是哪一份。旧的那份故意慢一点到。
    const b = senseProjectionOf(new Map([...senseEntries].map(([id, entry]) => [id, { ...entry, headword: `${entry.headword}-new` }])))
    const slowA = new Promise(resolve => setTimeout(() => resolve(a), 50))
    const calls = [slowA, b, slowA, b].map(senses => client.call(index, 'senseQueuePaper', { paperId: 'paper-mock-queue' }, { senses }))
    const settled = await Promise.race([Promise.all(calls), new Promise((_, reject) => setTimeout(() => reject(new Error('stuck')), 15_000).unref())])
    assert(settled.every(value => value.status === 200), 'every call answers while two projections race')
    // 之后带新投影的调用必须按新投影算（worker 最后收到的是最后发起的那一份）。
    const later = await client.call(index, 'senseQueuePaper', { paperId: 'paper-mock-queue' }, { senses: b })
    const body = JSON.parse(Buffer.from(later.body).toString('utf8'))
    assert(Object.values(body.entries).every(entry => entry.headword.endsWith('-new')), 'a later call with the new projection is answered with it')
    await client.stop()
  }
  // BUB-567：一份大卷的清单分步算。算到一半来的点词先答（100 ms 内，早于清单），中途有判义写进来，清单仍是开始那一刻的
  // 样子，和不让出时逐字节相同。防住的错误：清单一口气占住 worker 0.7 s，点词等到超时，卡片没有本文义。
  {
    const paperId = 'paper-mock-large'
    const large = paperFor(paperId, 'mock')
    const sentences = 'We look forward to the leaves. Address it 😀 now. The sky left “the address” with a zorbling problem. '
    large.groups[0].passage.paragraphs = Array.from({ length: 24 }, (_, at) => ({ paragraphId: `block:${paperId}:reading-a:${at + 1}`,
      text: sentences.repeat(40).trim() }))
    indexPaper(index, large, { match, matcherVersion: 'test-1' })
    const client = createInsightsWorkerClient({ rootDir: root, logger: { info() {}, warn: console.warn } })
    const senses = senseProjectionOf(senseEntries)
    const options = { priority: readSensePriority(root) }
    const sync = args => JSON.stringify(queuePage(pendingForPaper(index, senseEntries, paperId, { ...options, strays: args.strays === true }), args))
    const textOf = value => Buffer.from(value.body).toString('utf8')
    const block = index.db.prepare('SELECT group_id, locator, block_key, block_hash FROM block WHERE paper_id = ? LIMIT 1').get(paperId)
    const point = { paperId, staff: true, spans: [{ groupId: block.group_id, locator: block.locator, from: 0, to: 40 }] }
    // 先热身：worker 起来、义项送到。
    await client.call(index, 'senseQueuePaper', { paperId: 'paper-mock-queue' }, { senses })
    const half = JSON.parse(sync({})).items[3000]
    const cursor = JSON.parse(Buffer.from(JSON.parse(sync({ limit: 700 })).nextCursor, 'base64url').toString('utf8'))
    for (const args of [{}, { strays: true }, { kind: 'word' }, { kind: 'phrase', limit: 50 }, { kind: 'word', limit: 700, cursor }]) {
      const expected = sync(args)
      const done = []
      const list = client.call(index, 'senseQueuePaper', { paperId, ...args }, { senses }).then(value => { done.push('list'); return value })
      await new Promise(resolve => setTimeout(resolve, 30))
      const asked = performance.now()
      const at = await client.call(index, 'otterAt', point)
      const waited = performance.now() - asked
      done.push('point')
      assert.equal(at.state, 'ok')
      assert(at.spans[0].rows.length > 0)
      const value = await list
      assert.deepEqual(done, ['point', 'list'], 'a word lookup sent halfway is answered before the list')
      assert(waited < 100, `the lookup waited ${waited.toFixed(0)} ms`)
      assert(value.timing.pauses > 1 && value.timing.ms > 0 && value.timing.worstSliceMs > 0, 'the answer carries the server time')
      assert(textOf(value) === expected, `stepped list = unstepped list, byte for byte (${JSON.stringify(args)})`)
    }
    // 中途写回一处判义：正在算的清单不变，下一次才少这一处。
    const before = sync({})
    const running = client.call(index, 'senseQueuePaper', { paperId }, { senses })
    await new Promise(resolve => setTimeout(resolve, 30))
    const written = await writeSenseRows(index, senseEntries, { source: 'agent', ruleVersion: 'step-test', rows: [{ paperId, blockKey: half.blockKey,
      sentence: half.sentence, start: half.start, end: half.end, entryId: half.candidates[0], senseId: `${half.candidates[0]}#s1`, blockHash: half.blockHash }] })
    assert.equal(written.accepted, 1)
    assert(textOf(await running) === before, 'a write-back halfway does not mix into the running list')
    assert(sync({}) !== before && textOf(await client.call(index, 'senseQueuePaper', { paperId }, { senses })) === sync({}), 'the next list has it')
    await client.stop()
    const routed = await paperCall({ otter: { senseEntries }, otterStatus: () => 'ready' })
    assert.match(routed.headers['server-timing'], /^total;dur=\d+, worker;dur=\d+, slice;dur=\d+$/)
    console.log('ok sense queue in steps: a lookup sent halfway is answered first, the list is byte-identical to the unstepped one, write-backs halfway stay out')
  }
  {
    // 总表的 stale 走 worker，只在 ?include=stale 时数；词典停用（没有 worker）或 worker 出错时是 null，总表照常出。
    const listCall = async (paperDictionary, query = '?include=stale', routes = queueRoutes) => {
      let payload
      const url = new URL(`http://x/api/paper-dictionary/sense-queue${query}`)
      await routes[0].handle({ request: {}, url, response: { setHeader() {} }, context: { authMode: 'open', otterIndex: index, paperDictionary,
        sendJson: (_response, _status, body) => { payload = body } } })
      return payload.papers
    }
    const skyAt = index.db.prepare("SELECT block_key, sentence, start_cp, end_cp FROM occurrence WHERE paper_id = 'paper-gaokao-2026-queue' AND entry_id = 'w:sky'").get()
    index.writeSenseAnnotations([{ paperId: 'paper-gaokao-2026-queue', blockKey: skyAt.block_key, sentence: skyAt.sentence, start: skyAt.start_cp,
      end: skyAt.end_cp, entryId: 'w:sky', senseId: 'w:sky#s1' }], { source: 'single-sense', ruleVersion: 'single-sense-v1' })
    const grownSky = new Map([...senseEntries, senseEntry('w:sky', 2)])
    let counted = await listCall({ otter: { senseEntries: grownSky }, otterStatus: () => 'ready' })
    assert.deepEqual(counted.filter(paper => paper.stale).map(paper => [paper.paperId, paper.stale]), [['paper-gaokao-2026-queue', 1]])
    counted = await listCall({ otterStatus: () => 'disabled' })
    assert(counted.every(paper => paper.stale === null))
    const calls = []
    const down = createSenseQueueRoutes({ rootDir: root, logger: { info() {}, warn() {} }, insights: { call: async (_index, op) => { calls.push(op); throw new Error('timeout') } } })
    const ready = { otter: { senseEntries: grownSky }, otterStatus: () => 'ready' }
    counted = await listCall(ready, '', down)
    assert(counted.length && counted.every(paper => paper.stale === null) && calls.length === 0, 'the plain list does not wait for the worker')
    counted = await listCall(ready, '?include=stale', down)
    assert(counted.length && counted.every(paper => paper.stale === null) && calls.length === 1, 'a worker error answers null, not a failed list')
    console.log('ok sense queue: rows of an entry that gained a sense come back for the Agent only, counted per paper')
  }
  for (const query of ['?kind=noun', '?limit=0', '?limit=5001', '?limit=x', '?cursor=bad']) {
    assert.equal((await paperCall({ otter: { senseEntries }, otterStatus: () => 'ready' }, query)).status, 400, query)
  }
  for (const status of ['loading', 'failed']) {
    const busy = await paperCall({ otter: null, otterStatus: () => status })
    assert.equal(busy.status, 503, `${status}: 503`)
    assert.equal(busy.headers['retry-after'], '1', `${status}: retry-after`)
  }
  const disabled = await paperCall({ otter: null, otterStatus: () => 'disabled' })
  assert.equal(disabled.status, 200, 'dictionary switched off: the route reads the entries itself')
  console.log('ok sense queue routes: entries from the loaded dictionary, 503 + retry-after while it loads or failed; the paper list comes from the worker, kind/limit/cursor pages add up to the whole list, write-backs between pages skip nothing')

  // ---- strays（规划 12-16，侧表每日增量）：只要正文和选项的游离词，原句按句去重 ----
  {
    indexPaper(index, { ...paperFor('paper-mock-strays', 'mock', 'Tom will address the sky. Tom left.'),
      groups: [{ groupId: 'group:paper-mock-strays:reading-a', groupType: 'reading',
        passage: { paragraphs: [{ paragraphId: 'block:paper-mock-strays:reading-a:1', text: 'Tom will address the sky. Tom left.' }] },
        questions: [{ questionId: 'question:paper-mock-strays:21', number: 21, stem: 'Where did Zed go?',
          options: [{ label: 'A', text: 'Home quickly.' }], answer: 'A' }] },
      { groupId: 'group:paper-mock-strays:grammar-fill', groupType: 'grammar-fill',
        passage: { paragraphs: [{ paragraphId: 'block:paper-mock-strays:grammar-fill:1', text: 'The sky __56__ (be) blue.' }] },
        questions: [{ questionId: 'question:paper-mock-strays:56', number: 56, stem: '', options: [], answer: 'Qux' }] }] },
    { match, matcherVersion: 'test-1' })
    assert.equal(pendingForPaper(index, senseEntries, 'paper-mock-strays').strays, undefined, 'no strays unless asked for')
    const whole = pendingForPaper(index, senseEntries, 'paper-mock-strays', { strays: true })
    const folds = whole.strays.map(stray => stray.fold)
    for (const want of ['tom', 'will', 'home', 'quickly']) assert(folds.includes(want), `stray ${want} from passage/option is listed`)
    for (const not of ['zed', 'where', 'qux']) assert(!folds.includes(not), `stray ${not} from a stem or an answer is left out`)
    assert(whole.strays.every(stray => stray.role === 'passage' || stray.role === 'option'))
    const sentenceKeys = whole.sentences.map(row => `${row.blockKey}#${row.sentence}`)
    assert.equal(new Set(sentenceKeys).size, sentenceKeys.length, 'sentences are deduplicated')
    for (const stray of whole.strays) {
      const row = whole.sentences.find(item => item.blockKey === stray.blockKey && item.sentence === stray.sentence)
      assert(row, 'every stray has its sentence')
      assert.equal([...row.sentenceText].slice(stray.start, stray.end).join('').toLowerCase(), stray.surface.toLowerCase(),
        `start/end are code points into sentenceText (${stray.surface})`)
    }
    const toms = whole.strays.filter(stray => stray.fold === 'tom')
    assert.equal(toms.length, 2)
    assert.equal(whole.sentences.find(row => row.sentence === toms[1].sentence && row.blockKey === toms[1].blockKey).sentenceText, 'Tom left.')
    const first = queuePage(whole, { limit: 1, kind: null, cursor: null })
    assert.deepEqual(first.strays, whole.strays, 'strays ride on the first page')
    const second = queuePage(whole, { limit: 1, kind: null, cursor: JSON.parse(Buffer.from(first.nextCursor, 'base64url').toString('utf8')) })
    assert.equal(second.strays, undefined, 'later pages carry no strays')
    // 路由：include=strays 才给（worker 里读），别的 include 值 400。
    const asked = await paperCall({ otter: { senseEntries }, otterStatus: () => 'ready' }, '?include=strays', 'paper-mock-strays')
    assert.equal(asked.status, 200)
    assert.deepEqual(asked.payload.strays, JSON.parse(JSON.stringify(whole.strays)), 'include=strays: the worker returns the strays')
    const plain = await paperCall({ otter: { senseEntries }, otterStatus: () => 'ready' }, '', 'paper-mock-strays')
    assert.equal(plain.payload.strays, undefined, 'without include the route returns no strays')
    assert.equal(plain.payload.sentences, undefined)
    assert.equal((await paperCall({ otter: { senseEntries }, otterStatus: () => 'ready' }, '?include=all', 'paper-mock-strays')).status, 400)
    console.log('ok strays: only with include=strays; passage and option only, sentences deduplicated, first page only')
  }

  // ---- shared homograph forms stay complete against the real entry data ----
  const real = readMatchEntries(root)
  const shared = readSharedForms(root)
  assert.deepEqual(sharedFormProblems(real, shared), [], 'every homograph is in shared-forms.json forms or exclusive')
  const extra = new Map(real)
  extra.set('w:zz-test', { entryId: 'w:zz-test', kind: 'word', headword: 'zz-test', variants: [], lists: ['3000'], forms: [] })
  extra.set('w:zz-base', { entryId: 'w:zz-base', kind: 'word', headword: 'zz-base', variants: [], lists: ['3000'],
    forms: [{ form: 'zz-test', tags: [] }] })
  assert(sharedFormProblems(extra, shared).some(problem => problem.includes('zz-test')),
    'a new homograph in entry data is reported')
  assert(findHomographs(real).has('found'))
  // 两个词条共有、又都不是词头的词形要登记过（ski 误标的 skies 就是这样漏的）；sole 的只归列出的那个。
  extra.set('w:zz-other', { entryId: 'w:zz-other', kind: 'word', headword: 'zz-other', variants: [], lists: ['3000'], forms: [{ form: 'zz-both', tags: [] }] })
  extra.get('w:zz-base').forms.push({ form: 'zz-both', tags: [] })
  assert(sharedFormProblems(extra, shared).some(problem => problem.includes('词形 zz-both')))
  assert(!sharedFormProblems(extra, { ...shared, contested: new Map([...shared.contested, ['zz-both', ['w:zz-base', 'w:zz-other']]]) }).some(problem => problem.includes('zz-both')))
  assert(sharedFormProblems(extra, { ...shared, sole: new Map([['zz-both', ['w:zz-test']]]) }).some(problem => problem.startsWith('sole 的 zz-both')))
  assert.deepEqual(real.sharedForms.ads, ['w:ad'], 'a sole form reaches the matcher')
  const pointedProblems = rows => sharedFormProblems(real, { ...shared, pointed: rows })
  assert.equal(pointedProblems([{ entry: 'w:zz-none', surfaces: ['ZZ'] }]).length, 1)
  assert.equal(pointedProblems([{ entry: 'w:led', surfaces: ['LED'] }, { entry: 'w:lead', surfaces: ['LED'], when: ['\\d', '¶('] }]).length, 3)
  // BUB-561: withdrawing the base-verb senses leaves some homographs (swimming, disappointed) with one sense. A shared
  // form still has a rival entry, so it is never judged as single-sense, and the packet offers no withdrawn sense.
  {
    const fileEntries = new Map([...new Set([...shared.forms.values()].flat())].map(id =>
      [id, JSON.parse(readFileSync(path.join(root, 'server/paper-dictionary/otter-data/entries', `${id.replace(':', '-')}.json`), 'utf8'))]))
    const { moves } = JSON.parse(readFileSync(path.join(root, 'server/paper-dictionary/otter-data/sense-moves.json'), 'utf8'))
    const sharedForms = [...shared.forms].filter(([, ids]) => ids.some(id => fileEntries.get(id).senses.length === 1))
    assert(sharedForms.some(([form]) => form === 'swimming') && sharedForms.some(([form]) => form === 'disappointed'))
    const probe = openOtterIndex({ filePath: path.join(directory, 'otter-shared.sqlite'), now: () => Date.UTC(2026, 11, 21) })
    const sharedEntries = new Map([...real].filter(([id]) => fileEntries.has(id)))
    sharedEntries.sharedForms = real.sharedForms
    probe.syncEntries(sharedEntries)
    indexPaper(probe, paperFor('paper-mock-shared', 'mock', sharedForms.map(([form]) => `They saw ${form} there.`).join(' ')),
      { match: createIndexMatcher(sharedEntries), matcherVersion: 'test-1' })
    const { items } = pendingForPaper(probe, fileEntries, 'paper-mock-shared')
    for (const [form, ids] of sharedForms) {
      const item = items.find(row => row.surface === form)
      assert.deepEqual([...(item?.candidates ?? [])].sort(), [...ids].sort(), `${form}: every shared entry is a candidate`)
      assert.equal(item.singleSense, null, `${form} has rival entries, so it is not judged as single-sense`)
      for (const id of item.candidates) assert(!fileEntries.get(id).senses.some(sense => Object.hasOwn(moves, sense.senseId)), `${form}: no withdrawn sense offered`)
    }
    probe.close()
    console.log(`ok shared forms with a one-sense entry stay out of single-sense: ${sharedForms.length} forms`)
  }
  console.log('ok shared homograph forms cover the entry data')
  index.close()
} finally {
  rmSync(directory, { recursive: true, force: true })
}

// 近邻复核 review-2：不一致的按盲裁算，两说都通算可接受，挂错词条单列；7 天滚动合计决定停用，单日 < 85% 立即停。
{
  const { reviewVerdict, rollingDecision } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const key = [0, 1, 2, 3, 4, 5].map(idx => ({ idx, senseId: 'w:x#s1', minority: idx === 3 }))
  const answers = new Map([[0, 'w:x#s1'], [1, 'w:x#s2'], [2, 'w:x#s2'], [3, 'w:x#s2'], [4, 'MATCH'], [5, 'UNSURE']])
  const rulings = new Map([[1, { verdict: 'A', neighborSide: 'A' }], [2, { verdict: 'both', neighborSide: 'B' }], [3, { verdict: 'A', neighborSide: 'B' }]])
  const { rows, ...verdict } = reviewVerdict(key, answers, rulings)
  assert.deepEqual(verdict, { rule: 'review-2', n: 4, wrong: 1, acceptable: 1, match: 1, skipped: 1, pending: 0, minorityN: 1, minorityWrong: 1, byEntry: {} })
  assert.equal(reviewVerdict(key, answers, new Map()).pending, 3, 'disputes wait for a ruling')
  const day = (n, wrong, minorityN = 0, minorityWrong = 0) => ({ n, wrong, minorityN, minorityWrong })
  // 一天 3 处分歧（94%）不停：7 天合计仍 ≥95%。
  assert.equal(rollingDecision([day(50, 1), day(50, 1), day(50, 3)], day(50, 3)).stop, false)
  assert.equal(rollingDecision([day(50, 3), day(50, 3)], day(50, 3)).stop, true)
  assert.equal(rollingDecision([day(500, 0), day(50, 8)], day(50, 8)).collapse, true, 'a single day under 85% stops at once')
  assert.equal(rollingDecision([day(200, 2, 20, 3)], day(200, 2, 20, 3)).stop, true, 'minority senses under 90% stop')
  console.log('ok neighbor review-2: adjudicated errors, 7-day rolling stop, daily floor')
}

// 停用一天只判一次，放在当天所有复核结算完之后；单义项直判复核单独一本账，不进 review-2 窗口（规划线程 12-19 定）。
{
  const { decideReviews, reviewRuleOf, SINGLE_REVIEW_RULE, AGENT_REVIEW_RULE } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  assert.equal(reviewRuleOf('single-sense'), SINGLE_REVIEW_RULE)
  assert.equal(reviewRuleOf('neighbor'), 'review-2')
  assert.equal(reviewRuleOf('agent'), AGENT_REVIEW_RULE)
  const now = new Date('2026-12-19T12:00:00Z')
  const row = (at, rule, n, wrong, minorityN = 0, minorityWrong = 0) => ({ at, rule, n, wrong, minorityN, minorityWrong })
  // 12-19 的情形：窗口里少数义 34/38，当天单义 10 处和近邻 50 处（少数义 8 处全对）。
  const results = [row('2026-12-15T11:00:00Z', 'review-2', 252, 7, 38, 4),
    row('2026-12-19T11:04:06Z', SINGLE_REVIEW_RULE, 10, 0), row('2026-12-19T11:04:10Z', 'review-2', 50, 1, 8, 0),
    row('2026-12-19T11:04:02Z', AGENT_REVIEW_RULE, 30, 1)]
  const first = decideReviews(results, [], { disabled: false }, { now })
  assert.equal(first.manifest.disabled, false, 'single-sense rows stay out of the neighbor window, and the day is judged as a whole')
  const nb = first.records.find(r => r.rule === 'review-2')
  assert.deepEqual([nb.today.n, nb.decision.window.minorityN, nb.action], [50, 46, 'keep'])
  // 只看到单义 10 处时（近邻还没结算），近邻今天没有复核，不判。
  const early = decideReviews(results.slice(0, 2), [], { disabled: false }, { now })
  assert.equal(early.records.find(r => r.rule === 'review-2').action, 'no-review-today')
  // 达到停用线就停；同一天第二次不再判。
  const bad = [...results, row('2026-12-19T11:30:00Z', 'review-2', 50, 10)]
  const stopped = decideReviews(bad, [], { disabled: false }, { now })
  assert.equal(stopped.manifest.disabled, true)
  assert.equal(decideReviews(bad, stopped.records, { disabled: false }, { now }).records.find(r => r.rule === 'review-2').action, 'already-decided')
  // --reenable：当天和 7 天都达标才开。
  const back = decideReviews(results, [], { disabled: true, disabledReason: 'x' }, { now, reenable: true })
  assert.deepEqual([back.manifest.disabled, back.manifest.disabledReason], [false, undefined])
  assert.equal(decideReviews(bad, [], { disabled: true }, { now, reenable: true }).manifest.disabled, true)
  console.log('ok review-decide: judged once a day after all settles; single-sense review kept out of review-2')
}

// 新义项自动挂起（指导验收 12-21）：没见过、样本不到 9 条的义项让整条不走近邻；满 9 条放回；一义变多义列出旧的单义项直判行。
{
  const { execFileSync } = await import('node:child_process')
  const { singleRowsToRecheck } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const code = `
import json, sys
sys.path.insert(0, 'scripts/paper-dictionary/sense-judge')
from sensehold import sense_holds
E = lambda e, *ids: {e: {'senses': [{'senseId': e + '#' + i} for i in ids]}}
lib = lambda s, n: [{'e': s.split('#')[0], 's': s}] * n
seen = {'w:old': ['w:old#s1', 'w:old#s2'], 'w:grew': ['w:grew#s1', 'w:grew#s2'], 'w:one': ['w:one#s1']}
ents = {**E('w:old', 's1', 's2', 'gone'), **E('w:grew', 's1', 's2', 'n'), **E('w:one', 's1', 'n'), **E('w:unlike', 's1', 's2')}
print(json.dumps([sense_holds(ents, lib('w:grew#n', n) + lib('w:unlike#s1', 40), seen, {'w:old#gone': None}) for n in (8, 9)]))`
  const [eight, nine] = JSON.parse(execFileSync(process.env.SENSE_PYTHON ?? 'python3', ['-I', '-c', code.replace("'scripts/paper", `'${process.cwd()}/scripts/paper`)], { encoding: 'utf8' }))
  const unlike = { 'w:unlike': ['w:unlike#s2'] }
  assert.deepEqual(eight, [{ 'w:grew': ['w:grew#n'], 'w:one': ['w:one#n'], ...unlike }, ['w:one'], { 'w:unlike': ['w:unlike#s1'] }], 'old zero-sample senses pass, new ones hold the entry')
  assert.deepEqual(nine, [{ 'w:one': ['w:one#n'], ...unlike }, ['w:one'], { 'w:grew': ['w:grew#n'], 'w:unlike': ['w:unlike#s1'] }], 'nine samples release the entry')
  const ledger = [{ source: 'single-sense', entryId: 'w:one', senseId: 'w:one#s1', anchor: { sentence: 1 }, sentenceText: 'a' },
    { source: 'agent', entryId: 'w:one', senseId: 'w:one#s1', anchor: { sentence: 2 }, sentenceText: 'b' }]
  const due = singleRowsToRecheck(['w:one'], { 'w:one': ['w:one#n'] }, ledger)
  assert.deepEqual(due.map(line => [line.entryId, line.newSense, line.rows.length]), [['w:one', 'w:one#n', 1]], 'only single-sense writes are listed')
  assert.deepEqual(singleRowsToRecheck(['w:one'], { 'w:one': ['w:one#n'] }, ledger, due), [], 'each new sense is listed once')
  console.log('ok new senses hold the entry until nine samples; old single-sense writes are listed once')
}

// 停用词条（manifest.heldEntries）的样本不进停用判断（规划 12-20）：结果行带 byEntry 的整条扣掉；没带的旧账按原数算。
{
  const { reviewVerdict, decideReviews, withoutHeld } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const key = [0, 1, 2, 3].map(idx => ({ idx, entryId: idx < 2 ? 'w:to' : 'w:but', senseId: `${idx < 2 ? 'w:to' : 'w:but'}#s1`, minority: idx !== 3 }))
  const answers = new Map([[0, 'w:to#s2'], [1, 'w:to#s1'], [2, 'w:but#s1'], [3, 'w:but#s1']])
  const verdict = reviewVerdict(key, answers, new Map([[0, { verdict: 'B', neighborSide: 'A' }]]))
  assert.deepEqual(verdict.byEntry, { 'w:to': { n: 2, wrong: 1, minorityN: 2, minorityWrong: 1 }, 'w:but': { n: 2, wrong: 0, minorityN: 1, minorityWrong: 0 } })
  const held = new Set(['w:to'])
  assert.deepEqual(withoutHeld({ n: 4, wrong: 1, minorityN: 3, minorityWrong: 1, byEntry: verdict.byEntry }, held),
    { n: 2, wrong: 0, minorityN: 1, minorityWrong: 0, byEntry: verdict.byEntry })
  assert.deepEqual(withoutHeld({ n: 4, wrong: 1, minorityN: 3, minorityWrong: 1 }, held), { n: 4, wrong: 1, minorityN: 3, minorityWrong: 1 }, 'old rows without byEntry count as they are')
  // 12-20 的情形：窗口少数义 33/37 停用；扣掉 w:to 的 2 错后过线，--reenable 能开。
  const now = new Date('2026-12-20T15:00:00Z')
  const results = [{ at: '2026-12-19T11:04:10Z', rule: 'review-2', n: 250, wrong: 7, minorityN: 37, minorityWrong: 4,
    byEntry: { 'w:to': { n: 4, wrong: 2, minorityN: 3, minorityWrong: 2 } } }, { at: '2026-12-20T14:55:22Z', rule: 'review-2', n: 3, wrong: 0, minorityN: 2, minorityWrong: 0 }]
  assert.equal(decideReviews(results, [], { disabled: false }, { now }).manifest.disabled, true, 'without heldEntries the window stops')
  const manifest = { disabled: true, heldEntries: [{ e: 'w:to' }] }
  const back = decideReviews(results, [], manifest, { now, reenable: true })
  assert.equal(back.manifest.disabled, false)
  assert.deepEqual(back.records.find(r => r.rule === 'review-2').decision.window, { n: 249, wrong: 5, minorityN: 36, minorityWrong: 2 })
  console.log('ok review-decide leaves heldEntries out of the window')
}

// Agent 题包：句号留整数锚点，加了【】的句子在 marked；锚点不完整的旧题包写回前就报错，不再整批被服务器静默拒收。
{
  const { packetItem, agentRow } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const item = { paperId: 'p', blockKey: 'b', sentence: 3, start: 4, end: 7, blockHash: 'h', surface: 'cat',
    sentenceText: 'The cat sat.', candidates: ['w:cat'] }
  const queue = { paper: { tier: 'mock' }, entries: { 'w:cat': { headword: 'cat',
    senses: [{ senseId: 'w:cat#s1', glossZh: '猫' }, { senseId: 'w:cat#s2', glossZh: '旧义', folded: true }] } } }
  const line = JSON.parse(JSON.stringify(packetItem(item, queue, 0)))
  assert.equal(line.sentence, 3, 'packet keeps the numeric sentence anchor')
  assert.equal(line.marked, 'The 【cat】 sat.')
  assert.deepEqual(line.entries[0].senses.map(sense => sense.senseId), ['w:cat#s1', 'w:cat#s2'], 'folded senses are shown after the open ones (BUB-509)')
  assert.deepEqual(agentRow(line, 'w:cat', 'w:cat#s1'), { paperId: 'p', blockKey: 'b', sentence: 3, start: 4, end: 7,
    blockHash: 'h', surface: 'cat', entryId: 'w:cat', senseId: 'w:cat#s1', sentenceText: 'The cat sat.' })
  assert.throws(() => agentRow({ ...line, sentence: 'The 【cat】 sat.' }, 'w:cat', 'w:cat#s1'), /sentence 不是整数/,
    'an old packet with a string sentence fails before write-back')
  console.log('ok agent packet keeps integer anchors; marked text in its own field')
}

// 短句和选项（rowClass）：答案行带着类别走，选项每一项都有结论才写这一题（指导验收线程 2026-12-26）。
{
  const { agentRow, optionGroupProblem } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const option = (start, group = '41', size = 4) => agentRow({ paperId: 'p', blockKey: 'b', sentence: 1, start, end: start + 1, blockHash: 'h',
    surface: 'a', sentenceText: 'a', rowClass: 'cloze-option', optionGroup: group, optionGroupSize: size }, 'w:a', 'w:a#s1')
  assert.equal(option(0).rowClass, 'cloze-option')
  assert.equal(optionGroupProblem([0, 1, 2, 3].map(start => option(start))), null)
  assert.match(optionGroupProblem([0, 1, 2].map(start => option(start))), /应有 4 处，实际 3 处/)
  assert.match(optionGroupProblem([option(0, '41', 1), option(1, '42', 2)]), /42 应有 2 处/)
  assert.match(optionGroupProblem([{ ...option(0), optionGroup: undefined }]), /缺 optionGroup/)
  assert.equal(optionGroupProblem([{ paperId: 'p', rowClass: 'short' }, { paperId: 'p' }]), null)
  // 接着写：写过的不重发，缺项的整题扣下，按上限切时不拆题。
  const { applyPlan } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const plain = start => ({ ...option(start), start: 100 + start, rowClass: undefined, optionGroup: undefined, optionGroupSize: undefined })
  const pack = [plain(0), option(0, '41', 2), option(1, '41', 2), plain(1), option(5, '42', 4)]
  const plan1 = applyPlan(pack, [], 2)
  assert.deepEqual([plan1.send, plan1.held, plan1.deferred], [[pack[0]], [pack[4]], [pack[1], pack[2], pack[3]]])
  const plan2 = applyPlan(pack, plan1.send)
  assert.deepEqual([plan2.send, plan2.already, plan2.deferred], [[pack[1], pack[2], pack[3]], 1, []])
  assert.deepEqual(applyPlan(pack, [pack[1]]).send, [pack[0], pack[2], pack[3]], 'a question cut mid-way is finished, not held')
  assert.equal(applyPlan([plain(0)], [{ ...plain(0), senseId: 'w:a#s2' }]).send.length, 1, 'a changed answer is sent again')
  // 缺一项：两个人都判没有合适义就写其余三项；没判、拿不准、只有一个人判 NONE、短语答 NONE 的整题不写。
  const { settledOptions } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const three = [0, 1, 2].map(start => option(start))
  const item = kind => ({ idx: 3, ...option(3), entries: [{ entryId: kind === 'phrase' ? 'w:a-b' : 'w:a', headword: kind === 'phrase' ? 'a b' : 'a', senses: [] }] })
  const planWith = (answers, kind = 'word') => applyPlan(three, [], Infinity, settledOptions(answers, new Map([[3, item(kind)]])))
  assert.deepEqual(planWith([{ idx: 3, pick: 'NONE', second: 'NONE' }]).send, three, 'three options go out when both readers find no sense for the fourth')
  assert.deepEqual(planWith([{ idx: 3, pick: 'NONE', second: 'NONE' }, { idx: 3, pick: 'NONE', second: 'NONE' }]).send, three, 'a repeated answer counts once')
  for (const [why, answers, kind] of [['not judged', []], ['unsure', [{ idx: 3, pick: 'UNSURE', second: 'NONE' }]], ['one reader only', [{ idx: 3, pick: 'NONE' }]],
    ['readers disagree', [{ idx: 3, pick: 'NONE', second: 'w:a#s1' }]], ['phrase NONE', [{ idx: 3, pick: 'NONE', second: 'NONE' }], 'phrase']]) {
    const plan = planWith(answers, kind)
    assert.deepEqual([plan.send, plan.held], [[], three], `${why}: the whole question stays held`)
  }
  assert.deepEqual(applyPlan([...three, plain(0)]).send, [plain(0)], 'other rows still go out')
  console.log('ok option rows go out once every option is settled; short rows keep their class')
}

// 短语和里面的单词（指导验收 2026-12-22）：短语判误配 → 单词回到待判、卷重读；短语判成义项 → 单词行不写。
{
  const { doneAfterRelease, unexplainedPhraseWords, splitInsidePhrase, judgedPhraseSpans, autoSweptPapers } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const done = [{ paperId: 'a', at: '2026-12-22T01:00:00Z' }, { paperId: 'b', at: '2026-12-22T03:00:00Z' }, { paperId: 'c', at: '2026-12-22T01:00:00Z' }]
  const release = [{ paperId: 'a', at: '2026-12-22T02:00:00Z', release: true, reason: 'phrase-none' },
    { paperId: 'b', at: '2026-12-22T02:00:00Z', release: true, reason: 'phrase-none' }, { paperId: 'c', at: '2026-12-22T02:00:00Z', release: true }]
  assert.deepEqual(doneAfterRelease(done, release).map(line => line.paperId), ['b', 'c'], 'a paper released after it was written is read again')
  assert.deepEqual([...autoSweptPapers([{ paperId: 'a', at: '2026-12-22T01:00:00Z' }, release[0]], [], Date.parse('2026-12-22T04:00:00Z'))], [])
  const at = (start, end) => ({ paperId: 'p', blockKey: 'b', sentence: 1, start, end })
  const skip = [{ ...at(0, 7), pick: 'NONE' }, { ...at(20, 27), pick: 'UNSURE' }]
  assert.deepEqual(unexplainedPhraseWords(skip, [at(0, 4), at(5, 7), at(10, 12), at(20, 24)], row => row.start === 5 ? 'proper-name' : null), [at(0, 4)])
  const spans = judgedPhraseSpans({ phraseIds: new Set(['w:take-up']), ledgerLines: [{ paperId: 'p', entryId: 'w:take-up', senseId: 'w:take-up#s1', anchor: at(0, 7) }] })
  const rows = [{ ...at(0, 4), entryId: 'w:take' }, { ...at(10, 14), entryId: 'w:take' }]
  assert.deepEqual(splitInsidePhrase(rows, spans), { keep: [rows[1]], inside: [rows[0]] })
  console.log('ok a misfit phrase releases its words; words inside a judged phrase are not written')
}

// 每日判义按「线上还空着的实词」触发，只判不写（指导验收 2026-12-26）。
{
  const { filledPlaces, openPlan, stillWaiting, dropWaiting, settleBooks, stillPending, placeKey } = await import('./paper-dictionary/sense-judge/openPlaces.mjs')
  const { openPaperItems, openPicks, heldTooLong } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const paper = (paperId, pendingContent, versionName = 'v1') => ({ paperId, tier: 'gaokao', versionName, pendingContent })
  const place = (start, end, entryId, more = {}) => ({ paperId: 'p', blockKey: 'b', sentence: 1, start, end, blockHash: 'h', surface: entryId.slice(2),
    candidates: [entryId], sentenceText: 'they set up a fund and wait for the good news', role: 'passage', ...more })
  const senses = id => ({ headword: id.slice(2), kind: id === 'w:set-up' ? 'phrase' : 'word', senses: [{ senseId: `${id}#s1`, glossZh: '义' }] })
  // 要不要读：没读过、版本变了（数量没变也读）、多出来、留空的词条换了义项；没变、变少、服务还在数的不读。
  const line = (paperId, settled, more) => ({ paperId, versionName: 'v1', settled, ...more })
  const plan = openPlan([paper('new', 3), paper('same', 3), paper('version', 3, 'v2'), paper('more', 4), paper('less', 2), paper('counting', null),
    paper('sense', 1), paper('zero', 0), paper('wait', 6)], { sensesOf: () => 'a,b', settled: [line('same', 9), line('same', 3), line('version', 3), line('more', 3),
    line('less', 3), line('counting', 3), line('sense', 1, { senses: { 'w:x': 'a' } }), line('wait', 2)],
  waiting: [{ paperId: 'wait', rows: 1, covers: 2 }, { paperId: 'wait', rows: 1 }] })
  assert.deepEqual(plan.map(row => [row.paperId, row.why, row.fresh]), [['new', 'first', 3], ['same', 'same', 0], ['version', 'version', 0], ['more', 'more', 1],
    ['less', 'fewer', 0], ['counting', 'counting', 0], ['sense', 'senses', 0], ['zero', 'empty', 0], ['wait', 'same', 0]])
  // 一份卷：短语出题，里面的 set、up 先不出；gap 外的词照常；虚词不算。
  const queue = { paper: { paperId: 'p', tier: 'gaokao' }, readAt: '2026-12-27T00:00:00.000Z',
    entries: Object.fromEntries(['w:set-up', 'w:set', 'w:up', 'w:fund', 'w:good', 'w:and'].map(id => [id, senses(id)])),
    items: [place(5, 11, 'w:set-up'), place(5, 8, 'w:set'), place(9, 11, 'w:up'), place(14, 18, 'w:fund'), place(19, 22, 'w:and'), place(36, 40, 'w:good')] }
  const functionWords = new Set(['w:and', 'w:up'])
  const { items, books } = openPaperItems(queue, { functionWords })
  assert.deepEqual(items.map(item => item.surface), ['set-up', 'fund', 'good'])
  assert(items.every(item => item.readAt === queue.readAt))
  assert.deepEqual(books.map(row => row.state), ['asked', 'inside', 'asked', 'asked'], 'function words are not on the books')
  const [phrase, fund, good] = items.map(placeKey)
  const count = picks => { const { settled, open, waiting } = settleBooks(books, new Map(picks)); return [settled, open, [...waiting.values()].reduce((sum, row) => sum + row.rows + row.covers, 0)] }
  assert.deepEqual(count([[phrase, 'w:set-up#s1'], [fund, 'NONE'], [good, 'w:good#s1']]), [1, 0, 3], 'a judged phrase takes its words along')
  assert.deepEqual(count([[phrase, 'NONE'], [fund, 'UNSURE'], [good, 'w:good#s1']]), [2, 1, 1], 'a misfit phrase leaves its words to be judged')
  assert.deepEqual(count([[phrase, 'UNSURE'], [good, 'w:good#s1']]), [2, 1, 1], 'an unanswered place is not settled')
  // 判好没写的短语：下次它和它的固定词都不出题。写回以后不再算等写；早先写过又清掉重判的照样算。
  const waiting = [{ ...items[0], at: '2026-12-27T01:00:00Z', pick: 'w:set-up#s1', phrase: true, rows: 1, covers: 1 }]
  assert.deepEqual(dropWaiting(queue, waiting).items.map(item => item.surface), ['fund', 'and', 'good'])
  assert.deepEqual(openPaperItems(queue, { functionWords, waiting }).books.map(row => row.state), ['asked', 'asked'])
  const ledger = at => [{ at, anchor: items[0] }]
  assert.equal(stillWaiting(waiting, ledger('2026-12-26T00:00:00Z')).length, 1)
  assert.equal(stillWaiting(waiting, ledger('2026-12-27T02:00:00Z')).length, 0)
  assert.equal(stillWaiting([...waiting, { ...waiting[0], dropped: true }]).length, 0)
  // 按处比：留空的 3 处标了专名，同时新添 3 处空位，行数没变也要读；已标专名的不再算账上的。旧账没有逐处的键，也减得掉。
  {
    const spot = start => ({ paperId: 'p', blockKey: 'b', sentence: 1, start, end: start + 3, blockHash: 'h' })
    const old = [0, 10, 20, 30].map(start => ({ key: placeKey(spot(start)), rows: 1, entryIds: ['w:x'], state: 'settled' }))
    const at = '2026-12-27T00:00:00Z'
    const { settled, places } = settleBooks(old, new Map())
    assert.deepEqual([settled, Object.keys(places).length], [4, 4])
    const named = [0, 10, 20].map(start => ({ ...spot(start), state: 'written', at: '2026-12-27T09:00:00Z' }))
    const why = (book, pending, names, ledger = []) => {
      const [row] = openPlan([paper('p', pending)], { settled: [{ at, paperId: 'p', versionName: 'v1', ...book }], filled: filledPlaces(names, ledger) })
      return [row.why, row.fresh]
    }
    for (const book of [{ settled, places }, { settled }]) {
      assert.deepEqual(why(book, 4, named), ['more', 3], 'three names marked, three new places')
      assert.deepEqual(why(book, 1, named), ['same', 0])
      assert.deepEqual(why(book, 4, named.map(line => ({ ...line, state: 'waiting' }))), ['same', 0], 'a name not yet written still counts')
    }
    assert.deepEqual(why({ settled, places }, 4, [{ ...spot(90), state: 'written', at: '2026-12-27T09:00:00Z' }]), ['same', 0], 'a name off the books changes nothing')
    assert.deepEqual(why({ settled, places }, 4, [], [{ at: '2026-12-27T09:00:00Z', anchor: spot(30) }]), ['more', 1], 'a place written later is off the books')
    // 读进来：三处新空位都出题，已有结论的、按规则不判的、等写的不重复出。
    const fresh = openPaperItems({ ...queue, items: [...queue.items, place(24, 28, 'w:wait'), place(29, 32, 'w:for')],
      entries: { ...queue.entries, 'w:wait': senses('w:wait'), 'w:for': senses('w:for') } }, { functionWords: new Set(['w:and', 'w:up', 'w:for']), waiting })
    assert.deepEqual(fresh.items.map(item => item.surface), ['fund', 'good', 'wait'])
  }
  // 写之前重读：离开待判的、块指纹变了的不写。
  const rows = [{ ...items[1], pick: 'w:fund#s1' }, { ...items[2], blockHash: 'old', pick: 'w:good#s1' }]
  assert.deepEqual(stillPending(rows, [{ paperId: 'p', items: queue.items }]).keep.map(row => row.surface), ['fund'])
  // 完形按题：漏一项整题没结论，拿不准一项整题留空，「没有合适义」要两个人。
  const options = [0, 1].map(idx => ({ ...items[1], idx, start: idx, rowClass: 'cloze-option', optionGroup: 'q1' }))
  const picksOf = answers => [...openPicks(options, answers, options.map(item => ({ ...item, senseId: 'w:fund#s1' }))).values()]
  assert.deepEqual(picksOf([{ idx: 0, pick: 'w:fund#s1' }]), [])
  assert.deepEqual(picksOf([{ idx: 0, pick: 'w:fund#s1' }, { idx: 1, pick: 'UNSURE' }]), ['UNSURE', 'UNSURE'])
  assert.deepEqual(picksOf([{ idx: 0, pick: 'w:fund#s1' }, { idx: 1, pick: 'NONE' }]), [])
  assert.deepEqual(picksOf([{ idx: 0, pick: 'w:fund#s1' }, { idx: 1, pick: 'NONE', second: 'NONE' }]), ['w:fund#s1', 'NONE'])
  // 盲审：抽 10%、至少 20 处；不一致的挑出来，漏答报错。
  const { openReviewResult, openReviewSize, openReviewSample, differKey } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  assert.deepEqual([7, 100, 1500].map(openReviewSize), [7, 20, 150])
  const sample = [{ idx: 0 }, { idx: 1 }]
  const mine = [{ idx: 0, pick: 'a' }, { idx: 1, pick: 'NONE' }]
  assert.deepEqual(openReviewResult(sample, mine, [{ idx: 0, pick: 'a' }, { idx: 1, pick: 'b' }]), { sampled: 2, differ: [1], unsettled: [], agreement: 0.5 })
  // 上次不一致的必进盲审，不占名额；还不一致算拿不准，不算进一致率。卷重发、词条换了义项，旧账对不上。
  const many = Array.from({ length: 30 }, (_, idx) => ({ idx }))
  const drawn = openReviewSample(many, item => item.idx < 3, 'seed')
  assert.deepEqual([drawn.length, drawn.filter(item => item.again).map(item => item.idx)], [23, [0, 1, 2]])
  assert.deepEqual(openReviewResult([{ idx: 0 }, { idx: 1, again: true }], mine, [{ idx: 0, pick: 'a' }, { idx: 1, pick: 'b' }]), { sampled: 2, differ: [], unsettled: [1], agreement: 1 })
  assert.equal(new Set([['v1', 'a'], ['v2', 'a'], ['v1', 'a,b']].map(([version, ids]) => differKey(items[1], version, () => ids))).size, 3)
  assert.throws(() => openReviewResult(sample, mine, [{ idx: 0, pick: 'a' }]), /1 处没答/)
  assert.deepEqual(heldTooLong([{ e: 'w:a', at: '2026-11-01' }, { e: 'w:b', at: '2026-12-18' }], Date.parse('2026-12-27')), ['w:a'])
  console.log('ok open places: a paper is read when its version, its count or its senses changed; judged places wait for the write')
}

// 每日判义顺带认专名（BUB-564）：两人盲判，不一致的交第三人；普通词退回判词义；题干和选项里的缩写不带全称。
{
  const { NAME_BATCH_ROWS, latestNames, nameAnswer, nameBatches, nameItems, nameRow, nameWords, settleNames, writtenNames } = await import('./paper-dictionary/sense-judge/openNames.mjs')
  const { openPaperItems, writeNames } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const { placeKey } = await import('./paper-dictionary/sense-judge/openPlaces.mjs')
  const text = 'the wolf Green Hill met ILL staff and Rose'
  const block = kind => JSON.stringify(['g', kind, 'x'])
  const at = (surface, kind = 'paragraph', more = {}) => ({ paperId: 'p', blockKey: block(kind), sentence: 1, start: text.indexOf(surface), end: text.indexOf(surface) + surface.length,
    blockHash: 'h', surface, sentenceText: text, marked: text, tier: 'mock', entries: [{ entryId: `w:${surface.toLowerCase()}`, headword: surface.toLowerCase(), senses: [] }], ...more })
  const green = at('Green')
  const packet = [{ ...at('Rose'), idx: 0 }, { ...at('ILL'), idx: 1 }, { ...at('ILL', 'option', { rowClass: 'cloze-option' }), idx: 2 }, { ...at('staff'), idx: 3 }]
  const answers = [{ idx: 0, pick: 'NONE', name: true }, { idx: 1, pick: 'NONE', name: true }, { idx: 2, pick: 'NONE', name: true }, { idx: 3, pick: 'NONE' }]
  const items = nameItems([green, green], packet, answers, new Map())
  assert.deepEqual(items.map(item => [item.idx, item.surface]), [[0, 'Green'], [1, 'Rose'], [2, 'ILL']], 'cloze options and missing senses are not names')
  assert.deepEqual(nameItems([green], packet, answers, latestNames([{ ...green, state: 'waiting' }])).map(item => item.surface), ['Rose', 'ILL'])
  assert.throws(() => nameItems([], packet, [{ idx: 0, pick: 'w:rose#s1', name: true }], new Map()), /NONE/)
  // 答案写不进去的当场报错；题干、选项里的缩写丢掉全称；整名和点到的词一样就不写。
  const full = { kind: 'abbr', full: 'Inter-Library Loan', fullFrom: 'text' }
  assert.deepEqual(nameAnswer(at('ILL'), full), full)
  assert.deepEqual([nameAnswer(at('ILL', 'question'), full), nameAnswer(green, { kind: 'place', whole: 'Green' })], [{ kind: 'abbr' }, { kind: 'place' }])
  for (const bad of [undefined, { kind: 'river' }, { kind: 'place', whole: 'Green Hills' }, { kind: 'org', full: 'x', fullFrom: 'text' }, { kind: 'abbr', full: 'x' }]) assert.throws(() => nameAnswer(green, bad))
  const first = [{ idx: 0, kind: 'place', whole: 'Green Hill' }, { idx: 1, kind: 'word' }, { idx: 2, kind: 'abbr' }]
  const second = [{ idx: 0, kind: 'animal' }, { idx: 1, kind: 'word' }, { idx: 2, kind: 'org' }]
  assert.deepEqual(settleNames(items, first, second).disputed.map(item => item.idx), [0, 2])
  const { lines } = settleNames(items, first, second, [{ idx: 0, kind: 'animal' }, { idx: 2, kind: 'brand' }])
  assert.deepEqual(lines.map(line => [line.state, line.kind ?? null]), [['waiting', 'animal'], ['word', null], ['unsure', null]], 'a third answer nobody else gave settles nothing')
  // 普通词：规则当专名的，下次照常出词义题。
  const bill = { paperId: 'q', blockKey: block('paragraph'), sentence: 1, start: 4, end: 8, blockHash: 'h', surface: 'Bill', candidates: ['w:bill'], sentenceText: 'the Bill Please', role: 'passage' }
  const queue = { paper: { paperId: 'q', tier: 'mock' }, entries: { 'w:bill': { headword: 'bill', kind: 'word', senses: [{ senseId: 'w:bill#s1', glossZh: '账单' }] } },
    items: [{ ...bill, sentenceText: 'we saw our Bill Please again on the way home', start: 11, end: 15 }] }
  const read = words => { const { items: asked, names, books } = openPaperItems(queue, { functionWords: new Set(), words }); return [asked.length, names.length, books[0].state] }
  assert.deepEqual(read(new Set()), [0, 1, 'settled'])
  const word = { ...queue.items[0], paperId: 'q', state: 'word' }
  assert.deepEqual(read(nameWords(latestNames([word]))), [1, 0, 'asked'])
  assert.equal(nameWords(latestNames([word, { ...word, state: 'waiting' }])).size, 0, 'the last line counts')
  // 写：每批 ≤20 行，先预演再执行；拒收的记原因；拒收超过 5% 停在这一批；别的批次写的只占账。
  const many = latestNames([...Array.from({ length: NAME_BATCH_ROWS + 1 }, (_, start) => ({ ...lines[0], start, end: start + 1 })), { ...lines[0], start: 999, external: true }])
  const batches = nameBatches(many)
  assert.deepEqual(batches.map(batch => batch.length), [NAME_BATCH_ROWS, 1])
  assert.deepEqual(Object.keys(nameRow(lines[0])), ['paperId', 'blockKey', 'sentence', 'start', 'end', 'surface', 'blockHash', 'kind'])
  const run = async (refused, dryRun) => {
    const sent = []
    const saved = []
    const send = async body => { sent.push(body); const rejected = body.rows.slice(0, refused).map(row => ({ row, reason: 'blockHashMismatch' }))
      const rows = body.rows.length - rejected.length
      return body.dryRun ? { rows, digest: 'd', rejected } : { accepted: rows, rejected } }
    const result = await writeNames([batches[0]], { ruleVersion: 'name-x', reason: 'r', dryRun }, { send, waitSlot: async () => {}, record: () => {}, save: rows => saved.push(...rows) }).catch(error => error)
    return { sent, saved, result }
  }
  const wrote = await run(1, false)
  assert.deepEqual(wrote.sent.map(body => [body.dryRun ?? false, body.expect ?? null]), [[true, null], [false, { rows: NAME_BATCH_ROWS - 1, digest: 'd' }]])
  assert.deepEqual([wrote.result, wrote.saved.filter(line => line.state === 'dropped').map(line => line.reason)], [{ accepted: NAME_BATCH_ROWS - 1, rejected: { blockHashMismatch: 1 } }, ['blockHashMismatch']])
  const dry = await run(0, true)
  assert.deepEqual([dry.sent.length, dry.saved.length, dry.result.accepted], [1, 0, NAME_BATCH_ROWS])
  const stopped = await run(2, false)
  assert.match(stopped.result.message, /超过 5%/)
  assert.equal(stopped.saved.length, NAME_BATCH_ROWS, 'a stopped batch is still on the books')
  assert.deepEqual(writtenNames(batches[1], []).map(row => row.state), ['written'])
  assert.equal(new Set(batches.flat().map(placeKey)).size, NAME_BATCH_ROWS + 1)
  assert(NAME_BATCH_ROWS <= 40, 'a dry run holds the site for about a second at 300 rows')
  console.log('ok open names: two blind readers, a third for disputes, plain words go back to sense judging')
}

// 写回硬检查：提交了却 0 接受、或拒收 > 5% 就失败，带上服务端 reason 计数。
{
  const { writeBackProblem } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const rejected = n => Array.from({ length: n }, () => ({ reason: 'incomplete' }))
  assert.equal(writeBackProblem('agent', 0, 0, []), null, 'nothing sent is fine')
  assert.equal(writeBackProblem('agent', 100, 100, []), null)
  assert.equal(writeBackProblem('agent', 100, 95, rejected(5)), null, '5% exactly still passes')
  assert.match(writeBackProblem('agent', 434, 0, rejected(434)), /agent 提交 434 处、接受 0 处（incomplete 434）/)
  assert.match(writeBackProblem('neighbor', 100, 94, [...rejected(5), { reason: 'unknownSense' }]), /超过 5%（incomplete 5，unknownSense 1）/)
  assert.match(writeBackProblem('agent', 10, 0, []), /接受 0 处（无拒收原因）/, 'zero accepted fails even without reasons')
  assert.match(writeBackProblem('agent', 10, Number.NaN, []), /服务端没回接受数/, 'a reply without accepted fails')
  console.log('ok write-back health: zero accepted or >5% rejected fails with reasons')
}

// 判义先后：真题先，模拟卷已公开的、最近建索引的在前；自动额度 = 上限 − Agent 用量，7 天滚动不达标封顶 3000。
{
  const { queueOrder, autoBudget } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const paper = (paperId, tier, visibility, indexedAt, pending) => ({ paperId, tier, visibility, indexedAt, pending })
  const order = queueOrder([
    paper('mock-old-public', 'mock', 'public', '2026-12-01', 9000), paper('mock-staff', 'mock', 'staff', '2026-12-12', 9000),
    paper('gk-small', 'gaokao', 'public', '2026-12-01', 10), paper('mock-new-public', 'mock', 'public', '2026-12-10', 10),
    paper('gk-done', 'gaokao', 'public', '2026-12-12', 0), paper('gk-null', 'gaokao', 'public', '2026-12-12', null),
  ]).map(row => row.paperId)
  assert.deepEqual(order, ['gk-small', 'mock-new-public', 'mock-old-public', 'mock-staff'],
    'gaokao first, then public mocks by recency; finished or uncounted papers drop out')
  const healthy = { decision: { stop: false, agreement: 0.975 } }
  assert.deepEqual(autoBudget(5000, 876, healthy), { maxAuto: 4124, healthy: true, room: 4124 })
  assert.equal(autoBudget(5000, 876, { decision: { stop: false, agreement: 0.94 } }).maxAuto, 3000, 'below 95% keeps the 3000 cap')
  assert.equal(autoBudget(5000, 876, { decision: { stop: true, agreement: 0.96 } }).maxAuto, 3000, 'a stopped neighbor keeps the cap')
  assert.equal(autoBudget(5000, 876, null).maxAuto, 3000, 'no review record keeps the cap')
  assert.equal(autoBudget(5000, 4500, healthy).maxAuto, 500, 'never past the total cap')
  const { sentToday, ptDay } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const lines = [{ day: '2026-12-13', source: 'agent', rows: 876 }, { day: '2026-12-13', source: 'neighbor', rows: 2121 },
    { day: '2026-12-12', source: 'neighbor', rows: 5000 }]
  assert.deepEqual(sentToday(lines, '2026-12-13'), { total: 2997, agent: 876, neighbor: 2121 }, 'only the PT day counts')
  assert.equal(ptDay(new Date('2026-12-13T07:59:00Z')), '2026-12-12', 'PT day, not UTC')
  const { queueReadsLeft } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const reads = n => Array.from({ length: n }, (_, i) => ({ day: '2026-12-13', paperId: `p${i}` }))
  assert.equal(queueReadsLeft([...reads(5), { day: '2026-12-12', paperId: 'x' }], '2026-12-13'), 7)
  assert.equal(queueReadsLeft(reads(14), '2026-12-13'), 0, 'daily and phrases share 12 queue reads a day')
  const { recentlySwept } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const now = Date.parse('2026-12-20T11:00:00Z')
  assert.deepEqual([...recentlySwept([{ at: '2026-12-13T12:00:00Z', paperId: 'a' }, { at: '2026-12-13T10:00:00Z', paperId: 'b' }], now)], ['a'],
    'a swept paper is skipped for 7 days')
  await verifyPhraseSweep()
  await verifyJudgedPhraseFixedWords()
  // auto-swept（规划线程 12-16 定）：自动两路判光的卷 7 天不读；之后有 Agent 写回（release）或卷重建过（indexedAt 更晚）就提前放回。
  const { autoSweptPapers } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const auto = [{ at: '2026-12-16T11:00:00Z', paperId: 'gk-a' }, { at: '2026-12-16T11:00:00Z', paperId: 'gk-b' },
    { at: '2026-12-16T11:00:00Z', paperId: 'gk-c' }, { at: '2026-12-17T11:30:00Z', paperId: 'gk-b', release: true },
    { at: '2026-12-08T11:00:00Z', paperId: 'gk-old' }]
  const listed = [{ paperId: 'gk-a', indexedAt: '2026-12-15T18:00:00Z' }, { paperId: 'gk-c', indexedAt: '2026-12-16T19:00:00Z' }]
  assert.deepEqual([...autoSweptPapers(auto, listed, Date.parse('2026-12-18T11:00:00Z'))], ['gk-a'],
    'Agent rows (release) and a rebuild after the mark put papers back; marks expire after 7 days')
  assert.deepEqual([...autoSweptPapers([...auto, { at: '2026-12-18T10:00:00Z', paperId: 'gk-b' }], listed, Date.parse('2026-12-18T11:00:00Z'))].sort(),
    ['gk-a', 'gk-b'], 'a later mark wins over an earlier release')
  console.log('ok auto-swept: papers with nothing for the automatic paths sit out 7 days unless Agent rows or a rebuild change them')
  // Agent 题包（Owner 12-16 定虚词不判）：名单里的词条都在词条数据里；只要真题、跳过虚词、同组合并、义项只列一次。
  {
    const { agentSkipEntries, agentPackItems, groupedText } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
    const { readdirSync, readFileSync } = await import('node:fs')
    const skip = agentSkipEntries()
    const entryDir = path.join(root, 'server', 'paper-dictionary', 'otter-data', 'entries')
    const known = new Set(readdirSync(entryDir).filter(name => name.endsWith('.json'))
      .map(name => JSON.parse(readFileSync(path.join(entryDir, name), 'utf8')).entryId))
    assert.deepEqual([...skip].filter(id => !known.has(id)), [], 'every function word on the skip list is a dictionary entry')
    assert(skip.has('w:the') && skip.has('w:be') && !skip.has('w:have'), 'the/be skipped, have still judged')
    const senses = id => [{ senseId: `${id}#s1`, pos: 'v.', glossZh: '义1' }, { senseId: `${id}#s2`, pos: 'v.', glossZh: '义2', folded: true }]
    const row = (idx, entryId, tier = 'gaokao', start = idx) => ({ idx, paperId: 'p', blockKey: 'b', sentence: 1, start, end: start + 1,
      blockHash: 'h', marked: `s${idx}`, sentenceText: `sentence number ${idx} here`, tier,
      entries: [{ entryId, headword: entryId.slice(2), senses: senses(entryId) }] })
    const packets = [[row(0, 'w:the'), row(1, 'w:make'), row(2, 'w:take'), row(3, 'w:make')],
      [row(0, 'w:make', 'mock', 40), row(1, 'w:make', 'gaokao', 1), row(2, 'w:take', 'gaokao', 50)]]
    const items = agentPackItems(packets, skip, 10)
    assert.deepEqual(items.map(item => [item.idx, item.entries[0].entryId, item.start]),
      [[0, 'w:make', 1], [1, 'w:make', 3], [2, 'w:take', 2], [3, 'w:take', 50]],
      'gaokao only, function words out, duplicates once, rows of one entry together, idx renumbered')
    assert.equal(agentPackItems(packets, skip, 3).length, 2, 'a group that does not fit waits for tomorrow')
    // --tier mock（集中判模拟卷）：只收模拟卷，真题不进；all 两档都收。
    assert.deepEqual(agentPackItems(packets, skip, 10, new Set(), new Set(), { tiers: new Set(['mock']) }).map(item => [item.tier, item.start]),
      [['mock', 40]], 'mock tier packs only mock rows')
    assert.equal(agentPackItems(packets, skip, 10, new Set(), new Set(), { tiers: new Set(['gaokao', 'mock']) }).length, 5, 'all packs both tiers')
    const text = groupedText(items)
    assert.equal(text.split('w:make#s1').length - 1, 1, 'senses listed once per group')
    assert.match(text, /w:take#s2 {2}v\. 义2（折叠义）/)
    assert.match(text, /^1｜s3$/m)
    // 缺例句词条优先（规划 12-16）：排最前，模拟卷也收，但只收正文和选项，不收题干。
    const stemRow = (idx, entryId, tier, role) => ({ ...row(idx, entryId, tier, 100 + idx), blockKey: JSON.stringify(['group:p', role, 'q1']) })
    const urgent = agentPackItems([[row(0, 'w:make'), stemRow(1, 'w:infer', 'gaokao', 'stem'), stemRow(2, 'w:infer', 'mock', 'passage'),
      stemRow(3, 'w:infer', 'gaokao', 'option')]], skip, 10, new Set(['w:infer']))
    assert.deepEqual(urgent.map(item => [item.entries[0].entryId, item.tier, item.blockKey.startsWith('[') ? JSON.parse(item.blockKey)[1] : null]),
      [['w:infer', 'mock', 'passage'], ['w:infer', 'gaokao', 'option'], ['w:make', 'gaokao', null]],
      'priority entries first, mock rows too, stems left out')
    // 真题优先词条（规划 12-19）：只在真题里排前，模拟卷不收，1–3 个词的句子照样跳过。
    const first = agentPackItems([[row(0, 'w:make'), row(1, 'w:engage', 'mock'), row(2, 'w:engage'),
      { ...row(3, 'w:engage'), sentenceText: 'engaged' }]], skip, 10, new Set(), new Set(), { gaokaoFirst: new Set(['w:engage']) })
    assert.deepEqual(first.map(item => [item.entries[0].entryId, item.tier]), [['w:engage', 'gaokao'], ['w:make', 'gaokao']],
      'gaokao-first entries lead among gaokao rows; no mock rows, bare words still skipped')
    // 句中专名（指导验收 12-21）：句中连着的大写词（New York、Habitat Restoration Team）不进题包；句首、标题式大写行、
    // 列表项、词头本身大写（Chinese）、单个人名（Mark）、相邻是缩写（AI）的照常进包。
    const { isProperNameItem } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
    const nameAt = (text, word, headword = word.toLowerCase()) => ({ ...row(0, `w:${headword}`), sentenceText: text,
      start: text.indexOf(word), end: text.indexOf(word) + word.length, entries: [{ entryId: `w:${headword}`, headword, senses: senses(`w:${headword}`) }] })
    for (const [text, word] of [['I moved to New York last year.', 'New'], ['I moved to New York last year.', 'York'],
      ['What is the aim of the Habitat Restoration Team?', 'Restoration'], ['They walked from the Marin Headlands to the sea.', 'Headlands']])
      assert(isProperNameItem(nameAt(text, word)), `${word} in "${text}" is a name`)
    for (const [text, word, headword] of [['New ideas came to us during the trip.', 'New'], ['What does Mark say about live drawing?', 'Mark'],
      ['Ways to Teach Kids Work Ethic Early', 'Work'], ['• Visual Art Submission: please send a sketch.', 'Submission'],
      ['He met Chinese Students there in May.', 'Chinese', 'Chinese'], ['As we learn from AI Design, it is smart.', 'Design'],
      ['We had a good rest after the long walk.', 'good']])
      assert(!isProperNameItem(nameAt(text, word, headword)), `${word} in "${text}" is not skipped as a name`)
    assert.deepEqual(agentPackItems([[nameAt('I moved to New York last year.', 'York'), row(1, 'w:make')]], skip, 10).map(item => item.entries[0].entryId),
      ['w:make'], 'a mid-sentence name stays out of the Agent packet')
    // 判不出（UNSURE）的处 7 天内不再出题包（规划 12-17）。
    const { recentAgentUnsure, agentItemKey } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
    const day = 86400_000
    const now = Date.parse('2026-12-17T12:00:00Z')
    const unsureLine = (item, daysAgo) => ({ at: new Date(now - daysAgo * day).toISOString(), pick: 'UNSURE',
      entryIds: item.entries.map(entry => entry.entryId), paperId: item.paperId, blockKey: item.blockKey, sentence: item.sentence,
      start: item.start, end: item.end, blockHash: item.blockHash })
    const unsure = recentAgentUnsure([unsureLine(row(1, 'w:make'), 1), unsureLine(row(2, 'w:take'), 8)], now)
    assert(unsure.has(agentItemKey(row(1, 'w:make'))) && !unsure.has(agentItemKey(row(2, 'w:take'))), 'UNSURE kept 7 days, then back')
    assert.deepEqual(agentPackItems(packets, skip, 10, new Set(), unsure).map(item => [item.entries[0].entryId, item.start]),
      [['w:take', 2], ['w:take', 50], ['w:make', 3]], 'a row judged UNSURE in the last 7 days stays out of the Agent packet')
    // 1–3 个词的句子不出题（缺例句优先的词条除外）；已判短语里的单词行不出题（规划 12-17）。
    const { judgedPhraseSpans, insideJudgedPhrase } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
    const bare = { ...row(5, 'w:take', 'gaokao', 60), sentenceText: 'taken' }
    assert.deepEqual(agentPackItems([[bare]], skip, 10).length, 0, 'a bare answer word stays out')
    assert.deepEqual(agentPackItems([[{ ...bare, entries: [{ entryId: 'w:infer', senses: senses('w:infer') }] }]], skip, 10, new Set(['w:infer'])).length, 1,
      'a bare word of a stem-only-sense entry still goes in')
    const word = { ...row(6, 'w:least', 'gaokao', 34), end: 39, sentenceText: 'or at least it should be' }
    const spans = judgedPhraseSpans({ phraseIds: new Set(['w:at-least', 'w:take-up']),
      occurrenceLines: [{ paperId: 'p', sentenceText: 'or at least it should be', start: 31, end: 39, surface: 'at least', entryId: 'w:at-least', senseId: 'w:at-least#s2' }],
      ledgerLines: [{ entryId: 'w:take-up', senseId: 'w:take-up#s1', anchor: { paperId: 'p', blockKey: 'b', sentence: 1, start: 0, end: 7 } }] })
    assert(insideJudgedPhrase(word, spans), 'a word inside a judged phrase (git occurrences) is found')
    assert(insideJudgedPhrase({ ...row(7, 'w:up', 'gaokao', 5), end: 7 }, spans), 'a word inside a judged phrase (picks-ledger) is found')
    // 台账里的短语早于读队列：线上队列还列着这个词，说明那条短语判义已经不在了，照常出题；读队列以后写回的才挡。
    const dated = judgedPhraseSpans({ phraseIds: new Set(['w:take-up']), ledgerLines: [{ at: '2026-12-21T10:00:00.000Z', entryId: 'w:take-up',
      senseId: 'w:take-up#s1', anchor: { paperId: 'p', blockKey: 'b', sentence: 1, start: 0, end: 7 } }] })
    const upAt = readAt => ({ ...row(7, 'w:up', 'gaokao', 5), end: 7, readAt })
    assert(!insideJudgedPhrase(upAt('2026-12-26T10:00:00.000Z'), dated), 'a phrase line older than the queue read holds nothing back')
    assert(insideJudgedPhrase(upAt('2026-12-21T09:00:00.000Z'), dated), 'a phrase written after the queue read holds its words back')
    assert(insideJudgedPhrase(upAt(undefined), dated), 'a packet without readAt keeps the old rule')
    assert(!insideJudgedPhrase({ ...row(8, 'w:it', 'gaokao', 40), end: 42, sentenceText: 'or at least it should be' }, spans), 'words beside the phrase stay')
    assert.equal(agentPackItems([[word]], skip, 10, new Set(), new Set(), { phraseSpans: spans }).length, 0, 'judged-phrase words stay out of the packet')
    // 带空位的短语：只挡固定词，空位里的实词照常出题。
    const gapText = 'please set the alarm off now'
    const gapSpans = judgedPhraseSpans({ phraseIds: new Set(['w:set-off']), occurrenceLines: [{ paperId: 'p', sentenceText: gapText, start: 7, end: 24,
      surface: 'set the alarm off', entryId: 'w:set-off', senseId: 'w:set-off#s1', parts: [[7, 10], [21, 24]] }],
      ledgerLines: [{ entryId: 'w:set-off', senseId: 'w:set-off#s1', anchor: { paperId: 'p', blockKey: 'b', sentence: 1, start: 7, end: 24 } }] })
    const at = (entryId, start, end) => ({ ...row(9, entryId, 'gaokao', start), end, sentenceText: gapText })
    assert(insideJudgedPhrase(at('w:set', 7, 10), gapSpans) && insideJudgedPhrase(at('w:off', 21, 24), gapSpans), 'fixed words of a gapped phrase stay out')
    assert(!insideJudgedPhrase(at('w:alarm', 15, 20), gapSpans), 'the word in the gap is judged as usual')
    assert(!insideJudgedPhrase({ ...at('w:alarm', 15, 20), sentenceText: 'x' }, gapSpans), 'ledger spans only hold back words of the phrase id')
    // 待判短语挂起单词：有 parts 只挂固定词，空位里的词照常判；没有 parts 按整个范围（存储线程 75a492c5e）。
    const { phraseHold } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
    const holdQueue = { entries: { 'w:set-off': { kind: 'phrase' } }, items: [
      { blockKey: 'b', sentence: 1, start: 7, end: 24, candidates: ['w:set-off'], parts: [[7, 10], [21, 24]] },
      { blockKey: 'b', sentence: 2, start: 0, end: 17, candidates: ['w:set-off'], parts: null }] }
    const isPhraseItem = item => (item.candidates ?? []).includes('w:set-off')
    const held = phraseHold(holdQueue, isPhraseItem)
    const w = (sentence, start, end) => ({ blockKey: 'b', sentence, start, end, candidates: ['w:x'] })
    assert(held(w(1, 7, 10)) && held(w(1, 21, 24)) && !held(w(1, 15, 20)), 'gapped phrase holds its fixed words only')
    assert(held(w(2, 4, 9)) && !held(w(3, 4, 9)), 'no parts: the whole span, same block and sentence only')
    console.log('ok agent pack: gaokao content words only, grouped with senses listed once; stem-only senses first; UNSURE rows sit out 7 days; bare words and words inside judged phrases left out')
  }
  {
    const { reviewVerdict, AGENT_REVIEW_RULE } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
    const key = [{ idx: 0, senseId: 'w:make#s1' }, { idx: 1, senseId: 'w:make#s2' }]
    const verdict = reviewVerdict(key, new Map([[0, 'w:make#s1'], [1, 'w:make#s1']]), new Map([[1, { verdict: 'A', neighborSide: 'B' }]]), AGENT_REVIEW_RULE)
    assert.deepEqual([verdict.rule, verdict.n, verdict.wrong], [AGENT_REVIEW_RULE, 2, 1], 'Agent blind review is scored under its own rule')
    console.log('ok agent review: scored apart from review-2')
  }
  const { dropFoldedSingleSense, packetItem } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const foldedQueue = { paper: { tier: 'mock' }, entries: {
    'w:i': { headword: 'I', senses: [{ senseId: 'w:i#s2', folded: true }, { senseId: 'w:i#s1', folded: false }] },
    'w:sky': { headword: 'sky', senses: [{ senseId: 'w:sky#s1', folded: false }] },
    'w:p.m.': { headword: 'p.m.', senses: [{ senseId: 'w:p.m.#s1', folded: true }] } },
  items: [{ candidates: ['w:i'], singleSense: 'w:i#s1' }, { candidates: ['w:sky'], singleSense: 'w:sky#s1' },
    { candidates: ['w:p.m.'], singleSense: 'w:p.m.#s1' }] }
  assert.deepEqual(dropFoldedSingleSense(foldedQueue).items.map(item => item.singleSense), [null, 'w:sky#s1', 'w:p.m.#s1'],
    'entries with more than one sense, one of them folded, never take the single-sense shortcut, whatever the server says')
  const shown = packetItem({ paperId: 'p', blockKey: 'b', sentence: 0, start: 0, end: 1, blockHash: 'hhhhhhhh', sentenceText: 'I', candidates: ['w:i'] }, foldedQueue, 0)
  assert.deepEqual(shown.entries[0].senses.map(sense => sense.senseId), ['w:i#s1', 'w:i#s2'], 'packets show folded senses too, open senses first')
  console.log('ok folded senses: shown in packets after the open ones; no single-sense shortcut on entries that have them')
  {
    // 按词形停用（规划 12-20）：w:develop 加 developed「发达的」（form）后，developed 不直判、交 Agent；
    // develop 只剩一个非 form 义项时 develops 照常直判；不知道表面形式按全部义项算。
    const { senseEntriesFromProjection } = await import('../server/paper-dictionary/otterEntryProjection.mjs')
    const { senseEntryOf } = await import('../server/paper-dictionary/otter.mjs')
    const { formHit, formStatus, sensesForSurface } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
    const develop = senseEntryOf({ entryId: 'w:develop', headword: 'develop', senses: [
      { senseId: 'w:develop#s1', glossZh: '发展' }, { senseId: 'w:develop#s2', glossZh: '发达的', folded: true, form: 'Developed' }] })
    assert.equal(develop.senses[1].form, 'developed', 'form is kept, lower-cased')
    assert.equal('form' in develop.senses[0], false, 'senses without a form carry no form field')
    const projected = senseEntriesFromProjection(await senseProjectionOf(new Map([['w:develop', develop]])))
    assert.deepEqual(projected.get('w:develop'), develop, 'the worker projection keeps form')
    assert.equal(singleSenseOf(develop, 'mock', null, 'develops'), 'w:develop#s1', 'develops: only one non-form sense, single-sense')
    assert.equal(singleSenseOf(develop, 'mock', null, 'Developed'), null, 'developed: the form row goes to Agent')
    assert.equal(singleSenseOf(develop, 'mock'), null, 'no surface: all senses count')
    assert.equal(singleSenseOf(develop, 'gaokao', null, 'develops'), null, 'gaokao still needs the allow list')
    const queue = { paper: { tier: 'mock' }, entries: { 'w:develop': develop }, items: [
      { candidates: ['w:develop'], surface: 'developed', singleSense: 'w:develop#s1' },
      { candidates: ['w:develop'], surface: 'develops', singleSense: 'w:develop#s1' }] }
    assert.deepEqual(dropFoldedSingleSense(queue, new Set()).items.map(item => item.singleSense), [null, 'w:develop#s1'],
      'an old server answer for developed is dropped; develops keeps it')
    assert.deepEqual(sensesForSurface(develop.senses, 'develops').map(sense => sense.senseId), ['w:develop#s1'])
    assert.deepEqual(formHit(queue.items[0], queue.entries), [{ entryId: 'w:develop', form: 'developed', senseForm: 'developed' }])
    assert.deepEqual(formHit(queue.items[1], queue.entries), [])
    const item = { paperId: 'p', blockKey: 'b', sentence: 0, start: 4, end: 13, blockHash: 'hhhhhhhh', surface: 'developed',
      sentenceText: 'Old developed towns', candidates: ['w:develop'] }
    const shownForm = packetItem(item, queue, 0)
    assert.match(shownForm.formNote, /developed/, 'the packet names the form')
    assert.equal(shownForm.entries[0].senses[1].form, 'developed', 'the form sense is marked in the packet')
    assert.equal(packetItem({ ...item, surface: 'develops' }, queue, 0).formNote, undefined)
    const catalog = new Map([['w:develop', develop]])
    const rows = n => Array.from({ length: n }, () => null)
    const metas = [
      ...rows(10).map(() => ({ e: 'w:develop', s: 'w:develop#s2', src: 'agent', f: 'developed' })),
      ...rows(9).map(() => ({ e: 'w:develop', s: 'w:develop#s1', src: 'agent', f: 'developed' })),
      ...rows(5).map(() => ({ e: 'w:develop', s: 'w:develop#s1', src: 'legacy' })),
      { e: 'w:develop', s: 'w:develop#s1', src: 'agent', f: 'develops' }]
    const [notYet] = formStatus(catalog, metas)
    assert.deepEqual([notYet.formSense, notYet.other, notYet.ready], [10, 9, false], 'legacy rows and other forms do not count')
    const [ready] = formStatus(catalog, [...metas, { e: 'w:develop', s: 'w:develop#s1', src: 'editor', f: 'developed' }])
    assert.equal(ready.ready, true, '10 form-sense rows and 10 other rows on that form: ready for planning to release')
    assert.equal(formStatus(catalog, metas, [{ e: 'w:develop', form: 'developed' }])[0].released, true)
    // 英式词头的 form 用英式拼写（organised），卷里多是美式：两边折叠后比；三份 foldForm 规则一致。
    // 优先用词条自己的拼写变体（formAltsOf），foldForm 兜底；neighbor.py 的 fold_form 和 foldForm 对拍。
    const { foldForm, formAltsOf } = await import('../shared/paper-dictionary/formOnlySenseMatch.mjs')
    const words = ['organised', 'organized', 'neighbouring', 'neighboring', 'laboured', 'labored', 'coloured', 'colored', 'travelled',
      'traveled', 'centred', 'centered', 'practised', 'filled', 'four', 'analysis', 'Developed']
    const { execFileSync: runPy } = await import('node:child_process')
    const pyDir = path.join(root, 'scripts', 'paper-dictionary', 'sense-judge')
    const pyFold = JSON.parse(runPy(process.env.SENSE_PYTHON ?? 'python3', ['-I', '-c',
      `import json, sys; sys.path.insert(0, ${JSON.stringify(pyDir)}); from senseform import fold_form; print(json.dumps([fold_form(w) for w in json.loads(sys.argv[1])]))`,
      JSON.stringify(words)], { encoding: 'utf8' }))
    assert.deepEqual(pyFold, words.map(foldForm), 'neighbor.py fold_form and the shared foldForm agree')
    // BUB-561: a library row of a withdrawn sense never votes under its old id.
    const moved = JSON.parse(runPy(process.env.SENSE_PYTHON ?? 'python3', ['-I', '-c',
      `import json, sys; sys.path.insert(0, ${JSON.stringify(pyDir)}); from senseform import live_row, read_moves
M = read_moves()
rows = [live_row({'e': k.split('#')[0], 's': k, 'src': src}, M) for k in M for src in ('agent', 'legacy')]
T = {'w:a#s1': 'w:b#s2', 'w:a#s2': None, 'w:a#s3': 'w:a#s4'}
print(json.dumps({'left': [r['s'] for r in rows if r and r['s'] in M], 'size': len(M),
  'cases': [live_row({'e': 'w:a', 's': s, 'src': src}, T) for s, src in [('w:a#s1', 'agent'), ('w:a#s1', 'legacy'), ('w:a#s2', 'agent'), ('w:a#s3', 'legacy'), ('w:a#s9', 'legacy')]]}))`],
    { encoding: 'utf8' }))
    assert(moved.size > 0)
    assert.deepEqual(moved.left, [], 'the neighbour library offers no withdrawn sense')
    assert.deepEqual(moved.cases.map(row => row && `${row.e} ${row.s}`), ['w:b w:b#s2', null, null, 'w:a w:a#s4', 'w:a w:a#s9'])
    for (const [uk, us] of [['organised', 'organized'], ['neighbouring', 'neighboring'], ['laboured', 'labored'], ['coloured', 'colored'], ['travelled', 'traveled']]) {
      assert.equal(foldForm(uk), foldForm(us), `${uk} = ${us}`)
    }
    const centre = { headword: 'centre', variants: ['center'], forms: [{ form: 'centred' }, { form: 'centered' }, { form: 'centres' }] }
    assert.deepEqual(formAltsOf(centre, 'centred'), ['centered'], 'the entry variants give the other spelling (fold alone misses -re/-er)')
    assert.deepEqual(formAltsOf({ headword: 'practise', variants: ['practice'], forms: ['practised', 'practiced'] }, 'practised'), ['practiced'])
    assert.deepEqual(formAltsOf(centre, 'centrally'), [], 'only spellings the entry really lists')
    const centreEntry = senseEntryOf({ entryId: 'w:centre', headword: 'centre', variants: ['center'], forms: centre.forms,
      senses: [{ senseId: 'w:centre#s1' }, { senseId: 'w:centre#s5', form: 'centred' }] })
    assert.deepEqual(centreEntry.senses[1].formAlts, ['centered'])
    assert.equal(singleSenseOf(centreEntry, 'mock', null, 'centered'), null, 'centered is the American spelling of the form centred')
    const organise = senseEntryOf({ entryId: 'w:organise', senses: [{ senseId: 'w:organise#s1' }, { senseId: 'w:organise#s3', form: 'organised' }] })
    assert.equal(singleSenseOf(organise, 'mock', null, 'organized'), null, 'the American spelling of a British form is held too')
    assert.equal(singleSenseOf(organise, 'mock', null, 'organises'), 'w:organise#s1')
    assert.deepEqual(formHit({ candidates: ['w:organise'], surface: 'Organized' }, { 'w:organise': organise }), [{ entryId: 'w:organise', form: 'organized', senseForm: 'organised' }])
    assert.match(packetItem({ paperId: 'p', blockKey: 'b', sentence: 0, start: 0, end: 9, blockHash: 'hhhhhhhh', surface: 'Organized', sentenceText: 'Organized trips',
      candidates: ['w:organise'] }, { paper: { tier: 'mock' }, entries: { 'w:organise': organise } }, 0).formNote, /仅 organised.*另一种拼法/, 'the note names the sense label the Agent sees')
    console.log('ok form senses: form rows skip single-sense and neighbor until released; other forms keep the shortcut; release counts only agent/editor rows on that form')
  }
  const { thinContext } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const at = (sentenceText, surface) => ({ sentenceText, start: [...sentenceText].indexOf(surface[0]) >= 0 ? sentenceText.indexOf(surface) : 0,
    end: sentenceText.indexOf(surface) + surface.length })
  assert.equal(thinContext(at('Excited.', 'Excited')), true)
  assert.equal(thinContext(at('In a hotel.', 'hotel')), true)
  assert.equal(thinContext(at('We stayed in a hotel.', 'hotel')), false)
  assert.equal(thinContext({}), false, 'no sentence text: leave the decision to the usual rules')
  console.log('ok thin context: bare option words skip the automatic paths')
  const { dropSkippedPhrases, skipKey } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const anchor = { paperId: 'p', blockKey: 'b', sentence: 1, blockHash: 'h' }
  const skipQueue = { entries: { 'w:you-know': { kind: 'phrase' }, 'w:know': { kind: 'word' } }, items: [
    { ...anchor, start: 3, end: 11, entryId: 'w:you-know', candidates: ['w:you-know'] },
    { ...anchor, start: 7, end: 11, entryId: 'w:know', candidates: ['w:know'] },
    { ...anchor, start: 20, end: 28, entryId: 'w:you-know', candidates: ['w:you-know'] }] }
  const kept = dropSkippedPhrases(skipQueue, new Set([skipKey({ ...anchor, start: 3, end: 11 }), skipKey({ ...anchor, start: 7, end: 11 })]))
  assert.deepEqual(kept.items.map(item => item.start), [7, 20], 'skipped phrase rows leave; word rows at a skip key and other phrase rows stay')
  // 规划 12-18：UNSURE 的短语处固定词继续挂起，只有 NONE 放回单词。
  const { phraseHold: hold } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const pq = { entries: { 'w:call-for': { kind: 'phrase' }, 'w:call': { kind: 'word' } }, items: [
    { ...anchor, sentence: 1, start: 30, end: 41, candidates: ['w:call-for'] },
    { ...anchor, sentence: 1, start: 30, end: 37, candidates: ['w:call'] },
    { ...anchor, sentence: 2, start: 30, end: 41, candidates: ['w:call-for'] },
    { ...anchor, sentence: 2, start: 30, end: 37, candidates: ['w:call'] }] }
  const unsureKey = skipKey({ ...anchor, sentence: 1, start: 30, end: 41 })
  const noneKey = skipKey({ ...anchor, sentence: 2, start: 30, end: 41 })
  const pk = dropSkippedPhrases(pq, new Set([unsureKey, noneKey]), new Set([unsureKey]))
  const isP = item => (item.candidates ?? []).includes('w:call-for')
  assert.deepEqual(pk.items.map(item => [item.sentence, item.start]), [[1, 30], [2, 30]], 'both skipped phrase rows leave the queue')
  const h = hold(pk, isP)
  assert(h(pk.items[0]) && !h(pk.items[1]), 'UNSURE phrase keeps its fixed word held; NONE puts the word back')
  assert.equal(dropSkippedPhrases(pq, new Set([unsureKey])).heldPhrases.length, 0, 'without the UNSURE set nothing is held (old callers)')
  console.log('ok phrase-skip: misfit phrase rows stay out of run/daily, their words go back to the usual paths')
  console.log('ok phrase-skip UNSURE: fixed words stay held; only NONE puts words back')
  const { phrasePacketRows } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const opt = JSON.stringify(['g', 'option', 'q:1:0'])
  const tr = JSON.stringify(['g', 'transcript', 'l:1'])
  const bq = { entries: { 'w:take-up': { kind: 'phrase' }, 'w:how-about-sth': { kind: 'phrase' } }, items: [
    { ...anchor, blockKey: opt, sentence: 1, start: 0, end: 7, candidates: ['w:take-up'], sentenceText: 'take up' },
    { ...anchor, blockKey: tr, sentence: 1, start: 0, end: 9, candidates: ['w:how-about-sth'], sentenceText: 'How about you?' },
    { ...anchor, blockKey: opt, sentence: 1, start: 9, end: 16, candidates: ['w:take-up'], sentenceText: 'He will take up the post.' }] }
  const pr = phrasePacketRows(bq, new Set())
  assert.deepEqual([pr.rows.map(item => item.sentenceText), pr.bare], [['How about you?', 'He will take up the post.'], 1],
    'phrase packet skips only option phrases with nothing else in the sentence; short transcript lines stay in')
  console.log('ok phrase packet: bare option phrases sit out (skippedBare); short dialogue lines stay in')
  // 规划 12-18：句中大写开头（不在句首）的词不走单义项直判；句首大写照常；折叠义规则不变。
  const { dropFoldedSingleSense: dropSingle, thinContext: thin } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const sq = { entries: { 'w:green': { senses: [{ id: 'w:green#s1' }] }, 'w:viewer': { senses: [{ id: 'w:viewer#s1' }] } }, items: [
    { sentenceText: 'Welcome the space hero, Mr Green to my studio.', start: 27, end: 32, candidates: ['w:green'], singleSense: 'w:green#s1' },
    { sentenceText: '“Viewers loved the show,” she said.', start: 1, end: 8, candidates: ['w:viewer'], singleSense: 'w:viewer#s1' },
    { sentenceText: 'Many viewers loved the show.', start: 5, end: 12, candidates: ['w:viewer'], singleSense: 'w:viewer#s1' }] }
  assert.deepEqual(dropSingle(sq).items.map(item => item.singleSense), [null, 'w:viewer#s1', 'w:viewer#s1'],
    'capitalized word mid-sentence loses its single-sense shortcut; sentence-initial and lower-case keep it')
  assert(thin({ sentenceText: 'viewer', start: 0, end: 6 }), 'a one-word option is thin context: no single-sense shortcut')
  const nq = { entries: { 'w:poppy': { senses: [{ id: 'w:poppy#s1' }] } }, items: [
    { sentenceText: 'Poppy said she would come.', start: 0, end: 5, candidates: ['w:poppy'], singleSense: 'w:poppy#s1' }] }
  assert.equal(dropSingle(nq).items[0].singleSense, null, 'name-like entries (single-sense-skip-entries.json) lose the shortcut even at sentence start')
  assert.equal(dropSingle(nq, new Set()).items[0].singleSense, 'w:poppy#s1', 'off the list, a sentence-initial capital keeps the shortcut')
  const { reviewSource } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  assert.equal(reviewSource('single-sense'), 'single-sense')
  assert.throws(() => reviewSource('agent'), /agent-review/, 'review --source takes only neighbor or single-sense')
  console.log('ok single sense: no shortcut for capitalized words mid-sentence, name-like entries or bare option words')
  // 规划 12-20：唯一义项只有小词性（greetings 只有 int.，句中是名词）的不走单义项/近邻，交 Agent。
  const { posFormMismatch, posMismatchOf } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const one = (headword, pos, extra = {}) => ({ entryId: `w:${headword}`, headword, kind: 'word', senses: [{ senseId: 'x#s1', pos }], ...extra })
  const none = new Set()
  assert.equal(posFormMismatch(one('greetings', 'int.'), null, none), 'minor-pos', 'greetings: a lone int. sense is not direct-judged (holiday greetings is a noun)')
  assert.equal(posFormMismatch(one('despite', 'prep.'), null, none), 'minor-pos')
  assert.equal(posFormMismatch(one('until', 'prep. / conj.'), null, none), 'minor-pos')
  assert.equal(posFormMismatch(one('reintroduced', 'adj.'), null, none), null, 'reintroduced: adj. sense used as a passive reads the same, stays')
  for (const [word, pos] of [['grassroots', 'adj.'], ['nowadays', 'adv.'], ['milkweed', 'n.'], ['eight', 'num.'], ['uk', '缩写'], ['africa', '专名'], ['behalf', 'noun'], ['aboard', 'prep. / adv.']]) {
    assert.equal(posFormMismatch(one(word, pos), null, none), null, `${word} ${pos} keeps the shortcut`)
  }
  assert.equal(posFormMismatch(one('because', 'conj.'), null, new Set(['w:because'])), null, 'function words (agent-skip list) are left to the automatic paths, Agent never sees them')
  assert.equal(posFormMismatch({ entryId: 'w:pass', kind: 'word', senses: [{ pos: 'int.' }, { pos: 'v.' }] }, null, none), null, 'only single-sense entries are checked')
  assert.equal(posFormMismatch(one('give-up', 'int.', { kind: 'phrase' }), null, none), null, 'phrases are left alone')
  assert.equal(posMismatchOf({ entryId: 'w:greetings' }, { 'w:greetings': { headword: 'greetings', kind: 'word', senses: [{ pos: 'int.' }] } }), 'minor-pos',
    'the queue shape (entries keyed by id, no entryId inside) is read the same way')
  // 集中判（12-20）：写回切块 ≤500 行 ≤4 卷；PT 4:00–4:30 不写；滚动 1 小时按账本 at 算。
  const { writeChunks, chunkGapMs, inQuietWindow, inReadQuietWindow, rowsInLastHour, readsInLastHour } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const rowsOf = (paper, n) => Array.from({ length: n }, (_, i) => ({ paperId: paper, start: i }))
  const chunks = writeChunks([...rowsOf('p1', 700), ...rowsOf('p2', 10), ...rowsOf('p3', 10), ...rowsOf('p4', 10), ...rowsOf('p5', 10), ...rowsOf('p6', 10)])
  assert(chunks.every(chunk => chunk.length <= 500 && new Set(chunk.map(row => row.paperId)).size <= 4), 'every chunk has at most 500 rows and 4 papers')
  assert.equal(chunks.flat().length, 750, 'no row is lost or doubled')
  assert.equal(inQuietWindow(new Date('2026-12-21T12:10:00Z')), true, '04:10 PT is the self-check window')
  assert.equal(inQuietWindow(new Date('2026-12-21T12:31:00Z')), false, '04:31 PT writes again')
  assert.equal(inQuietWindow(new Date('2026-12-21T11:59:00Z')), false, '03:59 PT is fine')
  assert.equal(inQuietWindow(new Date('2026-12-21T08:00:00Z')), true, '00:00 PT starts the PDF batch window')
  assert.equal(inQuietWindow(new Date('2026-12-21T10:29:00Z')), true, '02:29 PT is still the PDF batch window')
  assert.equal(inQuietWindow(new Date('2026-12-21T10:30:00Z')), false, '02:30 PT writes again')
  assert.equal(inQuietWindow(new Date('2026-12-21T07:59:00Z')), false, '23:59 PT is fine')
  assert.equal(inReadQuietWindow(new Date('2026-12-21T09:00:00Z')), false, 'reads go on during the PDF window')
  assert.equal(inReadQuietWindow(new Date('2026-12-21T12:10:00Z')), true, 'reads pause for the 04:00 self-check')
  // 重启后 5 分钟内的超时线先等 2 分钟重试一次（指导验收 12-21：09:41 PT 部署后 26 秒读头 1,023 ms，冷缓存）。
  // 中途停下只记真发出去的行（eqb-reviewer 12-21 Must Fix）：第一块拒收超 5%，后两块不发、不算写回。
  const { writeBackConcentrated } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const many = Array.from({ length: 1200 }, (_, i) => ({ paperId: 'paper-mock-a', blockKey: 'b', sentence: i, start: 0, end: 1, entryId: 'w:x', senseId: 'w:x#s1' }))
  const posted = []
  const stopped = await writeBackConcentrated('agent', many, { waitSlot: async () => {}, record: () => {}, pause: async () => {},
    send: async (_source, chunk) => { posted.push(chunk.length); return { accepted: chunk.length - 30, rejected: chunk.slice(0, 30).map(row => ({ row, reason: 'stale' })) } } })
  assert.deepEqual(posted, [500], 'a mostly rejected chunk stops the next ones')
  assert.equal(stopped.sent.length, 500)
  assert.equal(stopped.unsent.length, 700, 'unsent rows come back to the caller, not counted as written')
  assert.match(stopped.problem, /拒收 30 处/)
  const whole = await writeBackConcentrated('agent', many, { waitSlot: async () => {}, record: () => {}, pause: async () => {},
    send: async (_source, chunk) => ({ accepted: chunk.length, rejected: [] }) })
  assert.equal(whole.sent.length, 1200); assert.equal(whole.unsent.length, 0); assert.equal(whole.problem, null)
  // 改判标记和规则版本号；被退回的行不进抽查账。
  const { rejudgeOptions, annotationBody, acceptedRows } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const argv = (...rest) => ['node', 'sense-judge.mjs', ...rest]
  assert.deepEqual(rejudgeOptions(argv('daily')), { allowRejudge: false, ruleVersion: null })
  assert.deepEqual(rejudgeOptions(argv('apply', '/w', '--allow-rejudge', '--rule-version', 'agent-legacy-rejudge-1')), { allowRejudge: true, ruleVersion: 'agent-legacy-rejudge-1' })
  assert.throws(() => rejudgeOptions(argv('apply', '/w', '--allow-rejudge')), /--rule-version/, 'a rejudge must carry its own rule version')
  assert.throws(() => rejudgeOptions(argv('apply', '/w', '--allow-rejudge', '--rule-version', 'agent-v1')), /日常/)
  assert.throws(() => rejudgeOptions(argv('daily', '--allow-rejudge', '--rule-version', 'agent-x-1')), /只能用在 apply/)
  assert.throws(() => rejudgeOptions(argv('apply', '/w', '--rule-version')), /不对/)
  const plain = annotationBody('agent', many.slice(0, 1))
  assert.equal(plain.ruleVersion, 'agent-v1'); assert.equal('allowRejudge' in plain, false, 'ordinary writes never carry the flag')
  const flagged = annotationBody('agent', many.slice(0, 1), { allowRejudge: true, ruleVersion: 'agent-legacy-rejudge-1' })
  assert.deepEqual([flagged.ruleVersion, flagged.allowRejudge, flagged.rows.length], ['agent-legacy-rejudge-1', true, 1])
  const spots = [1, 2, 3].map(start => ({ paperId: 'p', blockKey: 'b', sentence: 0, start, end: start + 1, blockHash: 'h', surface: 'x' }))
  assert.deepEqual(acceptedRows(spots, [{ row: spots[1], reason: 'alreadyJudged' }]).map(row => row.start), [1, 3], 'refused rows are not booked')
  const counted = await writeBackConcentrated('agent', many, { waitSlot: async () => {}, record: () => {}, pause: async () => {},
    send: async (_source, chunk) => ({ accepted: chunk.length, added: chunk.length - 2, rejudged: 1, same: 1, rejected: [] }) })
  assert.deepEqual(counted.kinds, { added: 1194, rejudged: 3, same: 3 })
  let calls = 0
  const broken = await writeBackConcentrated('agent', many, { waitSlot: async () => {}, record: () => {}, pause: async () => {},
    send: async (_source, chunk) => { if (++calls === 2) throw Object.assign(new Error('HTTP 502'), { status: 502 }); return { accepted: chunk.length, rejected: [] } } })
  assert.equal(broken.sent.length, 500, 'a server error keeps the rows of the chunks before it booked')
  assert.equal(broken.unsent.length, 700, 'the failed chunk and the rest come back as unsent')
  assert.equal(broken.problem, 'HTTP 502')
  const { hourlyLimit } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  assert.equal(hourlyLimit(undefined, 10_000, 500, 'X'), 10_000, 'unset keeps the default')
  assert.equal(hourlyLimit('30000', 10_000, 500, 'X'), 30_000)
  for (const bad of ['abc', '0', '499', '1.5', '-1']) assert.throws(() => hourlyLimit(bad, 10_000, 500, 'X'), /不对/, `${bad} must not silently lift or freeze the cap`)
  const { justRestarted, RESTART_GRACE_MS } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const bootAt = '2026-12-21T17:38:30Z'
  assert.equal(RESTART_GRACE_MS, 300_000)
  assert.equal(justRestarted(bootAt, Date.parse('2026-12-21T17:41:24Z')), true, '3 minutes after a restart counts as cold')
  assert.equal(justRestarted(bootAt, Date.parse('2026-12-21T17:43:31Z')), false, 'past 5 minutes a slow read is a slow server')
  assert.equal(justRestarted(null, Date.parse('2026-12-21T17:41:24Z')), false, 'no start time from the server: no grace')
  assert.equal(justRestarted('not a date'), false)
  assert.equal(justRestarted('2026-12-21T17:45:00Z', Date.parse('2026-12-21T17:41:24Z')), false, 'a start time in the future (clock skew) gives no grace')
  // 读题变慢（指导验收 12-21 20:46 PT）：1–3 秒照用、不重读、不歇，只记日志；>3 秒和 5xx 立刻停。
  const { slowReadAction, readQueueConcentrated, resumePoint } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  // 判写分开：写过的工作目录不再写；同一卷重判过（新目录）要再写。最终释义只改题面，不改义项 id。
  const { heldToWrite, withFinalGlosses } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  assert.deepEqual(heldToWrite([{ paperId: 'a', work: '/w1' }, { paperId: 'a', work: '/w2' }, { paperId: 'b', work: '/w3' }],
    [{ paperId: 'a', work: '/w1' }]).map(line => line.work), ['/w2', '/w3'])
  assert.deepEqual(withFinalGlosses({ idx: 1, entries: [{ entryId: 'w:role', senses: [{ senseId: 'w:role#s3', glossZh: '旧' }, { senseId: 'w:role#s1', glossZh: '角色' }] }] },
    { glosses: { 'w:role#s1': { glossZh: '角色；作用', cue: '戏里' } }, merges: { 'w:role#s5': { to: 'w:role#s3', glossZh: '职责' } } }).entries[0].senses,
  [{ senseId: 'w:role#s3', glossZh: '职责' }, { senseId: 'w:role#s1', glossZh: '角色；作用〔看：戏里〕' }])
  {
    const base = Date.parse('2026-12-21T10:00:00Z')
    const at = minutes => new Date(base + minutes * 60_000).toISOString()
    const ledger12 = Array.from({ length: 12 }, (_, index) => ({ at: at(index), paperId: `p${index}` }))
    assert.deepEqual([1000, 1019, 3000, 3001].map(slowReadAction), ['ok', 'slow', 'slow', 'stop'])
    const readOnce = async (first, { ledger = ledger12 } = {}) => {
      const log = []; let fetched = 0
      const outcome = await readQueueConcentrated('now', async () => {
        fetched += 1
        if (first instanceof Error) throw first
        return { queue: `took ${first}`, headerMs: first, bytes: 9 }
      }, { reads: () => ledger, record: entry => log.push(entry) }).catch(error => error)
      return { outcome, fetched, log }
    }
    const one = await readOnce(1294)
    assert.deepEqual([one.outcome, one.fetched], ['took 1294', 1], 'a slow result is used, not read again')
    assert.deepEqual([one.log[0].paperId, one.log[0].headerMs, one.log[0].bytes, one.log[0].afterIdle, one.log[0].action], ['now', 1294, 9, false, 'slow'])
    const cold = await readOnce(1294, { ledger: [{ at: at(0), paperId: 'a' }, { at: at(6), paperId: 'now' }] })
    assert.equal(cold.log[0].afterIdle, true, 'the first read after more than five minutes is marked')
    const verySlow = await readOnce(3500)
    assert.deepEqual([verySlow.outcome.readSlow, verySlow.fetched, verySlow.log[0].action], [true, 1, 'stop'], 'over 3 s: stop at once')
    const down = await readOnce(Object.assign(new Error('HTTP 503'), { status: 503 }))
    assert.deepEqual([down.outcome.status, down.fetched], [503, 1], '5xx: stop at once')
    assert.equal((await readOnce(400)).log.length, 0)
  }
  await verifyStopFile()
  await verifyNoSense()
  await verifyRebuildPack()
  await verifyAutoSplit()
  // 续跑：读了没写完的卷要重读，写完的才跳过。
  const resumed = resumePoint(
    [{ at: '2026-12-21T16:00:00Z', paperId: 'a' }, { at: '2026-12-21T16:01:00Z', paperId: 'b' }, { at: '2026-12-21T15:00:00Z', paperId: 'c' }],
    [{ at: '2026-12-21T16:00:40Z', paperId: 'a' }, { at: '2026-12-21T15:00:40Z', paperId: 'c' }], '2026-12-21T15:58:00Z')
  assert.deepEqual([...resumed.finished], ['a'], 'only papers finished since then are skipped')
  assert.deepEqual(resumed.unfinished, ['b'], 'read but not written back: read it again')
  const hourNow = Date.parse("2026-12-21T10:00:00Z")
  const ledger = [{ at: '2026-12-21T08:59:00Z', rows: 500 }, { at: '2026-12-21T09:01:00Z', rows: 500 }, { at: '2026-12-21T09:59:00Z', rows: 300 }]
  assert.equal(rowsInLastHour(ledger, hourNow), 800, 'only the last 60 minutes count')
  assert.equal(chunkGapMs(500, 40_000), 45_000, 'a full chunk waits long enough to stay under the hourly limit even in a short window')
  assert.equal(chunkGapMs(10, 40_000), 20_000, 'small chunks still wait at least 20 seconds')
  assert.equal(chunkGapMs(10, 40_000, true), 5_000, 'small chunks wait 5 seconds when the server state can be read')
  assert.equal(chunkGapMs(101, 40_000, true), 20_000, 'larger chunks still wait 20 seconds')
  assert.equal(chunkGapMs(100, 40_000, true), 9_000, 'small chunks stay under the hourly limit too')
  {
    const { createSettle } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
    let clock = 0
    const settleWith = states => createSettle({ command: 'state', now: () => clock, pause: async ms => { clock += ms }, read: () => states.length > 1 ? states.shift() : states[0] })
    assert.equal(createSettle({ command: undefined }).small(), false, 'without the state command the gap stays at 20 seconds')
    const calm = settleWith([{ dirty: 3, stallMs: 0, errors: 0 }, { dirty: 0, stallMs: 200, errors: 0 }])
    await calm.wait(1)
    assert.equal(clock, 3_000, 'waits until the previous chunk is recomputed')
    assert.equal(calm.small(), true)
    for (const state of [{ dirty: 0, stallMs: 1_001, errors: 0 }, { dirty: 0, stallMs: 0, errors: 1 }]) {
      const rough = settleWith([state])
      await rough.wait(1)
      assert.equal(rough.small(), false, 'one 5xx or a stall over a second: back to 20 seconds')
    }
    await assert.rejects(settleWith([{ dirty: 2, stallMs: 0, errors: 0 }]).wait(1), /没重算完/, 'stops when the recompute takes over a minute')
    await assert.rejects(settleWith([{ dirty: 0 }]).wait(1), /没读全/)
    // 等不到上一块重算完：已发的照常记账，没发的留着。
    const { writeBackConcentrated } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
    const rows = 'abcdefgh'.split('').map(paperId => ({ paperId, blockKey: 'b', sentence: 0, start: 0, end: 1, senseId: 'w:x#s1' }))
    let slots = 0
    const stopped = await writeBackConcentrated('agent', rows, { record() {}, send: async (_source, chunk) => ({ accepted: chunk.length, rejected: [] }),
      waitSlot: async () => { slots += 1; if (slots === 2) throw new Error('没重算完，停') } })
    assert.deepEqual([stopped.sent.length, stopped.unsent.length, stopped.accepted], [4, 4, 4])
    assert.match(stopped.problem, /没重算完/)
  }
  assert.equal(readsInLastHour(ledger, hourNow), 2)
  // 撤下的同形混入义项（BUB-561）：判义不列、不写 sense-moves.json 的 moves 键。
  {
    const { resolveMoves, senseMoves, movedPick, movedLedgerRow, moveSingleSense, packetItem: pack } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
    const moves = senseMoves()
    assert.deepEqual(movedPick('w:feeling#s6', ['w:feeling', 'w:feel']), { senseId: 'w:feel#s1' })
    assert.deepEqual(movedPick('w:found#s4', ['w:found', 'w:find']), { senseId: 'w:find#s1' })
    assert.deepEqual(movedPick('w:left#s5', ['w:left', 'w:leave']), { senseId: 'w:leave#s1' })
    assert.deepEqual(movedPick('w:being#s4', ['w:being', 'w:be']), { senseId: null, reason: 'movedNull' })
    assert.deepEqual(movedPick('w:feeling#s6', ['w:feeling']), { senseId: null, reason: 'movedNoCandidate' })
    assert.deepEqual(movedPick('w:feel#s1', ['w:feel']), { senseId: 'w:feel#s1' }, 'other senses pass through')
    assert.deepEqual(movedPick('w:old#s2', ['w:old'], new Map([['w:old#s2', 'w:kept#s1']]), new Map([['w:old', 'w:kept']])),
      { senseId: 'w:kept#s1' }, 'a merged entry in an older packet counts as its kept entry')
    assert.deepEqual(movedPick('w:used-to-do#s1', ['w:used-to-do']), { senseId: 'w:used-to#s1' }, 'phrase merges keep their kept phrase')
    assert.equal(resolveMoves({ 'w:a#s1': 'p:b#s1' }, id => id === 'p:b').get('w:a#s1'), null, 'a phrase target counts as none')
    assert.equal(resolveMoves({ 'w:a#s1': 'w:b#s1', 'w:b#s1': 'w:c#s1' }).get('w:a#s1'), 'w:c#s1', 'chains end at the last target')
    for (const to of moves.values()) assert.ok(!to || !moves.has(to), 'no target is itself withdrawn')
    assert.deepEqual(movedLedgerRow({ entryId: 'w:feeling', senseId: 'w:feeling#s6', at: 1 }), { entryId: 'w:feel', senseId: 'w:feel#s1', at: 1 })
    const single = moveSingleSense({ items: [
      { candidates: ['w:argument'], singleSense: 'w:argument#s2' }, { candidates: ['w:being'], singleSense: 'w:being#s4' },
      { candidates: ['w:feeling'], singleSense: 'w:feeling#s6' }, { candidates: ['w:cat'], singleSense: 'w:cat#s1' }] })
    assert.deepEqual(single.queue.items.map(item => item.singleSense), ['w:argument#s1', null, null, 'w:cat#s1'])
    assert.deepEqual(single.counts, { movedNull: 1, movedNoCandidate: 1 })
    const feeling = pack({ paperId: 'p', blockKey: 'b', sentence: 0, start: 0, end: 7, surface: 'Feeling', sentenceText: 'Feeling tired, he left.', candidates: ['w:feeling', 'w:feel'] },
      { paper: { tier: 'mock' }, entries: { 'w:feeling': { headword: 'feeling', senses: [{ senseId: 'w:feeling#s1' }, { senseId: 'w:feeling#s6' }] }, 'w:feel': { headword: 'feel', senses: [{ senseId: 'w:feel#s1' }] } } }, 0)
    assert.deepEqual(feeling.entries.flatMap(entry => entry.senses.map(sense => sense.senseId)), ['w:feeling#s1', 'w:feel#s1'], 'withdrawn senses are not offered')
    console.log('ok withdrawn senses (sense-moves): never offered or written; picks go to their target or to Agent')
  }
  console.log('ok concentrated run: chunks of 500 rows / 4 papers, 04:00–04:30 PT quiet, rolling one-hour budget')
  console.log('ok single sense: a lone sense whose part of speech does not fit the headword goes to Agent')
  console.log('ok queue order gaokao first; auto budget fills the cap only while review-2 holds')
}

// markPhraseSwept：只认 phrases 题包（summary.papers），写回出问题或有 deferred 时不记已扫过；跑在子进程里，样本库指向临时目录。
async function verifyPhraseSweep() {
  const { execFileSync } = await import('node:child_process')
  const { mkdirSync, readFileSync, writeFileSync, existsSync } = await import('node:fs')
  const root = mkdtempSync(path.join(tmpdir(), 'otter-sweep-'))
  try {
    const library = path.join(root, 'library')
    mkdirSync(library)
    const item = (idx, paperId) => ({ idx, paperId, blockKey: 'b', sentence: idx, start: 0, end: 3, blockHash: 'h', entries: [{ entryId: 'w:kind-of', senses: [] }] })
    const packet = [item(0, 'p1'), item(1, 'p1'), item(2, 'p2')]
    const answers = [{ idx: 0, pick: 'NONE' }, { idx: 1, pick: 's1' }]
    const work = name => {
      const dir = path.join(root, name)
      mkdirSync(dir)
      return dir
    }
    const phraseDir = work('phrases')
    writeFileSync(path.join(phraseDir, 'summary.json'), JSON.stringify({ papers: [{ paperId: 'p1', complete: true }, { paperId: 'p2', complete: true }] }))
    const runDir = work('run')
    writeFileSync(path.join(runDir, 'summary.json'), JSON.stringify({ paperId: 'p1' }))
    const call = (dir, opts) => execFileSync(process.execPath, ['--input-type=module', '-e',
      `const m = await import(${JSON.stringify(fileURLToPath(new URL('./paper-dictionary/sense-judge/sense-judge.mjs', import.meta.url)))});` +
      `m.markPhraseSwept(${JSON.stringify(dir)}, ${JSON.stringify(packet)}, ${JSON.stringify(answers)}, ${JSON.stringify(opts)})`],
      { env: { ...process.env, OTTER_SENSE_LIBRARY: library }, stdio: ['ignore', 'ignore', 'inherit'] })
    const lines = name => existsSync(path.join(library, name))
      ? readFileSync(path.join(library, name), 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line)) : []
    call(runDir, {})
    assert.equal(lines('phrase-skip.ndjson').length, 0, 'run/daily work dirs never feed the phrase skip list')
    const agentDir = work('agent')
    writeFileSync(path.join(agentDir, 'summary.json'), JSON.stringify({ agentPack: true, papers: 2 }))
    call(agentDir, {})
    assert.equal(lines('phrase-skip.ndjson').length, 0, 'word rows of an agent pack are not phrases')
    packet[0].entries[0].headword = 'kind of'
    call(agentDir, {})
    assert.equal(lines('phrase-skip.ndjson').length, 1, 'phrase rows of an agent pack are')
    assert.equal(lines('auto-swept.ndjson').at(-1).reason, 'phrase-none')
    rmSync(path.join(library, 'phrase-skip.ndjson'))
    call(phraseDir, { incomplete: true })
    assert.equal(lines('phrase-skip.ndjson').length, 1, 'NONE anchors are skipped even when the write-back had a problem')
    assert.equal(lines('phrase-swept.ndjson').length, 0, 'a problem or deferred rows keep papers unswept')
    call(phraseDir, {})
    assert.deepEqual(lines('phrase-swept.ndjson').map(line => line.paperId), ['p1'], 'only papers whose phrase rows all have answers are swept')
    console.log('ok phrase sweep marks only fully answered phrase packets')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

// 短语判成义项后，它的固定词不再单独判义，空位里的词照常判（规划 12-17）；短语行没了（重建后不再匹配）单词回到待判。
async function verifyJudgedPhraseFixedWords() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'eqb-otter-phrase-fixed-')))
  try {
    const words = ['put', 'phone', 'down', 'look', 'forward', 'sky'].map(headword => word(headword))
    const putDown = ['w:put-down', { entryId: 'w:put-down', kind: 'phrase', headword: 'put down', variants: [], forms: [], lists: [], version: 1,
      pattern: { tokens: ['put', 'down'], separable: true, alternatives: [['put', 'down'], ['put', { slot: 'sb/sth' }, 'down']] } }]
    const lookForward = ['w:look-forward-to', { entryId: 'w:look-forward-to', kind: 'phrase', headword: 'look forward to', variants: [],
      forms: [], lists: [], pattern: null, version: 1 }]
    const all = new Map([...words, putDown, lookForward])
    all.sharedForms = {}
    const senses = new Map([...['w:put', 'w:phone', 'w:down', 'w:look', 'w:forward', 'w:sky'].map(id => senseEntry(id, 2)),
      senseEntry('w:put-down', 2, 'phrase'), senseEntry('w:look-forward-to', 1, 'phrase')])
    const body = 'He put his phone down. We look forward to the sky.'
    const index = openOtterIndex({ filePath: path.join(dir, 'otter.sqlite'), now: () => Date.UTC(2026, 11, 17) })
    index.syncEntries(all)
    indexPaper(index, paperFor('paper-mock-fixed', 'mock', body), { match: createIndexMatcher(all), matcherVersion: 'test-1' })
    const drain = steps => { for (let step = steps.next(); !step.done; step = steps.next()) { /* run */ } }
    drain(index.fillPaperCountsSteps())
    const surfaces = () => pendingForPaper(index, senses, 'paper-mock-fixed').items
      .filter(item => !item.candidates.some(id => senses.get(id)?.kind === 'phrase')).map(item => item.surface).sort()
    const pending = () => listQueuePapers(index).find(paper => paper.paperId === 'paper-mock-fixed').pending
    const rowsPending = () => pendingForPaper(index, senses, 'paper-mock-fixed').items.reduce((sum, item) => sum + item.candidates.length, 0)
    assert.deepEqual(surfaces(), ['down', 'forward', 'look', 'phone', 'put', 'sky'], 'before the phrases are judged every word is pending')
    const queue = pendingForPaper(index, senses, 'paper-mock-fixed')
    const phraseItem = id => queue.items.find(item => item.candidates.includes(id))
    assert.deepEqual(phraseItem('w:put-down').parts?.length, 2, 'a phrase with a gap carries its fixed-word parts')
    assert.equal(phraseItem('w:look-forward-to').parts, null, 'a contiguous phrase has no parts')
    const page = queuePage(queue, { kind: 'word', limit: 100, cursor: null })
    assert.deepEqual(page.items.filter(item => item.inPhrase).map(item => item.surface).sort(), ['down', 'forward', 'look', 'put'],
      'a pending phrase holds its fixed words, not the word in its gap')
    const anchorOf = item => ({ paperId: item.paperId, blockKey: item.blockKey, sentence: item.sentence, start: item.start, end: item.end, blockHash: item.blockHash })
    await writeSenseRows(index, senses, { source: 'agent', ruleVersion: 'agent-v1', rows: [
      { ...anchorOf(phraseItem('w:put-down')), entryId: 'w:put-down', senseId: 'w:put-down#s1' },
      { ...anchorOf(phraseItem('w:look-forward-to')), entryId: 'w:look-forward-to', senseId: 'w:look-forward-to#s1' }] })
    assert.deepEqual(surfaces(), ['phone', 'sky'], 'a judged phrase takes its fixed words out of the queue; the gap word stays')
    assert.equal(pending(), rowsPending(), 'the paper count leaves out the same rows as the queue')
    assert.equal(pending(), 2)
    // 口径版本变了：整列置空后重算，结果相同。
    index.setMeta('pending_rule', 'old-rule')
    drain(index.fillPaperCountsSteps())
    assert.equal(pending(), 2, 'a rule change recounts every paper under the current rule')
    // 回滚到旧代码：它的 bump 带着 paper_counts_generation 走、不碰 pending_rule_generation，按旧口径写了计数。
    // 升级回来时 pending_rule_generation 对不上，整列重算（eqb-reviewer 12-17 Must Fix）。
    {
      const db = new DatabaseSync(path.join(dir, 'otter.sqlite'))
      const next = String(Number(db.prepare("SELECT value FROM meta WHERE key = 'generation'").get().value) + 1)
      for (const key of ['generation', 'paper_counts_generation']) db.prepare('UPDATE meta SET value = ? WHERE key = ?').run(next, key)
      db.prepare("UPDATE paper_index SET pending_count = 6 WHERE paper_id = 'paper-mock-fixed'").run()
      db.close()
    }
    assert.equal(pending(), 6, 'the old code left an old-rule count')
    drain(index.fillPaperCountsSteps())
    assert.equal(pending(), 2, 'after a rollback and a redeploy the counts are redone under the current rule')
    // 短语行没了（这里：词典里删掉 put down 后重建这份卷；误配删行同理）：它的固定词回到待判。
    const without = new Map([...words, lookForward])
    without.sharedForms = {}
    index.syncEntries(without)
    indexPaper(index, paperFor('paper-mock-fixed', 'mock', body), { match: createIndexMatcher(without), matcherVersion: 'test-2' })
    assert.deepEqual(surfaces(), ['down', 'phone', 'put', 'sky'], 'when the phrase row is gone its words are pending again')
    assert.equal(pending(), rowsPending())
    index.close()
    console.log('ok judged phrases: fixed words leave the queue and the counts, gap words stay, words come back when the phrase row goes')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// 近邻 / 单义项的原始结果怎么分流（指导验收 12-21）：虚词不写也不交 Agent，单义项短语交 Agent，单义项实词先查再写，近邻实词照写。
async function verifyAutoSplit() {
  const { splitPicks, staleRows } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const sentenceText = 'They closely watched the of take part sky tonight.'
  const at = (surface, entryId, extra = {}) => { const start = sentenceText.indexOf(surface)
    return { blockKey: 'b', sentence: 0, start, end: start + surface.length, surface, sentenceText, candidates: [entryId], ...extra } }
  const items = [at('closely', 'w:closely'), at('watched', 'w:watch'), at('of', 'w:of'), at('take part', 'w:take-part'), at('sky', 'w:sky')]
  const senses = (...ids) => ids.map(senseId => ({ senseId, pos: 'n.' }))
  const queue = { items, entries: { 'w:closely': { kind: 'word', senses: senses('w:closely#s1') }, 'w:watch': { kind: 'word', senses: senses('w:watch#s1', 'w:watch#s2') },
    'w:of': { kind: 'word', senses: senses('w:of#s1', 'w:of#s2') }, 'w:take-part': { kind: 'phrase', senses: senses('w:take-part#s1') },
    'w:sky': { kind: 'word', senses: senses('w:sky#s1', 'w:sky#s2') } } }
  const pick = (i, source) => ({ blockKey: 'b', sentence: 0, start: items[i].start, end: items[i].end, entryId: items[i].candidates[0], senseId: `${items[i].candidates[0]}#s1`, source })
  const out = splitPicks(queue, { picks: [pick(0, 'single-sense'), pick(1, 'neighbor'), pick(2, 'neighbor'), pick(3, 'single-sense')], rest: [4] }, new Set(['w:of']))
  assert.deepEqual(out.autoReady.map(row => row.entryId), ['w:watch'], 'only neighbor content words are written directly')
  assert.deepEqual(out.singleCheck.map(row => row.entryId), ['w:closely'], 'single-sense content words wait for the entry check')
  assert.deepEqual(out.rest, [4, 3], 'a one-sense phrase goes to Agent; function words go nowhere')
  assert.equal(out.functionWords, 1)
  assert.equal(staleRows([{ source: 'neighbor' }, { source: 'neighbor', rule: 'neighbor-b-v1' }, { source: 'neighbor', rule: 'neighbor-d-v1' }, { source: 'single-sense' }]).length, 2,
    'flush refuses neighbor rows judged under another rule')
  console.log('ok auto split: function words are left alone, one-sense phrases go to Agent, one-sense words wait for the entry check')

  // 规则 D：少样本义项贴得近、或两个义项中心分不开，就不判。要 numpy；没有就明说跳过。
  const { execFileSync } = await import('node:child_process')
  const python = process.env.SENSE_PYTHON ?? 'python3'
  try { execFileSync(python, ['-c', 'import numpy'], { stdio: 'ignore' }) } catch { console.log('skip neighbor rule D: no numpy here'); return }
  const result = execFileSync(python, ['-c', `
import sys, json; sys.path.insert(0, sys.argv[1])
import numpy as np, neighbor as N
def unit(a): return np.array([np.cos(a), np.sin(a)], np.float32)
def case(groups):
    meta, vec = [], []
    for sense, angle, count in groups:
        for i in range(count): meta.append({'s': sense}); vec.append(unit(angle + i * 1e-4))
    return N.decide(unit(0), list(range(len(meta))), np.array(vec), meta)
print(json.dumps([case([('a', 0.05, 20), ('b', 1.5, 20)]), case([('a', 0.05, 20), ('b', 1.5, 3)]), case([('a', 0.05, 20), ('b', 0.2, 3)]), case([('a', 0.05, 20), ('b', 0.3, 20)])]))
`, fileURLToPath(new URL('./paper-dictionary/sense-judge/', import.meta.url))], { encoding: 'utf8' })
  assert.deepEqual(JSON.parse(result), [['a', 10], ['a', 10], null, null], 'far senses are judged; a thin sense close by, or two close centres, are not')
  console.log('ok neighbor rule D: a thin sense close by or two close centres stop the vote')
}

// 没有合适义台账：判过的处不再进任何一路；正文改过（blockHash 变）或词条多了没看过的义项，就放回。
async function verifyNoSense() {
  const { dropNoSense } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const at = (start, blockHash = 'h') => ({ paperId: 'p', blockKey: 'b', sentence: 0, start, end: start + 3, blockHash })
  const items = [{ ...at(0), candidates: ['w:hot'] }, { ...at(5), candidates: ['w:hot'] }, { ...at(9, 'new'), candidates: ['w:hot'] }, { ...at(14), candidates: ['w:hot', 'w:heat'] }]
  const queue = senses => ({ items, entries: { 'w:hot': { senses: senses.map(senseId => ({ senseId })) }, 'w:heat': { senses: [{ senseId: 'w:heat#s1' }] } } })
  const lines = [{ ...at(0), senseIds: ['w:hot#s1', 'w:hot#s2'] }, { ...at(9), senseIds: ['w:hot#s1', 'w:hot#s2'] }, { ...at(14), senseIds: ['w:hot#s1', 'w:hot#s2'] }]
  const starts = value => value.items.map(item => item.start)
  assert.deepEqual(starts(dropNoSense(queue(['w:hot#s1', 'w:hot#s2']), lines)), [5, 9, 14], 'only the settled place is skipped; a changed block or an unseen candidate entry comes back')
  assert.deepEqual(starts(dropNoSense(queue(['w:hot#s1', 'w:hot#s3']), lines)), [0, 5, 9, 14], 'a sense nobody has looked at brings the place back')
  assert.equal(dropNoSense(queue(['w:hot#s1']), []).items.length, 4)
  // 题包里答 NONE 的单词记账：短语、要重判的不进；记过的不重记；记完下次就跳过。
  const { noSenseLines } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const none = (start, headword, extra = {}) => ({ pick: 'NONE', item: { ...at(start), surface: 'hot', entries: [{ entryId: 'w:hot', headword, senses: [{ senseId: 'w:hot#s2' }, { senseId: 'w:hot#s1' }] }], ...extra } })
  const fresh = noSenseLines([none(5, 'hot'), none(20, 'hot up'), none(24, 'hot', { staleSense: 'w:hot#s1' })], [], '2026-12-25T00:00:00Z')
  assert.deepEqual(fresh.map(line => [line.start, line.senseIds]), [[5, ['w:hot#s1', 'w:hot#s2']]])
  assert.equal(noSenseLines([none(5, 'hot')], fresh, 'x').length, 0)
  assert.deepEqual(noSenseLines([{ ...none(5, 'hot'), second: 'NONE' }], fresh, 'x').map(line => line.confirmed), [true], 'the second reader adds a confirmed line')
  assert.deepEqual(starts(dropNoSense(queue(['w:hot#s1', 'w:hot#s2', 'w:hot#s9']), fresh, new Map([['w:hot#s9', null]]))), [0, 9, 14], 'a withdrawn sense was never on offer')
  console.log('ok no-sense ledger: settled places stay out until the text or the senses change')
}

// 重建新增的处自动出题包：四类记数、模拟卷也收、虚词和待判短语里的词不收、出过包的不再出。
async function verifyRebuildPack() {
  const { rebuildItems, unpackedRebuilds } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const block = (role, id) => JSON.stringify(['group:p:cloze', role, id])
  const at = (blockKey, start, end, surface, candidates) => ({ blockKey, sentence: 1, start, end, blockHash: 'h', surface, sentenceText: 'we take part in the new game', candidates, newCandidates: candidates })
  const text = block('paragraph', 'block:1')
  const old = block('paragraph', 'block:2')
  const option = block('option', 'question:p:41:aa:0')
  const word = (id, kind = 'word') => ({ headword: id.slice(2), kind, senses: [{ senseId: `${id}#s1`, glossZh: 'x' }] })
  const queue = { paper: { paperId: 'p', tier: 'mock' }, entries: { 'w:take-part': word('w:take-part', 'phrase'), 'w:part': word('w:part'), 'w:the': word('w:the'), 'w:new': word('w:new'), 'w:game': word('w:game') },
    items: [at(text, 3, 12, 'take part', ['w:take-part']), at(text, 8, 12, 'part', ['w:part']), at(text, 16, 19, 'the', ['w:the']), at(text, 20, 23, 'new', ['w:new']),
      at(text, 24, 28, 'game', ['w:game']), at(old, 24, 28, 'game', ['w:game']), at(option, 24, 28, 'game', ['w:game']), at(option, 20, 23, 'new', ['w:new'])] }
  const out = rebuildItems(queue, { functionWords: new Set(['w:the']), seenEntries: { 'w:take-part': ['x'], 'w:game': ['x'] }, judgedBlocks: new Set([`p|${old}|h`]) })
  assert.deepEqual(out.items.map(item => [item.surface, item.pendingClass]), [['take part', 'changed-text'], ['new', 'new-entry'], ['game', 'changed-text'], ['game', 'other'], ['game', 'cloze-option'], ['new', 'cloze-option']])
  assert.deepEqual(out.skipped, { functionWords: 1, inPendingPhrase: 1 })
  const none = { ...queue.items.at(-1), paperId: 'p', senseIds: ['w:new#s1'] }
  const options = (extra, from = queue) => rebuildItems(from, { functionWords: new Set(['w:the']), ...extra }).items.filter(item => item.optionGroup).map(item => [item.surface, item.optionGroupSize])
  assert.deepEqual(options({ noSense: [none] }), [['game', 2], ['new', 2]], 'one reader saying no sense: the option is asked again')
  assert.deepEqual(options({ noSense: [{ ...none, confirmed: true }] }), [['game', 1]], 'both readers: settled, the rest can go')
  const richer = { ...queue, items: [queue.items.at(-1)], entries: { ...queue.entries, 'w:new': { ...queue.entries['w:new'], senses: [{ senseId: 'w:new#s1' }, { senseId: 'w:new#s2' }] } } }
  assert.deepEqual(options({ noSense: [{ ...none, confirmed: true }] }, richer), [['new', 1]], 'a new sense brings back the missing option alone; the written ones are not asked')
  const extraOptions = [at(option, 3, 12, 'take part', ['w:take-part']), at(option, 8, 12, 'part', ['w:part']), at(option, 16, 19, 'the', ['w:the'])]
  const mixed = { ...queue, items: [...queue.items, ...extraOptions] }
  assert.deepEqual(options({}, mixed), [['game', 3], ['new', 3], ['take part', 3]], 'function words and words inside a phrase need no verdict')
  assert.deepEqual(options({ skipLines: [{ ...extraOptions[0], paperId: 'p', pick: 'UNSURE' }] }, mixed), [['game', 3], ['new', 3]], 'an unsure phrase keeps the question held')
  assert.ok(out.items.every(item => item.paperId === 'p'), 'delta files carry the paper id at the top only')
  const [first] = rebuildItems({ ...queue, items: [{ ...queue.items[0], sentenceText: 'take part' }] }).items
  assert.equal(first.rowClass, 'short')
  assert.equal(rebuildItems(queue, { skipLines: [{ ...out.items[0], pick: 'NONE' }] }).items.some(item => item.surface === 'take part'), false)
  assert.deepEqual(out.items.slice(-2).map(item => [item.optionGroup, item.optionGroupSize]), [['question:p:41', 2], ['question:p:41', 2]])
  const root = mkdtempSync(path.join(tmpdir(), 'otter-rebuild-'))
  for (const name of ['a', 'b', 'c']) mkdirSync(path.join(root, name, name === 'c' ? 'x' : 'papers'), { recursive: true })
  writeFileSync(path.join(root, 'a', 'packed.json'), '{}')
  assert.deepEqual(unpackedRebuilds(root), [], 'an export without summary.json is still running')
  for (const name of ['a', 'b']) writeFileSync(path.join(root, name, 'summary.json'), '{}')
  assert.deepEqual(unpackedRebuilds(root), [path.join(root, 'b')])
  assert.deepEqual(unpackedRebuilds(path.join(root, 'none')), [])
  rmSync(root, { recursive: true, force: true })
  console.log('ok rebuild pack: new places are packed once, in four classes, mock papers included')
}

// 停写标记在时，daily / flush / apply 三条路都发不出请求；进程被暂停再放行（部署守护的做法）也一样；删掉标记才发。
async function verifyStopFile() {
  const { spawn } = await import('node:child_process')
  const { createServer } = await import('node:http')
  const { once } = await import('node:events')
  const { inQuietWindow } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const root = mkdtempSync(path.join(tmpdir(), 'otter-stop-file-'))
  const hits = []
  const server = createServer((request, response) => {
    hits.push(`${request.headers['x-run'] ?? ''}${request.method} ${request.url}`)
    request.resume()
    request.on('end', () => { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify({ papers: [], accepted: 1, rejected: [] })) })
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const row = { paperId: 'p', blockKey: '["g","paragraph","b"]', sentence: 0, start: 0, end: 3, blockHash: 'h', surface: 'run' }
  const runs = ['daily', 'flush', 'apply'].map(name => {
    const library = path.join(root, name, 'library'); const work = path.join(root, name, 'work')
    mkdirSync(library, { recursive: true }); mkdirSync(work)
    const marker = path.join(library, 'stop-writing.json')
    writeFileSync(marker, JSON.stringify({ at: '2026-12-21T20:42:00-08:00', reason: 'check' }))
    writeFileSync(path.join(work, 'queue.json'), '{"items":[],"entries":{}}')
    writeFileSync(path.join(work, 'auto-rows.ndjson'), JSON.stringify({ ...row, entryId: 'w:run', senseId: 'w:run#s1', source: 'neighbor', rule: 'neighbor-d-v1' }) + '\n')
    writeFileSync(path.join(work, 'packet.ndjson'), JSON.stringify({ ...row, idx: 0, entries: [{ entryId: 'w:run', senses: [{ senseId: 'w:run#s1' }] }] }) + '\n')
    writeFileSync(path.join(work, 'answers.ndjson'), '{"idx":0,"pick":"w:run#s1"}\n')
    if (name === 'flush') writeFileSync(path.join(library, 'paper-held.ndjson'), JSON.stringify({ paperId: 'p', work }) + '\n')
    const args = { daily: ['daily', '--concentrated', '--max', '1'], flush: ['flush', '--concentrated', '--idle-minutes', '1'], apply: ['apply', work, '--concentrated'] }[name]
    const child = spawn(process.execPath, [fileURLToPath(new URL('./paper-dictionary/sense-judge/sense-judge.mjs', import.meta.url)), ...args], {
      env: { ...process.env, EQB_SENSE_BASE: `http://127.0.0.1:${server.address().port}`, EQBANK_AGENT_CLOUD_PASSWORD: 'x', OTTER_SENSE_LIBRARY: library,
        NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' }, stdio: ['ignore', 'ignore', 'pipe'] })
    const run = { name, child, marker, log: '' }
    child.stderr.on('data', chunk => { run.log += chunk })
    return run
  })
  const until = async (test, what) => {
    for (let i = 0; i < 150; i += 1) { if (test()) return; await new Promise(resolve => setTimeout(resolve, 100)) }
    assert.fail(`${what}\n${runs.map(run => `${run.name}: ${run.log}`).join('\n')}`)
  }
  try {
    await until(() => runs.every(run => run.log.includes('停写标记在')), 'every path waits at the marker')
    for (const run of runs) run.child.kill('SIGSTOP')
    for (const run of runs) run.child.kill('SIGCONT')
    await new Promise(resolve => setTimeout(resolve, 6_000))
    assert.deepEqual(hits, [], 'nothing is sent while the marker is there, also after stop and continue')
    for (const run of runs) assert.equal(run.child.exitCode, null, `${run.name} waits instead of ending`)
    // 只删 flush 的标记：它接着发，另外两条仍不发。
    rmSync(runs[1].marker)
    if (!inQuietWindow()) {
      await until(() => hits.some(hit => hit.includes('POST /api/paper-dictionary/sense-annotations')), 'after the marker is gone the write goes out')
      assert.equal(hits.filter(hit => hit.includes('GET /api/paper-dictionary')).length, 0, 'daily is still held')
    }
  } finally {
    for (const run of runs) run.child.kill('SIGKILL')
    server.close()
    rmSync(root, { recursive: true, force: true })
  }
  console.log('ok stop file: daily, flush and apply send nothing while it exists, also after SIGSTOP/SIGCONT')
}

// 单词义的释义带英文短语、短语里有词正好对着空：标了本文义就等于给答案，三路都不写（指导验收 12-28）。例句都是自造的。
{
  const { leaksAnswer, withoutLeaks, splitPicks } = await import('./paper-dictionary/sense-judge/sense-judge.mjs')
  const at = (marked, headword, glossZh) => {
    const [before, surface, after] = marked.split(/[[\]]/u)
    const start = [...before].length
    const id = `w:${headword}`
    return [{ sentenceText: before + surface + after, start, end: start + [...surface].length }, `${id}#s1`,
      { entries: new Map([[id, { headword, kind: 'word', senses: [{ senseId: `${id}#s1`, glossZh }] }]]),
        lemmas: text => new Map([['taken', new Set(['take'])]]).get(text) ?? null }]
  }
  const leaking = [
    ['The cost was taken __62__ [account].', 'account', '考虑到（take into account / take account of）', 'take into account'],
    ['Small shops [accounted] __65__ 40 percent of sales.', 'account', '占总量的某个比例（account for）', 'account for'],
    ['It felt like [bearing] __52__ to a change.', 'bear', '给某事作证（bear witness to）', 'bear witness to'],
    ['The old wall stands there, [bearing] witness __58__ the flood.', 'bear', '给某事作证（bear witness to）', 'bear witness to'],
    ['At last we __51__ him [down] near the lake.', 'down', '（track down）追查到', 'track down'],
    ['They enjoyed the trip __57__ the [full].', 'full', '充分地（to the full）', 'to the full'],
    ['She cried, then __53__ herself back [together].', 'together', '重新振作（pull oneself together）', 'pull oneself together'],
    ['He looked [down] ＿＿ nobody.', 'down', '轻视（look down on/upon）', 'look down on/upon'],
  ]
  const safe = [
    ['We must take [account] of time or __53__.', 'account', '考虑到（take into account / take account of / account for）'],
    ['The deal [paved] the way __61__ peace.', 'pave', '（pave the way）为……铺路'],
    ['He [dialed] the __49__ number twice.', 'dial', '拨号；调（dial up 调高）'],
    ['Long days wear __65__ (they) [out].', 'out', '使筋疲力尽（wipe out）'],
    ['I turned it [down] for lack of __49__.', 'down', '（turn down）拒绝'],
    ['In 2020 __58__ (use) [bearing] steel was cheap.', 'bear', '给某事作证（bear witness to）'],
    ['It was cold. __41__ [present] prices stayed low.', 'present', '现在'],
    ['Sales [accounted] for half of it.', 'account', '占总量的某个比例（account for）'],
  ]
  for (const [text, word, gloss, phrase] of leaking) assert.equal(leaksAnswer(...at(text, word, gloss)), phrase, text)
  for (const [text, word, gloss] of safe) assert.equal(leaksAnswer(...at(text, word, gloss)), null, text)

  const [item, senseId, catalog] = at(leaking[1][0], leaking[1][1], leaking[1][2])
  const answers = [{ idx: 0, pick: senseId }, { idx: 1, pick: 'NONE' }]
  assert.deepEqual(withoutLeaks(answers, new Map([[0, item], [1, item]]), catalog),
    [{ idx: 0, pick: 'UNSURE', leak: 'account for', leakSense: senseId }, { idx: 1, pick: 'NONE' }])
  // 近邻这一路用线上的词条：account 的「占……比例」。
  const real = 'Small shops like these accounted __65__ 40 percent of all sales last year.'
  const row = { blockKey: 'b', sentence: 1, start: 23, end: 32, surface: 'accounted', sentenceText: real, candidates: ['w:account'] }
  const queue = { entries: { 'w:account': { kind: 'word', headword: 'account', senses: [] } }, items: [row] }
  const picks = [{ ...row, entryId: 'w:account', senseId: 'w:account#s5', source: 'neighbor' }]
  const out = splitPicks(queue, { picks, rest: [] }, new Set())
  assert.deepEqual([out.autoReady.length, out.blankLeaks], [0, 1])
  queue.items[0] = { ...row, sentenceText: real.replace('__65__', 'for') }
  assert.equal(splitPicks(queue, { picks, rest: [] }, new Set()).autoReady.length, 1)
  console.log('ok a sense whose gloss spells out the blank next to it is never written')
}
