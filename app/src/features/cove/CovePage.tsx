/**
 * 小海湾整页（人文关怀 K1；画面 2026-12-22 换成花田，BUB-574）：?view=my-space&spaceSection=cove。
 * 上面是坡上的花田（CoveField），下面两列清单——坡上每株花一行（点了镜头凑过去），记下来的事一行一件。清单是读屏的正身：
 * 每行一句完整的话，带日期和名字。没有总数、没有「还差什么」、没有怎么获得的说明（八条底线，
 * docs/cuts/cove-keepsakes/spec.md）。
 * 共用构件：RowList / Row（有卷的行整行回到那份卷）、Notice、EmptyState、Skeleton。
 */

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import { Button } from '../../shared-ui/Button.tsx'
import { Row, RowChevron, RowList } from '../../shared-ui/Row.tsx'
import { EmptyState } from '../../shared-ui/EmptyState.tsx'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy.ts'
import { describeError } from '../shared/errorCopy'
import { MySpaceBackLink } from '../my-space/MySpaceBackLink.tsx'
import { daysBetween } from '../../../../shared/keepsakes/keepsakes.mjs'
import { CoveField, FindFigure, PlantFigure, type CoveFieldHandle } from '../../shared-ui/cove/field/CoveField.tsx'
import { FINDS, plantName, plantReason, plantStage } from '../../shared-ui/cove/field/fieldCopy.ts'
import { KeepsakeFigure } from '../../shared-ui/cove/KeepsakeFigure.tsx'
import { calendarWeather, coveTimeOfDay } from '../../shared-ui/cove/ecology.ts'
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

/** 上次来看是哪天：回来时把这几天长的放一遍。只记在这台设备上，丢了也无妨。 */
const LAST_SEEN_KEY = 'eqb.cove.last-day'
function takeLastDay(today: string): string | null {
  try {
    const last = window.localStorage.getItem(LAST_SEEN_KEY)
    window.localStorage.setItem(LAST_SEEN_KEY, today)
    const away = last ? daysBetween(last, today) : null
    return last && away !== null && away > 0 ? last : null
  } catch {
    return null
  }
}

/** 今天刚种下、还没看过的那几株：种子从海上飘来落下，只演这一次。 */
function landingToday(list: KeepsakeList): string[] {
  const fresh = new Set(list.items.filter(item => !item.seen && item.day === list.today).map(item => item.kind))
  return list.plants.filter(plant => !plant.parent && plant.day === list.today && fresh.has(plant.kind)).map(plant => plant.key)
}

