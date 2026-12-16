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
import { flowerSpecies } from '../../../../shared/keepsakes/cove.mjs'
import { CoveScene } from '../../shared-ui/cove/CoveScene.tsx'
import { KeepsakeFigure } from '../../shared-ui/cove/KeepsakeFigure.tsx'
import { COVE_LIFE, coveTodayText, type CoveLifeKey } from '../../shared-ui/cove/coveCopy.ts'
import { calendarWeather, coveTimeOfDay, coveVisitors } from '../../shared-ui/cove/ecology.ts'
import { markKeepsakesSeen, readKeepsakes, type Keepsake, type KeepsakeList } from './coveApi.ts'
import { KEEPSAKE_NAME, coveCopy as copy, coveDate, keepsakeSentence } from './coveCopy.ts'
import '../my-space/MySpaceHome.css'
import './covePage.css'

export type CovePageProps = {
  shellNav: AppTopbarNav
  onBack: () => void
  onOpenHome: () => void
  onOpenPaper: (paperId: string, groupId: string | null) => void
}

/**
 * 画面那一格（K2 的 CoveScene）。freshIds 只用于新物件淡入一次，不得画红点或数字。
 * 画面本身 aria-hidden；下面一句文字（今天的天气和来访，或点中的生物/花的名字）给读屏和看不清画的人。
 */
function CoveScenePanel({ list, freshIds }: { list: KeepsakeList; freshIds: string[] }): ReactNode {
  const [selected, setSelected] = useState<string | number | null>(null)
  const [life, setLife] = useState<CoveLifeKey | null>(null)
  const tod = coveTimeOfDay(new Date())
  const weather = calendarWeather(list.today, tod)
  const pickedLife = life ? COVE_LIFE[life] : null
  const pickedItem = selected !== null ? list.items.find(item => item.id === selected) : undefined
  const pickedFlower = pickedItem?.kind === 'flower' ? flowerSpecies(list.coveSeed, pickedItem.id) : null
  const info = pickedLife ?? pickedFlower
  return (
    <>
      <CoveScene
        coveSeed={list.coveSeed}
        today={list.today}
        keepsakes={list.items}
        freshIds={freshIds}
        selectedId={selected}
        onSelectKeepsake={id => { setLife(null); setSelected(current => (current === id ? null : id)) }}
        onSelectLife={key => { setSelected(null); setLife(current => (current === key ? null : key)) }}
      />
      <p className="cove-scene-caption" aria-live="polite">
        {info
          ? <><b>{info.zh}</b>{'\u3000'}<i lang="en">{info.en}</i><br /><i lang="en">{info.sentence}</i></>
          : coveTodayText(weather.state, coveVisitors(list.today, tod, weather))}
      </p>
    </>
  )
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

export function CovePage({ shellNav, onBack, onOpenHome, onOpenPaper }: CovePageProps): ReactNode {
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
  const night = coveTimeOfDay(new Date()) === 'night'

  return (
    <div className="my-space-page my-space-home cove-page">
      <AppTopbar {...shellNav} onBack={onBack} pageWidth="wide" />
      <main {...pageColumnProps('wide', 'my-space-home-shell')} aria-labelledby="cove-title">
        <div className="my-space-heading">
          <MySpaceBackLink onOpenHome={onOpenHome} />
          <h1 id="cove-title">{copy.pageTitle}</h1>
          <p>{copy.intro}</p>
        </div>

        {/* 电脑：左边画面、右边约 340px 清单（第五版原型）；还没东西时只有清单，限宽约 560px。手机上下排。 */}
        <div className="cove-body" data-scene={list && list.items.length > 0 ? 'true' : 'false'}>
        {list && list.items.length > 0 && <div className="cove-scene-slot"><CoveScenePanel list={list} freshIds={freshIds} /></div>}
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
                // 花写品种名（和画面里点花出的名字一致）。
                const name = item.kind === 'flower' ? flowerSpecies(list.coveSeed, item.id).zh : KEEPSAKE_NAME[item.kind] ?? ''
                const sentence = keepsakeSentence(item, list.today, stage)
                const label = `${date} · ${name} · ${sentence}`
                const action = item.paperId
                  ? { kind: 'link' as const, label: `${label} ${copy.openPaper}`, href: paperHref(item),
                    onNavigate: () => onOpenPaper(item.paperId as string, item.groupId) }
                  : undefined
                return (
                  <Row key={item.id} padding="home" className="cove-line" data-kind={item.kind} action={action}>
                    <span className="cove-line-figure" aria-hidden="true">
                      <KeepsakeFigure kind={item.kind} id={item.id} coveSeed={list.coveSeed} day={item.day} today={list.today} night={night} />
                    </span>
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
