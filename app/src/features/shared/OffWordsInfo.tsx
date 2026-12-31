import type { Placement } from '@floating-ui/react-dom'
import { InfoButton } from '../../shared-ui/InfoButton.tsx'

/** 超纲词个数的口径。整卷页右侧卡片和词汇报告用同一段话。 */
export function OffWordsInfo({ basis, whole = false, placement }: { /** 说的是整卷，不是一篇。 */ whole?: boolean; basis?: { from: number; to: number; papers: number } | null; placement?: Placement }) {
  return (
    <InfoButton question="超纲词怎么数？" topic="超纲词的数法" placement={placement}>
      <p>课标 3000、3100 和义教课标里都没有，也不是由它们派生、合成，文中又没解释的词。只在 3100 里的不算，另标黄。</p>
      <p>同一家的派生词算 1 个，出现几次也算 1 个。</p>
      {basis && <p>百分比：拿 {basis.from === basis.to ? basis.from : `${basis.from}–${basis.to}`} 年 {basis.papers} 份真题的{whole ? '整卷' : '同一题位'}来比，有多少份的超纲词比这{whole ? '份卷' : '篇'}少。</p>}
    </InfoButton>
  )
}
