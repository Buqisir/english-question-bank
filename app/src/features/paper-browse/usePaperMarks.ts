import { useCallback, useState } from 'react'
import type { VocabLit } from './selection/vocabMarks.ts'

/** 暂时占着卷面、要自己上底色的：选句（想看某句的分析）、开着的句子分析卡。 */
export type PaperHolder = 'pick' | 'analysis'

/**
 * 词汇显色的共用状态（BUB-739）。「老师选了什么」和「现在谁占着卷面」分开存，画不画由两者算出来：
 * 占着时先不画（painted 是 null），放开就自己回来；开关的样子、记住的那一类、卡片高度都不受影响。
 */
export function usePaperMarks() {
  const [chosen, setChosen] = useState<VocabLit | null>(null)
  // 上次看的那一类：关了再开、换篇都回到它。
  const [kind, setKind] = useState<VocabLit>('off')
  const [holder, setHolder] = useState<PaperHolder | null>(null)
  const choose = useCallback((next: VocabLit | null) => {
    setChosen(next)
    if (next) setKind(next)
  }, [])
  const hold = useCallback((who: PaperHolder) => setHolder(who), [])
  /** 只放开自己占的：选句点到有分析的句子会先换成分析卡占着，选句随后放开不能把它顶掉。 */
  const release = useCallback((who: PaperHolder) => setHolder(now => (now === who ? null : now)), [])
  return { chosen, kind, painted: holder ? null : chosen, choose, hold, release }
}
