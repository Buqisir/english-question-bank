/**
 * 小海湾整页（人文关怀 K1）：?view=my-space&spaceSection=cove。
 * 上面是画（K2 的 CoveScene，挂在 scene 那一格），下面是同一批东西按日期排的清单——清单是读屏的正身：
 * 每行一句完整的话，带日期和物件名。没有总数、没有「还差什么」、没有怎么获得的说明（八条底线，
 * docs/cuts/cove-keepsakes/spec.md）。
 * 共用构件：RowList / Row（有卷的行整行回到那份卷）、Notice、EmptyState、Skeleton。
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import { Row, RowList } from '../../shared-ui/Row.tsx'
import { EmptyState } from '../../shared-ui/EmptyState.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy.ts'
import { describeError } from '../shared/errorCopy'
import { MySpaceBackLink } from '../my-space/MySpaceBackLink.tsx'
import { flowerGrowth, flowerStageLabel } from '../../../../shared/keepsakes/keepsakes.mjs'
import { markKeepsakesSeen, readKeepsakes, type Keepsake, type KeepsakeList } from './coveApi.ts'
import { KEEPSAKE_NAME, coveCopy as copy, coveDate, keepsakeSentence } from './coveCopy.ts'
import '../my-space/MySpaceHome.css'
import './covePage.css'

export type CovePageProps = {
  shellNav: AppTopbarNav
  onBack: () => void
  onOpenHome: () => void
  onOpenPaper: (paperId: string, groupId: string | null) => void
  /**
   * 画面那一格（K2 的 CoveScene）。拿到清单后渲染；freshIds 只用于新物件淡入一次，不得画红点或数字。
   * 不给就只有清单，清单本身完整可用。
   */
  renderScene?: (data: { list: KeepsakeList; freshIds: string[] }) => ReactNode
  /** 清单每行左边 36px 的小图（K2 的 KeepsakeFigure）。装饰，读屏不念。 */
  renderFigure?: (item: Keepsake, list: KeepsakeList) => ReactNode
}

type Load = { state: 'loading' } | { state: 'loaded'; list: KeepsakeList } | { state: 'error'; message: string }

function CoveSkeleton(): ReactNode {
  return (
    <RowList className="cove-list" aria-hidden="true" itemSelector=".none">
      {[220, 180, 200].map(width => (
        <Row key={width} padding="home" className="cove-line">
          <span className="cove-line-text"><Skeleton inline width={width} height={12} /></span>
        </Row>
      ))}
    </RowList>
  )
}

function paperHref(item: Keepsake) {
  const params = new URLSearchParams({ view: 'paper-browse', paperId: item.paperId ?? '' })
  if (item.groupId) params.set('focusGroupId', item.groupId)
  return `?${params}`
}

export function CovePage({ shellNav, onBack, onOpenHome, onOpenPaper, renderScene, renderFigure }: CovePageProps): ReactNode {
  const [load, setLoad] = useState<Load>({ state: 'loading' })
  // 这次进来时还没看过的那几件：只在本次渲染里用来淡入一次，然后告诉服务器看过了。
  const [freshIds, setFreshIds] = useState<string[]>([])
  const marked = useRef(false)

  const read = useCallback((signal?: AbortSignal) => readKeepsakes(signal).then(list => {
    setLoad({ state: 'loaded', list })
    setFreshIds(list.items.filter(item => !item.seen).map(item => item.id))
  }, error => {
    if (signal?.aborted) return
    setLoad({ state: 'error', message: describeError('读取小海湾', error) })
  }), [])

  useEffect(() => {
    const controller = new AbortController()
    void read(controller.signal)
    return () => controller.abort()
  }, [read])

  useEffect(() => {
    if (marked.current || freshIds.length === 0) return
    marked.current = true
    // 一次最多 50 件；看过没标上也无妨，下次进来再淡入一次而已。
    void markKeepsakesSeen(freshIds.slice(0, 50)).catch(() => { marked.current = false })
  }, [freshIds])

  const pending = load.state === 'loading'
  const phase = useDelayedBusy(pending)
  const waiting = pending || phase === 'waiting'
  const reload = () => {
    setLoad({ state: 'loading' })
    void read()
  }

  const list = load.state === 'loaded' ? load.list : null

  return (
    <div className="my-space-page my-space-home cove-page">
      <AppTopbar {...shellNav} onBack={onBack} pageWidth="wide" />
      <main {...pageColumnProps('wide', 'my-space-home-shell')} aria-labelledby="cove-title">
        <div className="my-space-heading">
          <MySpaceBackLink onOpenHome={onOpenHome} />
          <h1 id="cove-title">{copy.pageTitle}</h1>
          <p>{copy.intro}</p>
        </div>

        {/* 电脑：画面挂上后左边画面、右边约 340px 清单（第五版原型）；没画面时清单限宽约 560px。手机上下排。 */}
        <div className="cove-body" data-scene={list && list.items.length > 0 && renderScene ? 'true' : 'false'}>
        {list && list.items.length > 0 && renderScene && <div className="cove-scene-slot">{renderScene({ list, freshIds })}</div>}
        <div className="cove-list-column">

        {waiting && <SkeletonGate pending={pending} phase={phase} label={copy.loading} skeleton={<CoveSkeleton />} />}
        {!waiting && load.state === 'error' && (
          <Notice kind="error" className="my-space-home-notice" action={{ label: copy.retry, onClick: reload }}>{load.message}</Notice>
        )}
        {!waiting && list && list.items.length === 0 && <EmptyState primitive="paper">{copy.empty}</EmptyState>}
        {!waiting && list && list.items.length > 0 && (
          <section className="cove-list-section" aria-labelledby="cove-list-title">
            <h2 id="cove-list-title" className="cove-list-title">{copy.listTitle}</h2>
            <RowList className="cove-list" aria-labelledby="cove-list-title">
              {list.items.map(item => {
                const stage = item.kind === 'flower' ? flowerStageLabel(flowerGrowth(item.day, list.today).days) : undefined
                const date = coveDate(item.day, list.today)
                const name = KEEPSAKE_NAME[item.kind] ?? ''
                const sentence = keepsakeSentence(item, list.today, stage)
                const label = `${date} · ${name} · ${sentence}`
                const action = item.paperId
                  ? { kind: 'link' as const, label: `${label} ${copy.openPaper}`, href: paperHref(item),
                    onNavigate: () => onOpenPaper(item.paperId as string, item.groupId) }
                  : undefined
                return (
                  <Row key={item.id} padding="home" className="cove-line" data-kind={item.kind} action={action}>
                    {/* K2 的 KeepsakeFigure（36px）挂在这一格；没挂上前留空，行结构不变。 */}
                    <span className="cove-line-figure" aria-hidden="true">{renderFigure?.(item, list)}</span>
                    <span className="cove-line-text">
                      <span className="cove-line-meta">{date} · {name}</span>
                      <span className="cove-line-sentence">{sentence}</span>
                    </span>
                  </Row>
                )
              })}
            </RowList>
          </section>
        )}
        </div>
        </div>
      </main>
    </div>
  )
}
