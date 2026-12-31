// 题组的词汇难度小签「词汇 中」（獭獭词典第二档）。覆盖率不直接写在签上（学生和多数老师看不懂、手机放不下），
// 放进共享 Tooltip：悬停、键盘聚焦都能看到原始数字。没有难度数据时什么都不出。
import { Chip } from '../../shared-ui/Chip'
import { Tooltip } from '../../shared-ui/Tooltip'
import { vocabBandLabel } from '../../concierge/filters'
import { useGroupDifficulty } from '../../services/groupDifficulty'

export function VocabBandChip({ groupId }: { groupId: string }) {
  const difficulty = useGroupDifficulty()?.get(groupId)
  if (!difficulty) return null
  const percent = `${(difficulty.coverage * 100).toFixed(1)}%`
  const label = `词汇 ${vocabBandLabel[difficulty.band]}`
  return (
    <Tooltip content={`课标词覆盖 ${percent}`} placement="top">
      <Chip className="vocab-band-chip" tabIndex={0} aria-label={`${label}，课标词覆盖 ${percent}`}>{label}</Chip>
    </Tooltip>
  )
}
