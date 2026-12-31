#!/usr/bin/env node
// 线上这份卷的阅读小卡还剩几张对得上（BUB-694）。只读，一次一份或点名的几份，不要拿去遍历题库。
//   node scripts/reading-cards/check-online.mjs <paperId> [<paperId> …]
// 返修重发后自动跑一遍（repair.mjs、review.mjs soft-publish）。那句话没变的卡页面自己会跟过去（shared/reading-cards/cards.mjs），
// 那句话改了、词组在这一篇里只有一处的也自动接回，单列一行请人看一眼说明，不算掉卡（BUB-762）。
// 打 ✗ 的是跟不过去的：词组没了或不止一处，或者说明在讲原卷印错。要人看过再改卡、用 build.mjs 重新对位上传。
// 全对得上退出 0，有对不上的退出 1，没查成退出 2。
// 同一趟也查预制的长难句（BUB-723）：原文改了用词的那几句列出来，没有长难句的卷不提。
// 只放命令行；判断在 online-cards.mjs，别的脚本引用那边。
import { onlineSession } from '../import-pipeline/lib-done-sheet-read.mjs'
import { checkOnlineLongSentences, longSentenceReport } from '../long-sentences/online.mjs'
import { checkOnlineCards, reportOf } from './online-cards.mjs'

const papers = process.argv.slice(2)
try {
  if (!papers.length || papers.some(paper => !/^paper-[a-z0-9._-]+$/u.test(paper))) throw new Error('用法：check-online.mjs <paperId> [<paperId> …]')
  const get = await onlineSession()
  for (const [index, paper] of papers.entries()) {
    if (index) await new Promise(resolve => setTimeout(resolve, 1500))
    const result = await checkOnlineCards(paper, get)
    console.log(reportOf(result))
    if (result.missing.length) process.exitCode = 1
    const long = await checkOnlineLongSentences(paper, get)
    if (!long) continue
    console.log(longSentenceReport(long))
    if (long.missing.length) process.exitCode = 1
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 2
}
