import type { ReactNode } from 'react'
import { Notice } from '../../shared-ui/Notice'

/** 分享页交了作答、答案和原文还在路上（体检 S13）：只显示等待或重试。 */
export function MaterialUnlockView({ player, failed, onRetry }: {
  player: ReactNode
  failed: boolean
  onRetry: () => void
}) {
  return <div className="material-practice" data-phase="review">
    {player}
    {failed
      ? <Notice kind="error" action={{ label: '重试', onClick: onRetry }}>没取到答案和原文。</Notice>
      : <Notice kind="waiting">正在取答案和原文</Notice>}
  </div>
}
