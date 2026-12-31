// The real fast-import.mjs (see fast-import-whole.test.mjs) on the same invented paper with a fault in each part it
// looks over after proofreading. It has to stop for every one, and go on once all are put right.
import { deepStrictEqual, equal, match, ok } from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import test, { after } from 'node:test'
import { confirmTranscript } from '../../test-fixtures/paper-import/import-whole-v1/authors.mjs'
import { FLAGS, PAPER_ID } from '../../test-fixtures/paper-import/import-whole-v1/paper.mjs'
import { preparePaper } from '../../test-fixtures/paper-import/import-whole-v1/prep.mjs'
import { openSite, TOKEN } from '../../test-fixtures/paper-import/import-whole-v1/site.mjs'
import { openWorkshop } from '../../test-fixtures/paper-import/import-whole-v1/workshop.mjs'

const shop = openWorkshop(PAPER_ID)
const site = await openSite({ directory: path.join(shop.base, 'local-site'), token: TOKEN })
after(async () => { await site.close(); shop.close() })
shop.localReview(site.origin, TOKEN)

const SENTENCE = 'Scientists tested a simple tool that slowly cleans river water without any power.'
const [START, END] = ['Scientists tested a simple tool that slowly cleans', 'river water without any power.']
const NEXT = 'The tool costs very little, so villages can afford it.'
// A line at the very end of a passage, which a proofreader takes for a head.
const [LAST, CAPTION] = ['Geese arrive in March and leave before the first snow falls.', 'Autumn Swans']
const PRINTED_FRAME = new Set(['Dear Chris,', 'Yours,', 'Li Hua'])

/** The pages with the letter's printed opening and closing missing, a sentence that breaks in two where the page turns, and the caption. */
function faulty(pages) {
  let noted = false
  return pages.map(lines => lines.flatMap(line => {
    if (PRINTED_FRAME.has(line)) return []
    if (line === SENTENCE) return [START]
    if (line === NEXT) return [END, NEXT]
    if (line === LAST) return [LAST, CAPTION]
    if (line === '2. 请按如下格式在答题卡的相应位置作答。' && !noted) { noted = true; return ['2. 开头和结尾已给出，不计入总词数。'] }
    return [line]
  }))
}
const flagsFile = path.join(shop.work, 'source-flags/all.json')
const noteFlags = change => writeFileSync(flagsFile, JSON.stringify({ ...JSON.parse(readFileSync(flagsFile, 'utf8')), ...change }))
const tool = (...args) => execFileSync(process.execPath, args, { cwd: path.join(shop.root, 'scripts/import-pipeline'), env: shop.env, encoding: 'utf8' })
const inPaper = file => existsSync(path.join(shop.paperDir, file))

test('every fault of the proofread paper stops the import, and nothing outlives a redo', async () => {
  // Three more faults are in the proofreaders' notes: a passage head left out, the caption noted as one, and an answer copied wrong.
  const caption = { page: 'question-source-1-p06', text: CAPTION }
  preparePaper(shop, { edit: faulty, flags: { subtitles: [...FLAGS.subtitles.slice(1), caption], answers: { ...FLAGS.answers, 22: 'C' } } })
  await shop.stop(/请对照录音、题目选项及官方答案审核/u, 'after-proofread')
  // And one is in the script, where the recording says "warm".
  confirmTranscript(shop, { 'listening-text-4': 'W: Travelers often buy worm bread near the station.' })

  const headings = await shop.stop(/这些行看着像篇名或小标题/u, 'after-proofread')
  match(headings, /像小标题：How the Garden Began/u)
  noteFlags({ subtitles: FLAGS.subtitles, notHeadings: [{ page: 'question-source-1-p06', text: START, reason: '正文第一句，下一页接着印。' }, { ...caption, reason: '图片说明。' }] })
  // The caption is still a head in the paper that was composed before.
  await shop.stop(/非写作篇章以标题结尾，可能漏图或漏正文：\n\s*题组 [^，]*:reading-c，/u, 'after-proofread', '--redo-from', 'subtitles-watermarks')
  const recompose = () => ['--redo-from', 'materialize', '--audio-transcript', shop.state().data.recordingCheckCuts]
  const listed = await shop.stop(/一次列全/u, 'after-proofread', ...recompose())
  match(listed, /听力原文和录音有 1 处对不上：[^]*【worm】/u)
  match(listed, /应用文「注意」写了「已给出」，写作框里却缺：开头、结尾/u)
  match(listed, /S2\.line-wrap-split/u)
  match(listed, /答案核对未通过：答案不一致 22（key=B，原页=C）/u)
  match(listed, /共 4 项/u)
  // The headings now marked are in the paper itself, not only in the notes.
  const marked = shop.read(`scripts/import-pipeline/papers/${PAPER_ID}/materialization/nck1-source-materialization-v1.json`).groups.flatMap(({ blocks }) => blocks)
    .filter(({ content }) => FLAGS.subtitles.some(({ text }) => text === content?.map(run => run.text).join('')))
  equal(marked.length, FLAGS.subtitles.length)


  // What a later step wrote about the old text has to move aside with it.
  writeFileSync(path.join(shop.paperDir, 'paragraph-summaries-v1.json'), '{}')
  writeFileSync(path.join(shop.paperDir, 'analysis-reading-a.json'), '{}')
  writeFileSync(path.join(shop.fast, 'lecture-install.json'), JSON.stringify({ schemaVersion: 'lecture-install-v1', groups: [{ key: 'reading-a', path: 'analysis-reading-a.json' }] }))
  noteFlags({ answers: FLAGS.answers })
  confirmTranscript(shop)
  await shop.stop(/一次列全，共 2 项/u, 'after-proofread', ...recompose())
  deepStrictEqual(['paragraph-summaries-v1.json', 'analysis-reading-a.json'].filter(inPaper), [], '旧的摘要和讲评要移开')

  tool('writing-prompt-givens.mjs', shop.paperDir, '--letter-to', 'Chris', '--reason', '题干写明写给 Chris', '--write')
  const items = shop.read(`scripts/import-pipeline/papers/${PAPER_ID}/materialization/nck1-ocr-source-confirmation-v1.json`).documents.flatMap(({ pages }) => pages.flatMap(({ orderedItems }) => orderedItems))
  const plan = path.join(shop.base, 'join.json')
  tool('ocr-proofread.mjs', 'paragraph-join-plan', PAPER_ID, '--group', `group:${PAPER_ID}:reading-d`, '--items', [START, END].map(line => items.find(({ text }) => text === line).itemId).join(','),
    '--reason', '原卷是同一段', '--output', plan)
  tool('ocr-proofread.mjs', 'paragraph-join-apply', PAPER_ID, '--plan', plan, '--agent-confirmed')
  equal(inPaper('writing-givens-review-v1.json'), false, '合段以后补字记录要先移开')
  ok(readdirSync(shop.fast).includes('writing-givens-aside.json'))

  match(await shop.pass('after-proofread'), /写作框补的内容已按新文字重新核对，位置和文字都没变，沿用/u)
  ok(inPaper('writing-givens-review-v1.json'), '补过的字要按新的段落重写一份')
  shop.assertStayedHere()
})
