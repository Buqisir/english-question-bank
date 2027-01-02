import { useCallback, useRef, useState } from 'react'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { Button } from '../../shared-ui/Button'
import { MySpaceBackLink } from '../my-space/MySpaceBackLink'
import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import { ListeningMistakesSection } from '../listening-notebook/ListeningMistakesSection'
import { usePhone } from '../listening-notebook/phone/historyLayer'
import '../listening-notebook/listeningNotebook.css'
import '../listening-notebook/phone/listeningPhone.css'

/**
 * 我的错题（?view=mistakes）。以后是全题型一页（题本收所有题型，个人空间三期 N6），每种题型一个分区；
 * 现在只有听力分区。页面只管顶栏、标题和「回到错题列表」，列表和点开一道都在分区里（听力题本规划 D）。
 */
export function MistakesPage({ userId, shellNav, onBack, onReturnContentReady, openFirst }: {
  userId: string | undefined
  shellNav: AppTopbarNav
  /** 回到听力题本列表。 */
  onBack: () => void
  onReturnContentReady?: (state: 'pending' | 'ready' | 'unavailable') => void
  /** 从整卷页「记错题」的「去听一遍」过来：读完列表直接打开这道。 */
  openFirst?: { paperId: string; questionId: string }
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  const [close, setClose] = useState<(() => void) | null>(null)
  /** 今天重练到第几段。 */
  const [progress, setProgress] = useState<string>()
  const openedChange = useCallback((next: (() => void) | null, at?: string) => { setClose(() => next); setProgress(at) }, [])

  // 手机上点开一道：整屏做题，顶栏只留退出。
  const phone = usePhone()
  const task = phone ? close : null
  return <div className={task ? 'notebook-task' : 'notebook-page'}>
    {task ? <AppTopbar {...shellNav} pageWidth="wide" task={{ exitLabel: '退出', onExit: task, title: progress ? '今天重练' : '我的错题', progress }} />
      : <AppTopbar {...shellNav} pageTitle="我的错题" onBack={close ?? onBack} backLabel={close ? '返回错题列表' : undefined}
      onOpenMySpace={onBack} mySpaceHref="/?view=my-space&spaceSection=listening-notebooks" onReturnToMySpace={onBack} pageWidth="wide" />}
    <main {...(task ? {} : pageColumnProps('wide', 'notebook-shell'))}>
      <div className="notebook-title-block" hidden={Boolean(task)}>
        {/* 点开一道时只有「回到错题列表」一个去处。 */}
        {!close && shellNav.onOpenMySpace && <MySpaceBackLink onOpenHome={!close && shellNav.onOpenMySpace} />}
      <div className="notebook-heading">
        <h1 ref={heading} tabIndex={-1}>{progress ? `今天重练 ${progress}` : '我的错题'}</h1>
        {close && <Button tone="strong" onClick={close}>回到错题列表</Button>}
      </div>
      </div>
      <ListeningMistakesSection userId={userId} onReturnContentReady={onReturnContentReady} openFirst={openFirst}
        onEmpty={onBack} headingRef={heading} onOpenedChange={openedChange} />
    </main>
  </div>
}
