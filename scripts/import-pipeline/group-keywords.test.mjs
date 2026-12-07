import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { groupNotes, round2Prompts, splitSummaries } from './fast-import.mjs'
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
  return { ctx, application, write, materialization }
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
    for (const fragment of ['缺', '本分片以外', '要 6–8 个', '题型词或泛词', '只有应用文写 gist', 'gist 长度']) {
      assert.ok(error.message.includes(fragment), `${fragment} in ${error.message}`)
    }
    return true
  })
})
