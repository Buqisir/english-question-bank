import type { Placement } from '@floating-ui/react-dom'
import { InfoButton } from '../../shared-ui/InfoButton.tsx'

/** 超纲词个数的口径。整卷页右侧卡片和词汇报告用同一段话。 */
export function OffWordsInfo({ basis, placement }: { basis?: { from: number; to: number; papers: number } | null; placement?: Placement }) {
  return (
    <InfoButton question="超纲词怎么数？" topic="超纲词的数法" placement={placement}>
      <p>课标 3000、3100 和义教课标里都没有，也不是由表里的词派生、合成，文中又没解释的，才算超纲。只在 3100 里的不算超纲，另标黄色。</p>
      <p>同一家的派生词合起来算 1 个，出现几次也算 1 个。</p>
      {basis && <p>百分比是和 {basis.from === basis.to ? basis.from : `${basis.from}–${basis.to}`} 年 {basis.papers} 份真题的同一题位比，超纲词比这里少的占多少。</p>}
    </InfoButton>
  )
}
