#!/usr/bin/env node
// 线上这份卷的阅读小卡还剩几张对得上（BUB-694）。只读，一次一份或点名的几份，不要拿去遍历题库。
//   node scripts/reading-cards/check-online.mjs <paperId> [<paperId> …]
// 返修重发后自动跑一遍（repair.mjs、review.mjs soft-publish）。那句话没变的卡页面自己会跟过去（shared/reading-cards/cards.mjs），
// 这里列出来的是跟不过去的：词组或它那句话改了，卡上的解释可能也不对了，要人看过再改卡、用 build.mjs 重新对位上传。
// 全对得上退出 0，有对不上的退出 1，没查成退出 2。
// 只放命令行；判断在 online-cards.mjs，别的脚本引用那边。
import { onlineSession } from '../import-pipeline/lib-done-sheet-read.mjs'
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
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 2
}
