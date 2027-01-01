// The real fast-import.mjs on an invented paper, from the proofread pages to the finished done sheet. Drafts that
// writers hand in are fixed (authors.mjs) and both Review websites answer on this machine, so nothing is uploaded.
// One paper goes through every command in order, so it is one test: a later command needs what the earlier ones left.
import { deepStrictEqual, equal, match, ok, throws } from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test, { after } from 'node:test'
import * as people from '../../test-fixtures/paper-import/import-whole-v1/authors.mjs'
import { FLAGS, PAPER_ID } from '../../test-fixtures/paper-import/import-whole-v1/paper.mjs'
import { preparePaper } from '../../test-fixtures/paper-import/import-whole-v1/prep.mjs'
import { openDeepSeek, readAsk } from '../../test-fixtures/paper-import/import-whole-v1/deepseek.mjs'
import { openPublicSite } from '../../test-fixtures/paper-import/import-whole-v1/public.mjs'
import { openSite, TOKEN } from '../../test-fixtures/paper-import/import-whole-v1/site.mjs'
import { openWorkshop } from '../../test-fixtures/paper-import/import-whole-v1/workshop.mjs'

const shop = openWorkshop(PAPER_ID)
const localSite = await openSite({ directory: path.join(shop.base, 'local-site'), token: TOKEN })
const publicSite = await openPublicSite({ paperId: PAPER_ID, directory: path.join(shop.base, 'public-site') })
// What DeepSeek answers is set while the paper goes on.
let deepSeekSays
const deepSeek = await openDeepSeek(body => deepSeekSays(readAsk(body)))
shop.env.EQB_LECTURE_GO_URL = deepSeek.url
after(async () => { await deepSeek.close(); await localSite.close(); await publicSite.close(); shop.close() })
const { received } = publicSite
const SEEN = ['--screen', '抽查了两屏', '--pdf', '看了四份']

const decide = (adopted, entry) => {
  const findings = [1, 2, 3].map(reviewer => `1-${reviewer}-1`)
  const decisions = findings.map((id, index) => ({ id, ...(index < adopted ? entry : { decision: 'reject', reason: '和第一条重复' }) }))
  writeFileSync(path.join(shop.fast, 'lecture/review/decisions.json'), JSON.stringify({ decisions }))
  return decisions
}

