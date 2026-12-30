#!/usr/bin/env node
// 误配标记接口（契约 §7.5）：只给 Owner 和导题账号；reason 必填；执行前必须预演并带 expect；
// 预演只读、不改 generation；预演之后数据变了就 409、什么也不写；标记后读侧不再出这一处，撤销后排重新匹配。
import './lib/reviewTestLockRoot.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { MISFIT_REMATCH_MAX_PAPERS, openOtterIndex, planSenseMisfits } from '../server/paper-dictionary/otterIndex.mjs'
import { MISFIT_CHUNK_PAPERS, misfitChunks } from '../server/paper-dictionary/otterWriter.mjs'
import { buildPaperIndex, createIndexMatcher, indexPaper, paperIndexMeta } from '../server/paper-dictionary/otterIndexer.mjs'
import { createSenseMisfitRoutes, parseMisfitBody } from '../server/paper-dictionary/senseMisfitRoutes.mjs'
import { pendingForPaper } from '../server/paper-dictionary/senseQueue.mjs'

const directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'eqb-otter-misfits-')))
const word = (headword, forms = [], kind = 'word') => [`w:${headword.replaceAll(' ', '-')}`, { entryId: `w:${headword.replaceAll(' ', '-')}`,
  kind, headword, variants: [], forms: forms.map(form => ({ form, tags: [] })), lists: ['3000'], pattern: null, version: 1 }]
const matchEntries = new Map([word('kind'), word('of'), word('sky'), word('kind of', [], 'phrase')])
const text = 'It is kind of cold. The sky is kind of grey. What kind of sky is it?'
const paper = { paperId: 'paper-mock-misfit', title: '误配 英语', versionName: 'v1', publicationDigest: 'sha256:misfit', visibility: 'public',
  tier: 'mock', year: 2026, groups: [{ groupId: 'group:paper-mock-misfit:reading-a', groupType: 'reading',
    passage: { paragraphs: [{ paragraphId: 'block:paper-mock-misfit:reading-a:1', text }] }, questions: [] }] }

