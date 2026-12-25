import { AppTopbar } from '../../components/AppTopbar'
import type { StudySession } from '../../services/wordReview.ts'
import { Button } from '../../shared-ui/Button.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { SceneArt } from '../../shared-ui/SceneArt.tsx'
import { StickyActionBar } from '../../shared-ui/StickyActionBar.tsx'
import type { StudyResult } from './studyPlan.ts'
import { GROUP_SIZE } from './studyPlan.ts'
import { MissedWords } from './WordReviewHome.tsx'

/** 这一轮背完了。今天的还没做完（只复习、只学了一组）就接着给。 */
export function WordReviewSummary({ result, session, unsent, moreState, onContinue, onMore, onClose }: {
  result: StudyResult
  /** 已经去掉刚答完的。 */
  session: StudySession
  unsent: number
  moreState: 'idle' | 'busy' | 'failed'
  onContinue: () => void
  onMore: () => void
  onClose: () => void
}) {
  const left = session.reviews.length + session.newWords.length
  const parts = [result.reviewed && `复习 ${result.reviewed} 个，一次想起 ${result.firstTry} 个`, result.learned && `新学 ${result.learned} 个`].filter(Boolean)
  return <div className="notebook-task word-study">
    <AppTopbar user={null} onLogout={() => {}} pageWidth="wide" task={{ exitLabel: '退出', onExit: onClose, title: '獭獭背词' }} />
    <main className="word-study-body word-study-summary">
      <SceneArt scene="done" />
      <h1>{left ? '这一轮背完了' : '今天背完了'}</h1>
      {parts.length > 0 && <p>{parts.join('；')}</p>}
      <MissedWords cards={result.missed} />
      {/* 等作答传完才知道明天几个：先空一行占住，来了不挤动别的。 */}
      {!left && unsent === 0 && <p className="word-study-tomorrow">{session.tomorrow && session.tomorrow.count > 0 && `明天大约 ${session.tomorrow.count} 个，${session.tomorrow.minutes} 分钟。`}</p>}
      {unsent > 0 && <Notice kind="info">{`还有 ${unsent} 条没传上，联网后自动补传`}</Notice>}
      {moreState === 'failed' && <Notice kind="error">新词没取到，联网后再点一次</Notice>}
    </main>
    <StickyActionBar surface="paper" className="lphone-bar word-study-bar"><div className={left || session.mode === 'normal' ? 'word-study-pair' : undefined}>
      {left ? <Button tone="strong" size="pill" onClick={onClose}>先到这里</Button>
        : session.mode === 'normal' && <Button tone="strong" size="pill" busy={moreState === 'busy'} onClick={onMore}>再学 {GROUP_SIZE} 个</Button>}
      {left ? <Button tone="primary" size="pill" onClick={onContinue}>{session.reviews.length ? '接着背' : '学新词'}</Button>
        : <Button tone="primary" size="pill" onClick={onClose}>完成</Button>}
    </div></StickyActionBar>
  </div>
}