test('a paper goes from its proofread pages to a finished done sheet', async t => {
  const started = Date.now()
  const at = name => t.diagnostic(`${name} ${Math.round((Date.now() - started) / 1000)} s`)
  shop.localReview(localSite.origin, TOKEN)
  // The answer page prints one answer with a capital: only the check of the finished paper asks about that.
  preparePaper(shop, { editAnswers: pages => pages.map(lines => lines.map(line => typeof line === 'string' ? line.replace('60.path', '60.Path') : line)), flags: { answers: { ...FLAGS.answers, 60: 'Path' } } })

  await shop.stop(/请对照录音、题目选项及官方答案审核/u, 'after-proofread')
  people.confirmTranscript(shop)
  await shop.pass('after-proofread')
  at('校对之后')

  const summaries = JSON.parse(readFileSync(path.join(shop.fast, 'summaries-request.json'), 'utf8')).groups
  for (const { sourceGroup, authoritativeAnswers } of summaries) {
    deepStrictEqual(authoritativeAnswers.map(({ questionId }) => questionId).sort(), (sourceGroup.questions ?? []).map(({ questionId }) => questionId).sort(), '写大意的人只拿到本组的答案')
  }
  match(String(summaries.reduce((sum, { authoritativeAnswers }) => sum + authoritativeAnswers.length, 0)), /^[1-9]/u)

  people.writeRoundTwo(shop)
  await shop.pass('finish')
  people.writeSearchPhrases(shop)
  const edges = JSON.parse(readFileSync(path.join(shop.fast, 'listening-edges/result.json'), 'utf8'))
  deepStrictEqual([edges.segments, edges.findings], [10, []], '听力开头结尾要两个引擎都核对过')
  at('收尾')

  await shop.stop(/听力讲解还没复核完/u, 'preview-local')
  equal(people.writeReviews(shop), 2)
  await shop.stop(/独立做题还差一遍/u, 'preview-local')
  // One answer is not the official one, so a second solver works the paper too.
  people.solve(shop, 'a', ['Q21'])
  await shop.stop(/独立做题还差一遍/u, 'preview-local')
  people.solve(shop, 'b')
  const [, key] = /语法填空第 60 题答案「Path」在句中却首字母大写[^[]*\[([0-9a-f]{16})\]/u.exec(await shop.stop(/排版自检有未处理的失败项/u, 'preview-local'))
  writeFileSync(path.join(shop.fast, 'paper-qa-decisions.json'), JSON.stringify({ decisions: [{ key, decision: 'source-as-is', reason: '答案页就是这样印的。' }] }))
  // A field the ownership table does not know stops the paper; one line there, and the same command goes on.
  const table = path.join(shop.root, 'scripts/loose-leaf/ownership-table.mjs')
  const registered = readFileSync(table, 'utf8')
  const frozenAt = shop.state().steps.freeze.finishedAt
  writeFileSync(table, registered.replace('paragraphs[]{paragraphId summary}', 'paragraphs[]{paragraphId}'))
  match(await shop.stop(/不能按题组拆开存/u, 'preview-local'), /归属表没有登记字段 paragraph-summaries-v1\.json[^]*按同类的写法登记/u)
  deepStrictEqual(localSite.store.agentPaperStatus(PAPER_ID).revisions.filter(({ reviewKind }) => reviewKind === 'candidate'), [], '停下以前没有上传')
  match(shop.next().next ?? '', /preview-local/u)
  writeFileSync(table, registered)
  await shop.pass('preview-local')
  equal(shop.state().steps.freeze.finishedAt, frozenAt, '补登记以后不重做 PDF')
  at('本机预览')

  shop.goPublic(publicSite)
  await shop.stop(/讲评不齐，不能送审/u, 'submit')
  throws(() => publicSite.store.agentPaperStatus(PAPER_ID), /Paper not found/u)
  shop.localReview(localSite.origin, TOKEN)
  // DeepSeek writes every group but grammar, which never passes the checks and goes to a worker.
  const drafts = people.lectureDrafts(shop)
  // Its 七选五 first quotes words that are not on the page, which the staged check lets through.
  const [clue, { topicClues }] = Object.entries(drafts.seven.questions)[0]
  deepSeekSays = ({ group, change }) => {
    if (group === 'grammar') return JSON.stringify(change ? { edits: [] } : {})
    if (group !== 'seven') return JSON.stringify(drafts[group])
    if (change) return match(change, /卷面上没有的话：「words it never had」/u) ?? JSON.stringify({ edits: [{ path: `/questions/${clue}/topicClues`, value: topicClues }] })
    return JSON.stringify({ ...drafts.seven, questions: { ...drafts.seven.questions, [clue]: { ...drafts.seven.questions[clue], topicClues: ['words it never had'] } } })
  }
  match(await shop.pass('lecture', '--lecture-writer', 'go-check'), /转给小工写的题组：\n- grammar：/u)
  deepStrictEqual(shop.next().queue.map(({ label }) => label), ['讲评 grammar'])
  equal(deepSeek.asked.filter(({ body }) => readAsk(body).group === 'grammar').length, 6, '写一次、退改五次')
  const asks = deepSeek.asked.length
  await shop.pass('lecture')
  equal(deepSeek.asked.length, asks, '写好的和转出去的都不再问 DeepSeek')
  match(await shop.stop(/只能选一个/u, 'lecture', '--short-lectures', 'on'), /--lecture-writer claude/u)
  await shop.pass('lecture', '--short-lectures', 'on', '--lecture-writer', 'claude')
  equal(shop.state().data.shortLectures, true)
  match(shop.next().queue.find(({ label }) => label === '讲评 grammar').prompt, /lecture\/short\/grammar\.md[^]*lecture-short\.mjs check \S+ grammar/u)
  people.writeLectures(shop)
  const grammarOverview = people.writeGrammarShort(shop)
  const quoteThePaper = people.spoilLecture(shop, 'seven', ({ questions }) => { Object.values(questions)[0].topicClues = ['words it never had'] })
  const finishTheLetter = people.spoilLecture(shop, 'application', draft => { draft.reviewCard = {} })
  match(await shop.stop(/讲评草稿不合格（application）/u, 'lecture'), /交回写该组的 worker 改草稿/u)
  equal(grammarOverview(), '短稿写的简介。', '短稿由程序补成全稿，再合稿')
  finishTheLetter()
  match(await shop.stop(/讲评和卷面对不上/u, 'lecture'), /^- seven（.*「words it never had」/mu)
  quoteThePaper()
  // Two readers, and a third for the first papers DeepSeek writes. One finding is fixed, one is not.
  await shop.pass('lecture', '--short-lectures', 'off', '--lecture-writer', 'go-check')
  equal(people.writeReviews(shop, [{ group: 'cloze', question: '41', problem: '简介说错了', evidence: '原文第一段', suggestion: '改简介' }]), 3)
  deepSeekSays = ({ draft, change }) => JSON.stringify({ edits: /写清楚点/u.test(change) ? [{ path: `/groups/${Object.keys(draft.groups)[0].replaceAll('/', '~1')}/overview`, value: '改对了的简介。', finding: '1-1-1' }] : [], rejected: [] })
  decide(1, { decision: 'adopt', reason: '确实错了' })
  match(await shop.stop(/按采纳的意见改过了/u, 'lecture'), /【cloze】\n {2}没有改动\n要确认的意见：\n- 1-1-1 [^\n]*（DeepSeek 没说这条改了哪里）/u)
  const once = deepSeek.asked.length
  await shop.stop(/没有改动/u, 'lecture')
  equal(deepSeek.asked.length, once, '同一条意见只发一次')
  decide(1, { decision: 'adopt', reason: '确实错了，简介写清楚点' })
  match(await shop.stop(/按采纳的意见改过了/u, 'lecture'), /改后：改对了的简介。/u)
  // A command that was killed before it could show the changes: the next one shows them, whoever writes now.
  writeFileSync(path.join(shop.fast, 'lecture/go/unseen.json'), JSON.stringify([{ round: 1, key: 'cloze' }]))
  decide(1, { decision: 'adopt', reason: '确实错了，简介写清楚点', changed: '早就填了' })
  match(await shop.stop(/上次中途停了/u, 'lecture', '--lecture-writer', 'claude'), /改后：改对了的简介。/u)
  decide(1, { decision: 'adopt', reason: '确实错了，简介写清楚点', changed: '简介改对了' })
  match(await shop.pass('lecture'), /目检解析 PDF 后运行/u, '讲评装回以前要先看过 PDF')
  match(await shop.pass('lecture'), /讲评已装回本卷/u)
  at('讲评')

  shop.goPublic(publicSite)
  await shop.pass('submit')
  const sent = () => ({ vectors: Object.keys(received.vectors).length, phrases: Object.keys(received.phrases).length,
    speech: Object.keys(received.speech?.segments ?? {}).length, labels: Object.keys(received.labels?.questions ?? {}).length,
    topics: Object.keys(received.topics).length, tracks: Object.keys(received.renditions), cards: received.cards?.cards.length ?? 0 })
  // What goes beside the revision, before the done sheet could fill it in.
  const submitted = { vectors: 7, phrases: 8, speech: 10, labels: 20, topics: 0, tracks: [], cards: 0 }
  deepStrictEqual(sent(), submitted)
  at('送审')
  await shop.stop(/先对这次送审的版本运行 report/u, 'soft-publish')
  equal(publicSite.published, null)
  await shop.pass('report', ...SEEN)
  await shop.pass('cards')
  people.writeCards(shop)
  await shop.pass('cards')
  people.checkCards(shop)
  await shop.pass('cards')
  await shop.pass('soft-publish')
  equal(publicSite.published?.revisionId, shop.state().steps.push.result.revisionId)
  deepStrictEqual(sent(), { ...submitted, topics: 10, tracks: ['opus24', 'aac32'], cards: 1 })
  at('软发布')

  match(await shop.stop(/完工单有缺或过期的项/u, 'done-check'), /没导完：走查缺；等批量补：新三款 PDF/u)
  people.closePaper(shop, publicSite.published.revisionId)
  // One group's search phrases are gone online: the done sheet sends them again from this machine.
  const [lost] = Object.keys(received.phrases)
  delete received.phrases[lost]
  match(await shop.pass('done-check'), /完工单补一次：搜法[^]*这份卷该做的都齐了/u)
  ok(received.phrases[lost])
  const sheet = JSON.parse(readFileSync(path.join(shop.fast, 'done-sheet.json'), 'utf8'))
  equal(sheet.items.find(({ key }) => key === 'takesApart').status, '齐了')
  at('完工单')
  shop.assertStayedHere()
})