try {
  const match = createIndexMatcher(matchEntries)
  const index = openOtterIndex({ filePath: path.join(directory, 'otter.sqlite'), now: () => Date.UTC(2026, 11, 13) })
  index.syncEntries(matchEntries)
  indexPaper(index, paper, { match, matcherVersion: 'test-1' })
  index.setMeta('index_enabled', '1')
  const phraseRows = () => index.db.prepare(`SELECT o.paper_id, o.block_key, o.sentence, o.start_cp, o.end_cp, o.entry_id, b.block_hash
    FROM occurrence o JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key WHERE o.entry_id = 'w:kind-of' ORDER BY o.id`).all()
  const all = phraseRows()
  assert(all.length >= 3, `kind of matched ${all.length} times`)
  // 「What kind of sky」 is not the phrase kind of (= 有点): that row is the misfit.
  const misfit = all.at(-1)
  const row = { paperId: misfit.paper_id, blockKey: misfit.block_key, sentence: misfit.sentence, start: misfit.start_cp, end: misfit.end_cp,
    entryId: misfit.entry_id, blockHash: misfit.block_hash }

  const routes = createSenseMisfitRoutes()
  const call = async (session, body) => {
    const sent = {}
    await routes[0].handle({ request: {}, response: { setHeader() {} }, url: new URL('http://x/api/paper-dictionary/sense-misfits'),
      context: { authMode: 'enforced', session, otterIndex: index, readJsonBody: async () => body,
        sendJson: (_r, status, payload) => Object.assign(sent, { status, payload }) } })
    return sent
  }
  const owner = { role: 'owner', accountKind: 'human', userId: 'u1' }
  const body = over => ({ action: 'mark', reason: 'kind of 在 what kind of 里不是短语', rows: [row], ...over })
  assert.equal((await call({ role: 'member', accountKind: 'human' }, body({ dryRun: true }))).status, 403)
  assert.equal((await call({ role: 'owner', accountKind: 'agent' }, body({ dryRun: true }))).status, 403, 'agent-cloud is not an import account')
  assert.equal((await call(owner, body({ dryRun: true, reason: ' ' }))).status, 400, 'reason is required')
  assert.equal((await call(owner, body({}))).status, 400, 'execution without a dry run is refused')
  assert.throws(() => parseMisfitBody(body({ action: 'delete', dryRun: true })), /action/)

  // 读侧（切换后）：词条计数和按词找篇章都要跟着标记/撤销变（存储线程 12-15 要求，entry_group.stem_hits 走同一差额）。
  const viewer = { staff: true, answers: true }
  const readSide = () => ({ counts: index.entrySummaries(['w:kind-of'], { viewer }).entries['w:kind-of']?.counts ?? null,
    hits: index.entryPassageGroups('w:kind-of', { viewer }).groups.reduce((sum, group) => sum + group.hits, 0) })
  // entry_group.stem_hits：按词找篇章用 hits − stem_hits 去掉题干；标记那一处是题干时它也要减 1。整条重算核对（audit）
  // 也不能找到差异，entry_facet / entry_group 都算在内。
  const stemHits = () => index.db.prepare(`SELECT COALESCE(SUM(stem_hits), 0) AS n FROM entry_group WHERE entry_id = 'w:kind-of'`).get().n
  const misfitRole = index.db.prepare(`SELECT role FROM occurrence WHERE paper_id = ? AND block_key = ? AND sentence = ? AND start_cp = ?
    AND entry_id = 'w:kind-of'`).get(misfit.paper_id, misfit.block_key, misfit.sentence, misfit.start_cp).role
  const auditClean = label => {
    index.setMeta('stat_audit_cursor', '')
    const steps = index.auditStatsSteps({ limit: 5000 })
    let step = steps.next()
    while (!step.done) step = steps.next()
    assert.deepEqual([step.value.fixed, step.value.listsFixed], [[], []], `${label}: a full recompute finds no difference`)
  }
  auditClean('before the mark')
  const readBefore = readSide()
  const stemBefore = stemHits()
  const generation = index.generation
  const dry = await call({ role: 'member', accountKind: 'import_agent', userId: 'agent-1' }, body({ dryRun: true }))
  assert.equal(dry.status, 200)
  assert.equal(dry.payload.rows, 1)
  assert.equal(index.generation, generation, 'a dry run does not write')
  assert.equal(phraseRows().length, all.length)

  const stale = await call(owner, body({ expect: { rows: 1, digest: `sha256:${'0'.repeat(64)}` } }))
  assert.equal(stale.status, 409, 'an execution that differs from its dry run is refused')
  assert.equal(phraseRows().length, all.length, 'and writes nothing')

  const done = await call(owner, body({ expect: { rows: dry.payload.rows, digest: dry.payload.digest } }))
  assert.equal(done.status, 200)
  assert.equal(done.payload.accepted, 1)
  assert.equal(phraseRows().length, all.length - 1, 'the misfit row left the index')
  assert.equal(readSide().counts.mock, readBefore.counts.mock - 1, 'entry counts drop with the mark')
  assert.equal(readSide().hits, readBefore.hits - (misfitRole === 'stem' ? 0 : 1), 'passage hits drop with the mark')
  assert.equal(stemHits(), stemBefore - (misfitRole === 'stem' ? 1 : 0), 'stem_hits drops when the marked row is a stem')
  auditClean('after the mark')
  const listed = index.reference.listEntryOccurrences('w:kind-of', { viewer: { staff: true, answers: true } })
  assert(listed.items.every(item => !(item.sentence === row.sentence && item.start === row.start)), 'occurrence lists drop it')
  const logged = index.db.prepare('SELECT action, actor, reason FROM sense_misfit_log').all()
  assert.deepEqual(JSON.parse(JSON.stringify(logged)), [{ action: 'mark', actor: 'owner:u1', reason: 'kind of 在 what kind of 里不是短语' }])
  assert.deepEqual((await call(owner, body({ dryRun: true }))).payload.rejected.map(item => item.reason), ['alreadyMarked'])

  indexPaper(index, { ...paper, versionName: 'v2', publicationDigest: 'sha256:misfit-2' }, { match, matcherVersion: 'test-1' })
  assert.equal(phraseRows().length, all.length - 1, 'a re-index keeps it out')

  const revokeDry = await call(owner, body({ action: 'revoke', dryRun: true }))
  const revoked = await call(owner, body({ action: 'revoke', expect: { rows: revokeDry.payload.rows, digest: revokeDry.payload.digest } }))
  assert.equal(revoked.status, 200)
  assert.deepEqual(revoked.payload.rematch, ['paper-mock-misfit'])
  assert.equal(index.db.prepare('SELECT matcher_version FROM paper_index WHERE paper_id = ?').get('paper-mock-misfit').matcher_version, '',
    'the paper is queued for a re-match')
  indexPaper(index, { ...paper, versionName: 'v3', publicationDigest: 'sha256:misfit-3' }, { match, matcherVersion: 'test-1' })
  assert.equal(phraseRows().length, all.length, 'after the re-match the row is back')
  assert.deepEqual(readSide(), readBefore, 'counts and passage hits come back after revoke + re-match')
  assert.equal(stemHits(), stemBefore, 'stem_hits comes back after revoke + re-match')
  auditClean('after revoke + re-match')
  // The same revoke landing while the paper is being rebuilt with nothing to change (BUB-788): the write must not go by
  // the plan made before it, which would stamp the paper as current and lose the revoke for good.
  {
    // From this connection, and from another one (the command-line tools open their own).
    for (const from of ['this connection', 'another connection']) {
      const markAgain = await call(owner, body({ dryRun: true }))
      await call(owner, body({ expect: { rows: markAgain.payload.rows, digest: markAgain.payload.digest } }))
      assert.equal(phraseRows().length, all.length - 1)
      const { blocks, rows, strays } = buildPaperIndex(paper, { match })
      const steps = index.replacePaperSteps(paperIndexMeta(paper, 'test-1'), blocks, rows, strays)
      steps.next()
      assert(!index.writeOpen(), 'the plan is still being made')
      const writer = from === 'this connection' ? index : openOtterIndex({ filePath: path.join(directory, 'otter.sqlite'), now: () => Date.UTC(2026, 11, 13) })
      assert.deepEqual(writer.writeSenseMisfits([{ ...row }], { action: 'revoke', actor: 'test', reason: 'during a rebuild' }).rematch, [paper.paperId])
      if (writer !== index) writer.close()
      while (!steps.next().done);
      assert.equal(phraseRows().length, all.length, `a revoke from ${from} during the rebuild brings the row back`)
      auditClean(`after a revoke from ${from} during a rebuild`)
    }
    // Nothing to change: no row is written, but the version, the counts and the generation are.
    index.db.exec('UPDATE paper_index SET pending_count = 99')
    const before = index.generation
    const kept = indexPaper(index, { ...paper, versionName: 'v4', title: '改了标题' }, { match, matcherVersion: 'test-2' })
    assert.deepEqual({ ...kept.changed, stored: 0 }, { inserted: 0, updated: 0, removed: 0, stored: 0 })
    const stored = index.db.prepare('SELECT version_name, title, matcher_version, pending_count FROM paper_index').get()
    assert.deepEqual([stored.version_name, stored.title, stored.matcher_version], ['v4', '改了标题', 'test-2'])
    assert.notEqual(stored.pending_count, 99, 'the pending count is made again')
    assert(index.generation > before, 'readers keyed by the generation see the new version')
    auditClean('after an unchanged rebuild')
    console.log('ok sense misfits: a revoke during an unchanged rebuild is kept; an unchanged paper still gets its version, counts and generation')
  }
  // clear: only automatic sources (neighbor / single-sense); the row goes back to pending, the paper is re-matched, the
  // old sense is kept in the log.
  const skyRow = index.db.prepare(`SELECT o.paper_id, o.block_key, o.sentence, o.start_cp, o.end_cp, o.entry_id, b.block_hash FROM occurrence o
    JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key WHERE o.entry_id = 'w:sky' ORDER BY o.id`).all()
  const anchorOf = r => ({ paperId: r.paper_id, blockKey: r.block_key, sentence: r.sentence, start: r.start_cp, end: r.end_cp, entryId: r.entry_id, blockHash: r.block_hash })
  index.writeSenseAnnotations([{ ...anchorOf(skyRow[0]), senseId: 'w:sky#s1' }], { source: 'single-sense', ruleVersion: 'single-sense-v1' })
  index.writeSenseAnnotations([{ ...anchorOf(skyRow[1]), senseId: 'w:sky#s1' }], { source: 'agent', ruleVersion: 'agent-v1' })
  const pendingBefore = index.db.prepare('SELECT pending_count FROM paper_index WHERE paper_id = ?').get('paper-mock-misfit').pending_count
  const clearBody = over => ({ action: 'clear', reason: 'BUB-509 单义项直判没看折叠义', rows: skyRow.slice(0, 2).map(anchorOf), ...over })
  const clearDry = await call(owner, clearBody({ dryRun: true }))
  assert.equal(clearDry.payload.rows, 1, 'only the single-sense annotation can be cleared')
  assert.deepEqual(clearDry.payload.rejected.map(item => item.reason), ['protectedSource'], 'an Agent annotation is protected')
  const cleared = await call(owner, clearBody({ expect: { rows: clearDry.payload.rows, digest: clearDry.payload.digest } }))
  assert.equal(cleared.status, 200)
  assert.deepEqual(cleared.payload.rematch, ['paper-mock-misfit'])
  assert.equal(index.db.prepare('SELECT pending_count FROM paper_index WHERE paper_id = ?').get('paper-mock-misfit').pending_count, pendingBefore + 1,
    'the cleared row is pending again')
  assert.equal(index.db.prepare("SELECT COUNT(*) AS n FROM sense_annotation WHERE entry_id = 'w:sky'").get().n, 1, 'the Agent annotation stays')
  const clearLog = index.db.prepare("SELECT detail FROM sense_misfit_log WHERE action = 'clear'").all()
  assert.deepEqual(clearLog.map(row => JSON.parse(row.detail)), [{ senseId: 'w:sky#s1', source: 'single-sense', ruleVersion: 'single-sense-v1' }])
  indexPaper(index, { ...paper, versionName: 'v4', publicationDigest: 'sha256:misfit-4' }, { match, matcherVersion: 'test-1' })
  assert.equal(index.db.prepare("SELECT COUNT(*) AS n FROM occurrence WHERE entry_id = 'w:sky' AND sense_id IS NULL").get().n, skyRow.length - 1,
    'after the re-match the cleared row stays pending')
  // 按类清理旧数据（12-21 指导验收）：legacy 只在 sources 里显式写了才清，且要 ruleVersion；agent、editor 怎么都不清；
  // 带 legacy 的预演指纹和默认的不同，拿默认预演的 expect 去执行会 409。
  const kindRow = index.db.prepare(`SELECT o.paper_id, o.block_key, o.sentence, o.start_cp, o.end_cp, o.entry_id, b.block_hash FROM occurrence o
    JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key WHERE o.entry_id = 'w:kind-of' AND o.sense_id IS NULL ORDER BY o.id`).get()
  index.writeSenseAnnotations([{ ...anchorOf(skyRow[0]), senseId: 'w:sky#s1' }], { source: 'legacy', ruleVersion: 'legacy-import' })
  index.writeSenseAnnotations([{ ...anchorOf(kindRow), senseId: 'w:kind-of#s1' }], { source: 'editor', ruleVersion: 'editor-v1' })
  const legacyRows = [skyRow[0], skyRow[1], kindRow].map(anchorOf)
  const legacyBody = over => ({ action: 'clear', reason: 'form 义项按类清理', rows: legacyRows, ...over })
  const defaultDry = await call(owner, legacyBody({ dryRun: true }))
  assert.equal(defaultDry.payload.rows, 0, 'without sources legacy stays protected')
  assert.deepEqual(defaultDry.payload.rejected.map(item => item.reason), ['protectedSource', 'protectedSource', 'protectedSource'])
  assert.deepEqual(defaultDry.payload.sources, ['neighbor', 'single-sense'])
  assert.equal((await call(owner, legacyBody({ dryRun: true, sources: ['legacy'] }))).status, 400, 'legacy needs a ruleVersion')
  for (const sources of [['agent'], ['editor'], ['legacy', 'agent'], [], 'legacy']) {
    assert.equal((await call(owner, legacyBody({ dryRun: true, sources, ruleVersion: 'form-class-1' }))).status, 400, `sources ${JSON.stringify(sources)} is refused`)
  }
  assert.equal((await call(owner, { ...legacyBody({ dryRun: true, sources: ['legacy'], ruleVersion: 'form-class-1' }), action: 'revoke' })).status, 400,
    'sources only goes with clear')
  assert.throws(() => planSenseMisfits(index.db, legacyRows, 'clear', { sources: ['editor'] }), /sources/)
  const legacyDry = await call(owner, legacyBody({ dryRun: true, sources: ['legacy', 'neighbor', 'single-sense'], ruleVersion: 'form-class-1' }))
  assert.equal(legacyDry.payload.rows, 1, 'only the legacy row is accepted')
  assert.deepEqual(legacyDry.payload.rejected.map(item => item.reason), ['protectedSource', 'protectedSource'], 'agent and editor stay protected')
  assert.deepEqual(legacyDry.payload.sources, ['legacy', 'neighbor', 'single-sense'])
  assert.notEqual(legacyDry.payload.digest, planSenseMisfits(index.db, [anchorOf(skyRow[0])], 'clear').digest, 'the digest carries the sources')
  const staleExpect = await call(owner, legacyBody({ sources: ['legacy', 'neighbor', 'single-sense'], ruleVersion: 'form-class-1',
    expect: { rows: 1, digest: planSenseMisfits(index.db, [anchorOf(skyRow[0])], 'clear', { sources: ['legacy'] }).digest } }))
  assert.equal(staleExpect.status, 409, 'an expect from another source set does not run')
  const legacyCleared = await call(owner, legacyBody({ sources: ['legacy', 'neighbor', 'single-sense'], ruleVersion: 'form-class-1',
    expect: { rows: legacyDry.payload.rows, digest: legacyDry.payload.digest } }))
  assert.equal(legacyCleared.status, 200)
  assert.equal(legacyCleared.payload.accepted, 1)
  assert.deepEqual(index.db.prepare("SELECT source FROM sense_annotation WHERE entry_id IN ('w:sky', 'w:kind-of') ORDER BY source").all()
    .map(row => row.source), ['agent', 'editor'], 'agent and editor annotations stay')
  const legacyLog = index.db.prepare("SELECT actor, reason, rule_version, detail FROM sense_misfit_log WHERE action = 'clear' ORDER BY id DESC LIMIT 1").get()
  assert.deepEqual({ ...legacyLog, detail: JSON.parse(legacyLog.detail) }, { actor: 'owner:u1', reason: 'form 义项按类清理', rule_version: 'form-class-1',
    detail: { senseId: 'w:sky#s1', source: 'legacy', ruleVersion: 'legacy-import' } }, 'the clear is in the audit log')
  indexPaper(index, { ...paper, versionName: 'v5', publicationDigest: 'sha256:misfit-5' }, { match, matcherVersion: 'test-1' })
  auditClean('after a legacy clear + re-match')
  index.writeSenseAnnotations([{ ...anchorOf(skyRow[0]), senseId: 'w:sky#s1' }], { source: 'legacy-moved', ruleVersion: 'legacy-move' })
  assert.deepEqual(planSenseMisfits(index.db, [anchorOf(skyRow[0])], 'clear', { sources: ['legacy'] }).rejected.map(item => item.reason),
    ['protectedSource'], 'legacy-moved stays protected even with legacy listed')
  // 已判义的一处不能直接 mark（歧义组靠判义定下时组里其他候选回不来）：先 clear 再 mark。
  assert.deepEqual(planSenseMisfits(index.db, [anchorOf(skyRow[1])], 'mark').rejected.map(item => item.reason), ['annotated'])
  // 存储线程审查 12-15：一批只能让 15 份卷排重新匹配（含之前没跑完的），否则对账走整库重算；写入按卷分块。
  const copies = Array.from({ length: MISFIT_REMATCH_MAX_PAPERS + 2 }, (_, i) => ({ ...paper, paperId: `paper-mock-misfit-${i}`,
    publicationDigest: `sha256:misfit-copy-${i}`, groups: paper.groups.map(group => ({ ...group, groupId: group.groupId.replace('paper-mock-misfit', `paper-mock-misfit-${i}`),
      passage: { paragraphs: group.passage.paragraphs.map(p => ({ ...p, paragraphId: p.paragraphId.replace('paper-mock-misfit', `paper-mock-misfit-${i}`) })) } })) }))
  for (const copy of copies) indexPaper(index, copy, { match, matcherVersion: 'test-1' })
  const firstSky = index.db.prepare(`SELECT o.paper_id, o.block_key, o.sentence, o.start_cp, o.end_cp, o.entry_id, b.block_hash FROM occurrence o
    JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key WHERE o.entry_id = 'w:sky' AND o.paper_id LIKE 'paper-mock-misfit-%'
    GROUP BY o.paper_id ORDER BY o.paper_id`).all().map(anchorOf)
  index.writeSenseAnnotations(firstSky.map(r => ({ ...r, senseId: 'w:sky#s1' })), { source: 'neighbor', ruleVersion: 'neighbor-b-v1' })
  const wide = planSenseMisfits(index.db, firstSky, 'clear')
  const waitingNow = index.db.prepare("SELECT COUNT(*) AS n FROM paper_index WHERE matcher_version = ''").get().n
  assert.equal(wide.papers, MISFIT_REMATCH_MAX_PAPERS - waitingNow, 'papers already waiting for a re-match count toward the cap')
  assert.equal(wide.rejected.filter(item => item.reason === 'tooManyPapers').length, firstSky.length - wide.papers)
  assert.equal(planSenseMisfits(index.db, firstSky, 'mark').rejected.filter(item => item.reason === 'tooManyPapers').length, 0, 'mark re-matches nothing')
  const chunks = misfitChunks(Array.from({ length: 50 }, (_, i) => ({ paperId: `p${i}` })))
  assert(chunks.every(chunk => new Set(chunk.map(r => r.paperId)).size <= MISFIT_CHUNK_PAPERS), 'each transaction holds a few papers')
  assert.equal(chunks.flat().length, 50)
  const big = misfitChunks(Array.from({ length: 1200 }, () => ({ paperId: 'one' })))
  assert.deepEqual(big.map(chunk => chunk.length), [500, 500, 200], 'and at most 500 rows')
  assert.deepEqual(misfitChunks([]), [[]])
  console.log('ok sense misfits: revoke/clear cap the papers waiting for a re-match; writes go a few papers per transaction')
  console.log('ok sense misfits: Owner/import only, dry run first and read-only, stale plans refused, marked rows leave and come back on revoke; clear touches only automatic senses, legacy only when asked, never agent/editor')
  index.close()

  // 已判短语的固定词不算待判（存储线程 75a492c5e）；短语行被标误配删掉后，它的固定词回到待判，
  // 卷的待判计数在同一事务里跟着变（refreshPaperCounts），和队列一致。
  {
    const fixedIndex = openOtterIndex({ filePath: path.join(directory, 'fixed.sqlite'), now: () => Date.UTC(2026, 11, 17) })
    fixedIndex.syncEntries(matchEntries)
    const fixedPaper = { ...paper, paperId: 'paper-mock-fixed', groups: [{ ...paper.groups[0], groupId: 'group:paper-mock-fixed:reading-a',
      passage: { paragraphs: [{ paragraphId: 'block:paper-mock-fixed:reading-a:1', text: 'It is kind of cold. The sky is blue.' }] } }] }
    indexPaper(fixedIndex, fixedPaper, { match, matcherVersion: 'test-1' })
    fixedIndex.setMeta('index_enabled', '1')
    const senseOf = (id, kind = 'word') => [id, { entryId: id, kind, headword: id.slice(2), senses: [1, 2].map(n => ({ senseId: `${id}#s${n}`, glossZh: `义${n}` })) }]
    const senses = new Map([senseOf('w:kind'), senseOf('w:of'), senseOf('w:sky'), senseOf('w:kind-of', 'phrase')])
    const queue = () => pendingForPaper(fixedIndex, senses, 'paper-mock-fixed').items
    const words = () => queue().filter(item => !item.candidates.includes('w:kind-of')).map(item => item.surface).sort()
    const queueRows = () => queue().reduce((sum, item) => sum + item.candidates.length, 0)
    const pendingCount = () => fixedIndex.db.prepare('SELECT pending_count FROM paper_index WHERE paper_id = ?').get('paper-mock-fixed').pending_count
    const phraseRow = fixedIndex.db.prepare(`SELECT o.paper_id, o.block_key, o.sentence, o.start_cp, o.end_cp, o.entry_id, b.block_hash FROM occurrence o
      JOIN block b ON b.paper_id = o.paper_id AND b.block_key = o.block_key WHERE o.entry_id = 'w:kind-of'`).get()
    const phraseAnchor = { paperId: phraseRow.paper_id, blockKey: phraseRow.block_key, sentence: phraseRow.sentence, start: phraseRow.start_cp,
      end: phraseRow.end_cp, entryId: phraseRow.entry_id, blockHash: phraseRow.block_hash }
    assert.deepEqual(words(), ['kind', 'of', 'sky'])
    fixedIndex.writeSenseAnnotations([{ ...phraseAnchor, senseId: 'w:kind-of#s1' }], { source: 'neighbor', ruleVersion: 'neighbor-b-v1' })
    assert.deepEqual(words(), ['sky'], 'a judged phrase keeps its fixed words out of the queue')
    assert.equal(pendingCount(), queueRows(), 'and out of the paper count')
    const fixedCall = async (session, body) => {
      const sent = {}
      await routes[0].handle({ request: {}, response: { setHeader() {} }, url: new URL('http://x/api/paper-dictionary/sense-misfits'),
        context: { authMode: 'enforced', session, otterIndex: fixedIndex, readJsonBody: async () => body,
          sendJson: (_r, status, payload) => Object.assign(sent, { status, payload }) } })
      return sent
    }
    const run = async action => {
      const request = { action, reason: '误配：kind of 在这里不是短语（测试）', rows: [phraseAnchor] }
      const dry = await fixedCall(owner, { ...request, dryRun: true })
      assert.equal(dry.payload.rows, 1, `${action} dry run plans the phrase row`)
      const done = await fixedCall(owner, { ...request, expect: { rows: dry.payload.rows, digest: dry.payload.digest } })
      assert.equal(done.status, 200)
    }
    await run('clear')
    assert.equal(fixedIndex.db.prepare("SELECT COUNT(*) AS n FROM occurrence WHERE entry_id = 'w:kind-of'").get().n, 1, 'clear keeps the phrase row')
    assert.deepEqual(words(), ['kind', 'of', 'sky'], 'once the phrase is no longer judged its fixed words are pending again')
    assert.equal(pendingCount(), queueRows(), 'and counted again')
    await run('mark')
    assert.equal(fixedIndex.db.prepare("SELECT COUNT(*) AS n FROM occurrence WHERE entry_id = 'w:kind-of'").get().n, 0, 'the misfit phrase row is gone')
    assert.deepEqual(words(), ['kind', 'of', 'sky'], 'its fixed words are pending again')
    assert.equal(pendingCount(), queueRows(), 'the paper count moved in the same transaction')
    fixedIndex.close()
    console.log('ok sense misfits: marking a judged phrase row as a misfit puts its fixed words back to pending, counts included')
  }
} finally {
  rmSync(directory, { recursive: true, force: true })
}
