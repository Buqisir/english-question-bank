import { useLayoutEffect } from 'react'
import { createCardMarkPlacement, type CardMarkSpot, type MarkPlace } from './cardMarkPlacement.ts'

/** 把这几个标记放进正文，正文被改写就补回来。小卡（BUB-647）和句尾的长难句标记（BUB-723）共用。 */
export function useMarksInPaper(paper: HTMLElement | null, spots: readonly CardMarkSpot<MarkPlace>[]) {
  useLayoutEffect(() => {
    if (!paper || !spots.length) return undefined
    const placement = createCardMarkPlacement(paper, spots)
    placement.sync()
    // 微任务里跑，赶在画出来之前；自己插入引起的那次回调查一遍就返回。
    const observer = new MutationObserver(() => {
      placement.sync()
      observer.takeRecords()
    })
    observer.observe(paper, { childList: true, characterData: true, subtree: true })
    return () => {
      observer.disconnect()
      placement.release()
    }
  }, [paper, spots])
}
