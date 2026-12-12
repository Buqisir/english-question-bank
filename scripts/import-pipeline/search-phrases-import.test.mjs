// 导题时写「可能的搜法」（BUB-382）：finish 按画像写请求、派小模型 worker，收它的文件绑成侧库。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { buildFastSearchPhrases, searchPhrasesAuthoredPath, searchPhrasesPath, searchPhrasesRequestPath } from './fast-import.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const paperId = 'phrase-paper'
const reading = `group:${paperId}:reading-a`
const continuation = `group:${paperId}:writing-continuation`
const phrases = ['城里养蜜蜂', '屋顶种花', '保护蜜蜂', '蜜蜂', '社区花园', '劳动教育', '讲城市养蜂的说明文', '蜂蜜从哪来']

function setup(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'eqb-search-phrases-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const ctx = { paperId, fast: path.join(dir, 'fast'), paperDir: path.join(dir, 'paper') }
  mkdirSync(ctx.fast); mkdirSync(ctx.paperDir)
  const publish = (summary) => {
    writeFileSync(path.join(ctx.paperDir, 'paragraph-summaries-v1.json'), JSON.stringify({ paperId,
      groups: [{ groupId: reading, paragraphs: [{ paragraphId: 'p1', summary }] },
        { groupId: continuation, paragraphs: [{ paragraphId: 'p2', summary: '小女孩帮迷路的小狗找主人。' }] }] }))
    writeFileSync(path.join(ctx.paperDir, 'public-search-metadata-v1.json'), JSON.stringify({ paperId, candidateDigest: `sha256:${'b'.repeat(64)}`,
      groups: [{ groupId: reading, family: 'reading', topicLabels: ['人与自然-环境保护-生物多样性'], genre: '说明' },
        { groupId: continuation, family: 'continuation-writing', topicLabels: [], genre: '记叙' },
        { groupId: `group:${paperId}:writing-application`, family: 'application-writing', topicLabels: [], genre: '应用', gist: '给外国朋友写邮件。' },
        { groupId: `group:${paperId}:listening-1`, family: 'listening' }] }))
  }
  const request = () => JSON.parse(readFileSync(searchPhrasesRequestPath(ctx)))
  const author = (run, edit = (group) => group) => writeFileSync(searchPhrasesAuthoredPath(ctx, run), JSON.stringify({ promptVersion: 'group-search-phrases-v1',
    groups: request().groups.map(group => edit({ groupId: group.groupId, profileHash: group.profileHash, phrases, phrasesEn: ['urban beekeeping'] })) }))
  return { ctx, publish, request, author }
}

const other = ['蜜蜂授粉', '城市生态', '保护蜜蜂', '养蜂人', '屋顶农场', '劳动教育', '讲城市养蜂的说明文', '生物多样性']
const check = (run) => execFileSync(process.execPath, [path.join(root, 'scripts/search-phrases/check-authored.mjs'),
  searchPhrasesRequestPath(ctxOf.current), searchPhrasesAuthoredPath(ctxOf.current, run)], { encoding: 'utf8', stdio: 'pipe' })
const ctxOf = { current: null }

test('finish writes a profile-only request and asks two small workers for the phrases', (t) => {
  const { ctx, publish, request } = setup(t)
  publish('城里人在屋顶养蜜蜂。')
  const result = buildFastSearchPhrases(ctx)
  assert.equal(result.skipped, '等写搜法 worker')
  assert.deepEqual(result.workers.map(worker => [worker.label, worker.tier]), [['写搜法 1', 'small'], ['写搜法 2', 'small']])
  assert.deepEqual(result.workers[1].outputs, [path.relative(root, searchPhrasesAuthoredPath(ctx, 2))])
  assert.match(result.workers[0].prompt, /check-authored\.mjs/u)
  assert.match(result.workers[0].prompt, /不要看本卷其他搜法文件/u)
  const written = request()
  assert.equal(written.input, 'profile-text')
  assert.ok(written.prompt.includes('exactly 8') && written.prompt.includes('phrasesEn'))
  assert.deepEqual(written.groups.map(group => group.groupId), [reading, continuation], 'application writing is out of scope')
  assert.ok(written.groups[0].text.startsWith('城里人在屋顶养蜜蜂。'))
  assert.equal(existsSync(searchPhrasesPath(ctx)), false)
})

test('the sidecar unions both worker files bound to the current profiles, reruns byte-stable, and re-asks for changed groups', (t) => {
  const { ctx, publish, request, author } = setup(t)
  ctxOf.current = ctx
  publish('城里人在屋顶养蜜蜂。')
  buildFastSearchPhrases(ctx)
  author(1, group => group.groupId === continuation ? { ...group, phrases: [...phrases.slice(0, 7), '2024年新题'] } : group)
  assert.equal(check(1).trim(), '搜法合格：2 组')
  // Only the first run is in: stored, one worker still owed.
  let result = buildFastSearchPhrases(ctx)
  assert.deepEqual(result.workers.map(worker => worker.label), ['写搜法 2'])
  assert.equal(result.oneRun, 2)
  author(2, group => ({ ...group, phrases: other, phrasesEn: ['bees', 'urban beekeeping'] }))
  result = buildFastSearchPhrases(ctx)
  assert.deepEqual(result.workers, [])
  assert.equal(result.groups, 2)
  assert.equal(result.oneRun, 0)
  const document = JSON.parse(readFileSync(searchPhrasesPath(ctx)))
  assert.equal(document.input, 'profile-text')
  assert.equal(document.generator, 'fast-import search-phrases workers (small x2)')
  assert.deepEqual(document.groups[reading].phrases, [...phrases, ...other.filter(phrase => !phrases.includes(phrase))])
  assert.deepEqual(document.groups[reading].phrasesEn, ['urban beekeeping', 'bees'])
  assert.equal(document.groups[reading].runs, 2)
  assert.ok(document.groups[continuation].dropped.some(item => item.phrase === '2024年新题' && item.reason === 'year'))
  const bytes = readFileSync(searchPhrasesPath(ctx))
  buildFastSearchPhrases(ctx)
  assert.deepEqual(readFileSync(searchPhrasesPath(ctx)), bytes)
  // A repair changes the reading summary: that group is stale in both files and goes back to both workers.
  publish('城里人在屋顶养蜜蜂，邻居起初反对。')
  const changed = buildFastSearchPhrases(ctx)
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(searchPhrasesPath(ctx))).groups), [continuation])
  assert.deepEqual(changed.workers.map(worker => worker.label), ['写搜法 1', '写搜法 2'])
  assert.match(changed.workers[0].prompt, /1 组要写/u)
  assert.deepEqual(changed.problems, [])
  assert.throws(() => check(1), (error) => {
    assert.match(error.stdout, /reading-a 的 profileHash 要原样照抄/u)
    return true
  })
  assert.equal(request().groups.length, 2)
  // No metadata: nothing stale survives to be uploaded.
  rmSync(path.join(ctx.paperDir, 'public-search-metadata-v1.json'))
  assert.ok(buildFastSearchPhrases(ctx).skipped)
  assert.equal(existsSync(searchPhrasesPath(ctx)), false)
})
