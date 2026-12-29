import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { authoredWithNotes, groupNotes, round2Prompts, splitSummaries } from './fast-import.mjs'
import { summaryTextProof } from './lib-blind-solve.mjs'
import { summaryUnreadableProblems } from './lib-blind-solve-import.mjs'
import { makeFixture } from '../verify-nck1-source-materialization.mjs'
import { enumerateParagraphSummaryTargets } from '../../server/paper-import-ai/paragraphSummaries.mjs'
import { preparePublicSearchMetadataRequest } from '../../server/paper-import-ai/publicSearchMetadata.mjs'

const keywords = ['城市养蜂', '蜜蜂授粉', '屋顶花园', '社区志愿者', '生物多样性', '食品安全']
const gist = '给外国朋友写邮件，感谢对方在交流活动中的帮助。'

function setup(t) {
  const fast = mkdtempSync(path.join(tmpdir(), 'eqb-group-keywords-'))
  t.after(() => rmSync(fast, { recursive: true, force: true }))
  const json = (file, value) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(value)) }
  const materialization = makeFixture()
  const targets = enumerateParagraphSummaryTargets(materialization)
  const digest = (c) => `sha256:${c.repeat(64)}`
  json(path.join(fast, 'summaries-request.json'), { schemaVersion: 'paragraph-summaries-request-v1', paperId: materialization.paperId,
    sourceDigest: digest('a'), candidateDigest: digest('b'), outputFile: 'paragraph-summaries-v1.json',
    groups: materialization.groups.filter(group => targets.some(target => target.groupId === group.groupId))
      .map(group => ({ groupId: group.groupId, targets: targets.filter(target => target.groupId === group.groupId) })) })
  json(path.join(fast, 'search-metadata-request.json'),
    preparePublicSearchMetadataRequest({ materialization, sourceDigest: digest('a'), candidateDigest: digest('b') }))
  const ctx = { paperId: materialization.paperId, fast, state: { data: {} } }
  ctx.state.data.summaryParts = splitSummaries(ctx, 3)
  const application = materialization.groups.find(group => group.family === 'application-writing').groupId
  const write = (edit = (notes) => notes) => {
    for (const part of ctx.state.data.summaryParts) {
      const request = JSON.parse(readFileSync(part.file))
      const notes = [...request.groups.map(group => ({ groupId: group.groupId, keywords })),
        ...request.gistGroups.map(group => ({ groupId: group.groupId, keywords, gist }))]
      json(part.file.replace(/request-(\d+)\.json$/u, 'part-$1.json'), { groups: [], groupNotes: edit(notes) })
    }
  }
  return { ctx, application, write, materialization, json, digest }
}

test('summary parts carry the application task and the keyword prompt, and the worker is asked for groupNotes', (t) => {
  const { ctx, application } = setup(t)
  const requests = ctx.state.data.summaryParts.map(part => JSON.parse(readFileSync(part.file)))
  assert.deepEqual(requests.flatMap(request => request.gistGroups.map(group => group.groupId)), [application])
  assert.ok(requests.every(request => request.keywordPrompt.includes('6 to 8')))
  assert.equal(requests.flatMap(request => request.gistGroups)[0].writingTask.taskType, 'application')
  writeFileSync(path.join(ctx.fast, 'config.json'), JSON.stringify({ paperId: ctx.paperId, listening: 'absent-by-exam-design' }))
  const prompts = round2Prompts({ ...ctx, paperDir: ctx.fast }).filter(prompt => prompt.kind === 'summaries')
  assert.ok(prompts.every(prompt => prompt.prompt.includes('groupNotes') && prompt.prompt.includes('keywordPrompt')))
})

test('writers of the writing passages also report print errors, and a part is rewritten once its text changes unrecorded', (t) => {
  const { ctx, application, materialization, json } = setup(t)
  assert.ok(ctx.state.data.summaryParts.every(part => !part.asksUnreadable), 'a paper without independent answering is not asked')
  Object.assign(ctx, { work: ctx.fast })
  ctx.state.data.blindSolve = true
  const split = (source, entries) => { ctx.state.data.summaryParts = splitSummaries(ctx, 3, summaryTextProof(source, entries)); return ctx.state.data.summaryParts }
  const asked = split(materialization).filter(part => part.asksUnreadable)
  assert.ok(asked.some(part => application in part.texts))
  writeFileSync(path.join(ctx.fast, 'config.json'), JSON.stringify({ paperId: ctx.paperId, listening: 'absent-by-exam-design' }))
  const told = round2Prompts({ ...ctx, paperDir: ctx.fast }).filter(({ prompt }) => prompt.includes('unreadable 数组'))
  assert.equal(told.length, asked.length)

  const partOf = part => part.file.replace(/request-(\d+)\.json$/u, 'part-$1.json')
  const author = unreadable => { for (const part of ctx.state.data.summaryParts) json(partOf(part), { groups: JSON.parse(readFileSync(part.file)).groups
    .map(({ groupId, targets }) => ({ groupId, paragraphs: targets.map(({ paragraphId }) => ({ paragraphId, summary: '' })) })), ...(part.asksUnreadable ? { unreadable } : {}) }) }
  author(undefined)
  assert.match(summaryUnreadableProblems(ctx, materialization).join(), /缺少 unreadable/u)
  author([])
  assert.deepEqual(summaryUnreadableProblems(ctx, materialization), [])

  const kept = () => ctx.state.data.summaryParts.map(part => existsSync(partOf(part)))
  const changed = structuredClone(materialization)
  const block = changed.groups.find(({ groupId }) => groupId === application).blocks.find(({ kind }) => kind === 'paragraph')
  const run = block.content.find(({ kind }) => kind === 'text'), now = run.text
  run.text = `${now} ADDED`
  split(changed, [{ groupId: application, now, fixed: run.text, applied: 1 }])
  assert.ok(kept().every(Boolean), 'a recorded correction keeps every part')
  assert.equal(ctx.state.data.summaryParts.filter(part => part.asksUnreadable).length, asked.length)
  run.text = `${now} OTHER`
  split(changed, [])
  assert.deepEqual(kept(), ctx.state.data.summaryParts.map(part => !(application in part.texts)))
})

