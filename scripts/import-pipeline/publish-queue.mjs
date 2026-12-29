#!/usr/bin/env node
// 把已经传好的卷排进服务器的发布队列，发完以后把发后的几项补齐（BUB-755 第 2 步）。
//   node scripts/import-pipeline/publish-queue.mjs submit --batch <名字> --list <文件>
//     文件一行一份：卷号<TAB>修订号<TAB>工作目录。工作目录用来查「录音没念的句子还印着」；没有就写 -，等于声明这份没动听力。
//   node scripts/import-pipeline/publish-queue.mjs status [--batch <名字>]
//   node scripts/import-pipeline/publish-queue.mjs pause [原因] | resume | cancel <任务号>
//   node scripts/import-pipeline/publish-queue.mjs follow-up [--batch <名字>]
//     给发完还没补的卷补相似向量、取搜法、查阅读小卡和连读标注。都做成了才勾掉，没成的留着，再跑一遍就接着补。
//   node scripts/import-pipeline/publish-queue.mjs submit-sheets --batch <名字> [--files <附件目录>] <改动单.json>…
//     只交改动单，服务器自己备卷、定稿、发布（BUB-767，服务器上的开关没开就不收）。一份卷一张，同一张重复交只做一遍。
//   node scripts/import-pipeline/publish-queue.mjs sheets [--batch <名字>] | cancel-sheet <单号>
// 只软发布。结果没弄清的由服务器对账，这里不重发。
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { connectedSpeechAfterPublish, connectedSpeechBeforePublish } from '../connected-speech/after-publish.mjs'
import { checkReadingCardsAfterPublish } from '../reading-cards/online-cards.mjs'
import { prepareSearchPhrasesAfterPublish } from '../search-phrases/after-publish.mjs'
import { fillSimilarVectorsAfterPublish, requireSimilarDependency, unfinishedVectorFill } from '../similar/after-publish.mjs'
import { DONE_SHEET_FILE } from './lib-done-sheet.mjs'
import { expireDoneSheet } from './lib-done-sheet-read.mjs'
import { unspokenIn } from './repair.mjs'
import { readSheet } from '../change-sheet/sheet.mjs'
import { reviewApi, softPublishBody } from './review.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const BASE = '/api/import-agent-reviews'
const post = (request, target, body = {}) => request(`${BASE}/publish-queue/${target}`,
  { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

export function readSubmitList(text) {
  return text.split('\n').filter(line => line.trim() && !line.startsWith('#')).map((line, index) => {
    const [paperId, revisionId, work, ...rest] = line.split('\t').map(value => value.trim())
    if (!/^paper-[a-z0-9._-]+$/u.test(paperId) || !/^rev-[a-f0-9-]{36}$/u.test(revisionId ?? '') || !work || rest.length) {
      throw new Error(`第 ${index + 1} 行要是「卷号<TAB>修订号<TAB>工作目录或 -」：${line}`)
    }
    if (work !== '-' && !existsSync(work)) throw new Error(`第 ${index + 1} 行的工作目录不存在：${work}`)
    return { paperId, revisionId, work: work === '-' ? null : work }
  })
}

/** 一份一份查过再排；不能排的说明原因，不影响别的。 */
export async function submit(batch, papers, { request = reviewApi, unspoken = unspokenIn, speechBefore = connectedSpeechBeforePublish, requireDependency = requireSimilarDependency } = {}) {
  requireDependency()
  const results = []
  for (const { paperId, revisionId, work } of papers) {
    const refuse = reason => results.push({ paperId, revisionId, status: 'refused', reason })
    const left = work ? unspoken(work) : []
    if (left.length) { refuse(`录音没有念的句子还在听力原文里：${left.map(({ segmentId, en }) => `${segmentId}「${en}」`).join('、')}`); continue }
    const { body, error, skip } = softPublishBody(await request(`${BASE}/papers/${encodeURIComponent(paperId)}`), revisionId)
    if (error || skip) { refuse(error ?? skip); continue }
    // 这份卷排着的时候别人发不了它的新版（那样这一版就作废了），所以现在记的就是发布前的样子。
    await speechBefore(paperId)
    const { results: [result] } = await post(request, 'jobs', { batch, jobs: [{ paperId, revisionId, bundleDigest: body.bundleDigest }] })
    results.push(result)
  }
  return results
}

/** 一张一张交；格式不对、少附件的在本机就停，别的照交。 */
export async function submitSheets(batch, sheetFiles, { filesDirectory = null, request = reviewApi, speechBefore = connectedSpeechBeforePublish, requireDependency = requireSimilarDependency } = {}) {
  requireDependency()
  const results = []
  for (const sheetFile of sheetFiles) {
    try {
      const sheet = readFileSync(sheetFile)
      const { paperId, files } = readSheet(sheet)
      const attached = files.map(({ name }) => ({ name, content: readFileSync(path.join(filesDirectory ?? path.dirname(sheetFile), name)).toString('base64') }))
      await speechBefore(paperId)
      const { status, changeSheet } = await post(request, 'change-sheets', { batch, sheet: sheet.toString('base64'), files: attached })
      results.push({ sheetFile, paperId, status, id: changeSheet.id, state: changeSheet.state })
    } catch (error) { results.push({ sheetFile, status: 'refused', reason: error.message }) }
  }
  return results
}

/** 发布以后还没重查过的完工单才作废；补跑时别把已经重查好的又作废一次。 */
export function expireOlderSheet(fast, reason, publishedAt) {
  const sheet = path.join(fast, DONE_SHEET_FILE)
  if (existsSync(sheet) && !(Date.parse(JSON.parse(readFileSync(sheet, 'utf8')).checkedAt) >= Date.parse(publishedAt))) expireDoneSheet(fast, reason)
}

export async function followUp(batch, { request = reviewApi, fill = fillSimilarVectorsAfterPublish, phrases = prepareSearchPhrasesAfterPublish,
  cards = checkReadingCardsAfterPublish, expire = expireOlderSheet, speech = connectedSpeechAfterPublish, say = console.log } = {}) {
  const query = new URLSearchParams({ followUp: 'pending', ...(batch ? { batch } : {}) })
  const { jobs } = await request(`${BASE}/publish-queue?${query}`)
  let left = 0
  for (const { id, revisionId, finishedAt, target: { id: paperId } } of jobs.toReversed()) {
    const unfinished = []
    expire(path.join(root, 'imports/ocr-proofread', paperId, 'fast'), `软发布了 ${revisionId}，还没重查`, finishedAt)
    if (unfinishedVectorFill(await fill(paperId)).length) unfinished.push('相似向量')
    const { status, groups } = await phrases(paperId, mkdtempSync(path.join(tmpdir(), `eqb-publish-queue-${paperId}-`)))
    if (status === 'failed') unfinished.push('搜法')
    // 搜法要另派人写：没写好、没传上去之前不勾掉，写好后再跑一次就会勾。
    if (status === 'pending') unfinished.push(`${groups} 组搜法`)
    // 掉了卡、标注少了是改稿的正常结果：上面几个函数会说清是哪张、并记进待重算名单。这里只管查没查成。
    if (await cards(paperId) === 'failed') unfinished.push('阅读小卡')
    if (await speech(paperId) === 'failed') unfinished.push('连读标注')
    if (unfinished.length) { left += 1; say(`${paperId}：${unfinished.join('、')}没做成，留着下次补`); continue }
    await post(request, `jobs/${id}/followed-up`)
    say(`${paperId}：发后几项都做了`)
  }
  return { done: jobs.length - left, left }
}

/** 发前的连读数要留到发后才比得出；默认那个文件会跟着云端容器一起没掉。 */
export function requireSpeechList(env = process.env) {
  if (!env.EQB_CONNECTED_SPEECH_PENDING) {
    throw new Error('先设 EQB_CONNECTED_SPEECH_PENDING=/mnt/project-files/connected-speech-backfill/pending/<线程名>.json，submit 和 follow-up 要用同一个')
  }
}

async function main(argv) {
  const [command, ...rest] = argv
  const option = name => { const at = rest.indexOf(name); return at < 0 ? null : rest[at + 1] }
  const print = value => console.log(JSON.stringify(value, null, 2))
  if (command === 'submit' && option('--batch') && option('--list')) {
    requireSpeechList()
    const results = await submit(option('--batch'), readSubmitList(readFileSync(option('--list'), 'utf8')))
    print(results)
    if (results.some(({ status }) => ['refused', 'conflict'].includes(status))) process.exitCode = 1
  } else if (command === 'submit-sheets' && option('--batch')) {
    requireSpeechList()
    const values = ['--batch', '--files'].map(name => rest.indexOf(name)).filter(at => at >= 0).flatMap(at => [at, at + 1])
    const results = await submitSheets(option('--batch'), rest.filter((_value, index) => !values.includes(index)), { filesDirectory: option('--files') })
    print(results)
    if (!results.length || results.some(({ status }) => status === 'refused')) process.exitCode = 1
  } else if (command === 'sheets') print(await reviewApi(`${BASE}/publish-queue/change-sheets${option('--batch') ? `?${new URLSearchParams({ batch: option('--batch') })}` : ''}`))
  else if (command === 'cancel-sheet' && rest.length === 1) print(await post(reviewApi, `change-sheets/${encodeURIComponent(rest[0])}/cancel`))
  else if (command === 'status') print(await reviewApi(`${BASE}/publish-queue${option('--batch') ? `?${new URLSearchParams({ batch: option('--batch') })}` : ''}`))
  else if (command === 'pause') print(await post(reviewApi, 'pause', { reason: rest.join(' ') }))
  else if (command === 'resume' && !rest.length) print(await post(reviewApi, 'resume'))
  else if (command === 'cancel' && rest.length === 1) print(await post(reviewApi, `jobs/${encodeURIComponent(rest[0])}/cancel`))
  else if (command === 'follow-up') {
    requireSpeechList()
    const { left } = await followUp(option('--batch'))
    if (left) process.exitCode = 1
  } else throw new Error('用法：publish-queue.mjs submit --batch <名字> --list <文件> | status [--batch <名字>] | pause [原因] | resume | cancel <任务号> | follow-up [--batch <名字>] | submit-sheets --batch <名字> [--files <附件目录>] <改动单.json>… | sheets [--batch <名字>] | cancel-sheet <单号>')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 2 })
}