/** 记下来的事先列最近几件，更早的按一下再出来。 */
const RECENT_EVENTS = 10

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
  const [opening, setOpening] = useState<{ since: string | null; landing: string[] }>({ since: null, landing: [] })
  // 这次进来时还没看过的那几件，画出来以后告诉服务器看过了。
  const [freshIds, setFreshIds] = useState<string[]>([])
  const [showOlder, setShowOlder] = useState(false)
  const field = useRef<CoveFieldHandle>(null)
  const marked = useRef(false)

  const read = useCallback((signal?: AbortSignal) => readKeepsakes(signal).then(list => {
    setOpening({ since: takeLastDay(list.today), landing: landingToday(list) })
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
  const timeOfDay = coveTimeOfDay(new Date())
  const thrift = list?.finds.find(item => item.kind === 'thrift')
  const events = list?.items.filter(item => KEEPSAKE_NAME[item.kind]) ?? []

  return (
    <div className="my-space-page my-space-home cove-page">
      <AppTopbar {...shellNav} onBack={onBack} pageWidth="wide" />
      <main {...pageColumnProps('wide', 'my-space-home-shell')} aria-labelledby="cove-title">
        <div className="my-space-heading">
          <MySpaceBackLink onOpenHome={onOpenHome} />
          <h1 id="cove-title">{copy.pageTitle}</h1>
          <p>{copy.intro}</p>
        </div>

        {waiting && <SkeletonGate pending={pending} phase={phase} label={copy.loading} skeleton={<CoveSkeleton />} />}
        {!waiting && load.state === 'error' && (
          <EmptyState scene="offline" role="alert" action={{ label: copy.retry, onClick: reload }}>{load.message}</EmptyState>
        )}
        {!waiting && list && list.items.length === 0 && <EmptyState primitive="paper">{copy.empty}</EmptyState>}
        {!waiting && list && list.items.length > 0 && (
          <>
            <CoveField ref={field} model={list} timeOfDay={timeOfDay} weather={calendarWeather(list.today, timeOfDay)}
              since={opening.since} landing={opening.landing} formatDay={day => coveDate(day, list.today)} />
            {/* 电脑两列，手机上下排。 */}
            <div className="cove-lists">
              <section aria-labelledby="cove-plants-title">
                <h2 id="cove-plants-title" className="cove-list-title">{copy.plantsTitle}</h2>
                <RowList className="cove-list" aria-labelledby="cove-plants-title">
                  {list.plants.map(plant => {
                    const age = Math.max(0, daysBetween(plant.day, list.today) ?? 0) + 1
                    const meta = `${coveDate(plant.found ?? plant.day, list.today)} · ${plantName(plant, age)} · ${plantStage(plant, age, timeOfDay === 'night')}`
                    const sentence = plantReason(plant)
                    return (
                      <Row key={plant.key} padding="home" className="cove-line" data-kind="plant"
                        action={{ kind: 'button', label: `${meta} · ${sentence}`, onClick: () => field.current?.open(plant.key) }}>
                        <PlantFigure plant={plant} today={list.today} />
                        <span className="cove-line-text">
                          <span className="cove-line-meta">{meta}</span>
                          <span className="cove-line-sentence">{sentence}</span>
                        </span>
                      </Row>
                    )
                  })}
                  {thrift && (
                    <Row padding="home" className="cove-line" data-kind="plant"
                      action={{ kind: 'button', label: `${coveDate(thrift.day, list.today)} · ${FINDS.thrift.zh} · ${FINDS.thrift.reason}`, onClick: () => field.current?.open('thrift') }}>
                      <FindFigure kind="thrift" />
                      <span className="cove-line-text">
                        <span className="cove-line-meta">{coveDate(thrift.day, list.today)} · {FINDS.thrift.zh}</span>
                        <span className="cove-line-sentence">{FINDS.thrift.reason}</span>
                      </span>
                    </Row>
                  )}
                </RowList>
              </section>
              <section aria-labelledby="cove-list-title">
                <h2 id="cove-list-title" className="cove-list-title">{copy.listTitle}</h2>
                <RowList className="cove-list" aria-labelledby="cove-list-title">
                  {(showOlder ? events : events.slice(0, RECENT_EVENTS)).map(item => {
                    const date = coveDate(item.day, list.today)
                    const sentence = keepsakeSentence(item, list.today)
                    const label = `${date} · ${KEEPSAKE_NAME[item.kind]} · ${sentence}`
                    const action = item.paperId
                      ? { kind: 'link' as const, label: `${label} ${copy.openPaper}`, href: paperHref(item),
                        onNavigate: () => onOpenPaper(item.paperId as string, item.groupId) }
                      : undefined
                    const plant = item.kind === 'flower' ? list.plants.find(entry => entry.key === 'flower') : undefined
                    return (
                      <Row key={item.id} padding="home" className="cove-line" data-kind={item.kind} action={action}>
                        {plant ? <PlantFigure plant={plant} today={list.today} />
                          : item.kind === 'whale' ? <FindFigure kind="whale" />
                          : <span className="cove-line-figure" aria-hidden="true"><KeepsakeFigure kind={item.kind} size={44} /></span>}
                        <span className="cove-line-text">
                          <span className="cove-line-meta">{date} · {KEEPSAKE_NAME[item.kind]}</span>
                          <span className="cove-line-sentence">{sentence}</span>
                        </span>
                        {action && <RowChevron />}
                      </Row>
                    )
                  })}
                </RowList>
                {!showOlder && events.length > RECENT_EVENTS && <Button className="cove-older" onClick={() => setShowOlder(true)}>{copy.older}</Button>}
              </section>
            </div>
          </>
        )}
      </main>
    </div>
  )
}