test('groupNotes accepts complete notes and keeps gist only on application writing', (t) => {
  const { ctx, application, write, materialization } = setup(t)
  write()
  const notes = groupNotes(ctx)
  const summaryGroups = new Set(enumerateParagraphSummaryTargets(materialization).map(target => target.groupId))
  assert.equal(notes.length, summaryGroups.size + 1)
  assert.deepEqual(notes.filter(note => note.gist).map(note => note.groupId), [application])
})

test('groupNotes lists every problem at once', (t) => {
  const { ctx, application, write } = setup(t)
  write(notes => notes.slice(1).map(note => note.groupId === application ? { ...note, gist: 'short' }
    : { ...note, keywords: [...keywords.slice(0, 4), '阅读理解'], gist })
    .concat([{ groupId: 'group:foreign', keywords }]))
  assert.throws(() => groupNotes(ctx), (error) => {
    for (const fragment of ['缺', '不需要关键词的题组', '要 6–8 个', '题型词或泛词', '只有应用文写 gist', 'gist 长度']) {
      assert.ok(error.message.includes(fragment), `${fragment} in ${error.message}`)
    }
    return true
  })
})

test('a part requested before keywords existed owes none; notes may sit in another part after a redo', (t) => {
  const { ctx, application, write } = setup(t)
  write()
  const parts = ctx.state.data.summaryParts
  const owner = parts.find(part => JSON.parse(readFileSync(part.file)).gistGroups.length)
  const other = parts.find(part => part !== owner)
  // Move the application note into another part: still accepted.
  const read = part => JSON.parse(readFileSync(part.file.replace(/request-(\d+)\.json$/u, 'part-$1.json')))
  const save = (part, value) => writeFileSync(part.file.replace(/request-(\d+)\.json$/u, 'part-$1.json'), JSON.stringify(value))
  const ownerPart = read(owner), otherPart = read(other)
  const moved = ownerPart.groupNotes.find(note => note.groupId === application)
  ownerPart.groupNotes = ownerPart.groupNotes.filter(note => note !== moved)
  otherPart.groupNotes.push(moved)
  save(owner, ownerPart); save(other, otherPart)
  assert.ok(groupNotes(ctx).some(note => note.groupId === application && note.gist))
  // Legacy parts: no keywordPrompt and no groupNotes at all.
  for (const part of parts) {
    const request = JSON.parse(readFileSync(part.file)); delete request.keywordPrompt
    writeFileSync(part.file, JSON.stringify(request))
    save(part, { groups: [] })
  }
  assert.deepEqual(groupNotes(ctx), [])
})

test('only checked notes reach the sidecar; keywords or gist written by the metadata writer are dropped', (t) => {
  const { ctx, application, materialization } = setup(t)
  const request = JSON.parse(readFileSync(path.join(ctx.fast, 'search-metadata-request.json')))
  const reading = materialization.groups.find(group => group.family === 'reading').groupId
  const authoredFile = path.join(ctx.fast, 'search-metadata-authored.json')
  // A stray gist on reading would otherwise make finalize throw and the metadata step drop everything.
  const authored = { groups: request.sourceGroups.map(group => ({ groupId: group.groupId, family: group.family,
    ...(group.groupId === reading ? { gist: '阅读组不该有的大意句子。', keywords: ['乱写'] } : {}) })) }
  writeFileSync(authoredFile, JSON.stringify(authored))
  writeFileSync(path.join(ctx.fast, 'group-notes.json'), JSON.stringify([{ groupId: application, keywords, gist }]))
  const merged = JSON.parse(readFileSync(authoredWithNotes(ctx, authoredFile)))
  assert.equal(Object.hasOwn(merged.groups.find(group => group.groupId === reading), 'gist'), false)
  assert.equal(Object.hasOwn(merged.groups.find(group => group.groupId === reading), 'keywords'), false)
  assert.deepEqual(merged.groups.find(group => group.groupId === application), { groupId: application, family: 'application-writing', keywords, gist })
  // The metadata writer's contract does not offer keywords or gist.
  const groupProps = request.outputContract.properties.groups.items.allOf[0].properties
  assert.equal(Object.hasOwn(groupProps, 'keywords') || Object.hasOwn(groupProps, 'gist'), false)
})
