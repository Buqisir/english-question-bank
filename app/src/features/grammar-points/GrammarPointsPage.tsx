/**
 * 找题页「语法考点」视图（规格「语法单空题库与两个入口」入口一，线程 B）。
 *
 * 电脑：左栏考点（有提示词 / 无提示词两组，每行带题数；选中的考点下面展开判断路线），右边是这个考点的单空小题，
 * 一行一道，行首勾选；吸底条「做成练习纸」「清空」。
 * 手机：第一屏是考点列表，点进去是题目列表，路线是一排筛选胶囊；吸底条「现在练」——当场做一组（最多 10 道），
 * 对答案后给答案、思考点（解析 + 依据词标亮），不记作答、不显示正确率（规划线程 12-10 定）。
 *
 * 只用共享组件：RowList / Row、Checkbox、ChipToggle、Chip、StickyActionBar、Button、SelectField、Notice、EmptyState、Skeleton。
 * 一期不放「收进题本」（通用题本还没建）和「没练过的」（单空题还没有作答记录）。
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { Button } from '../../shared-ui/Button.tsx'
import { Checkbox } from '../../shared-ui/Checkbox.tsx'
import { Chip, ChipToggle } from '../../shared-ui/Chip.tsx'
import { EmptyState } from '../../shared-ui/EmptyState.tsx'
import { SelectField } from '../../shared-ui/Field.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { Row, RowList } from '../../shared-ui/Row.tsx'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { StickyActionBar } from '../../shared-ui/StickyActionBar.tsx'
import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import { describeError } from '../shared/errorCopy.ts'
import {
  fetchGrammarFacets,
  fetchGrammarItemsOfFacet,
  type GrammarBlankItem,
  type GrammarFacetCount,
} from '../../services/grammarSingleBlank.ts'
import { GrammarBlankStem } from './GrammarBlankStem.tsx'
import { GrammarPracticeSet } from './GrammarPracticeSet.tsx'
import { GrammarSheetPreview } from './GrammarSheetPreview.tsx'
import {
  DEFAULT_FILTERS,
  PRACTICE_SET_SIZE,
  sampleItems,
  SHEET_MAX_ITEMS,
  facetGroups,
  facetTitle,
  hasMock,
  inRoute,
  matchesFilters,
  routeViews,
  sheetOrder,
  sourceLine,
  yearsOf,
  type ItemFilters,
  type SourceFilter,
} from './grammarPointsModel.ts'
import './grammarPoints.css'

type Props = {
  shellNav: AppTopbarNav
  facetKey: string | null
  route: string | null
  onNavigate: (facetKey: string | null, route: string | null) => void
  onBack: () => void
}

/** 一个考点一行；选中的那行下面挂它的判断路线（同一个 <li> 里，读屏读作这一项的下一层）。 */
function FacetRow({ label, count, current, onSelect, children }: {
  label: string; count: number; current: boolean; onSelect: () => void; children?: ReactNode
}) {
  return (
    <li className="gp-facet-item" data-current={current ? '' : undefined}>
      <Row as="div" padding="dense" size="sm" className="gp-facet-row" aria-current={current ? 'true' : undefined}
        action={{ kind: 'button', label: `${label}，${count} 道`, onClick: onSelect }}>
        <span className="gp-facet-name">{label}</span>
        <span className="gp-count">{count}</span>
      </Row>
      {children}
    </li>
  )
}

type Load<T> = { state: 'pending' } | { state: 'error'; message: string } | { state: 'ready'; value: T }

export function GrammarPointsPage({ shellNav, facetKey, route, onNavigate, onBack }: Props): ReactNode {
  const [facets, setFacets] = useState<Load<GrammarFacetCount[]>>({ state: 'pending' })
  const [items, setItems] = useState<Load<GrammarBlankItem[]> | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [filters, setFilters] = useState<ItemFilters>(DEFAULT_FILTERS)
  // 勾选跨考点保留：老师可以从几个考点各挑几道拼一张纸。
  const [picked, setPicked] = useState<Map<string, GrammarBlankItem>>(() => new Map())
  // 现在练：pool 是这一轮的题源，mode 定「再来一组」怎么取——这一类就重新随机抽，已选的就按顺序取下一组。
  const [practice, setPractice] = useState<{ items: GrammarBlankItem[]; pool: GrammarBlankItem[]; mode: 'random' | 'picked'; next: number } | null>(null)
  const [preview, setPreview] = useState(false)
  const listTop = useRef<HTMLDivElement>(null)

  useEffect(() => {
    document.title = `${facetTitle(facetKey)} · 语法考点`
  }, [facetKey])

  useEffect(() => {
    let alive = true
    fetchGrammarFacets()
      .then((value) => { if (alive) setFacets({ state: 'ready', value }) })
      .catch((error) => { if (alive) setFacets({ state: 'error', message: describeError('加载考点', error) }) })
    return () => { alive = false }
  }, [attempt])

  useEffect(() => {
    if (!facetKey) { setItems(null); return }
    const controller = new AbortController()
    setItems({ state: 'pending' })
    setFilters(DEFAULT_FILTERS)
    fetchGrammarItemsOfFacet(facetKey, controller.signal)
      .then((value) => setItems({ state: 'ready', value }))
      .catch((error) => {
        if (!controller.signal.aborted) setItems({ state: 'error', message: describeError('加载题目', error) })
      })
    return () => controller.abort()
  }, [facetKey, attempt])

  const groups = useMemo(() => facets.state === 'ready' ? facetGroups(facets.value) : [], [facets])
  const facetItems = useMemo(() => items?.state === 'ready' ? items.value : [], [items])
  const routes = useMemo(() => facetKey ? routeViews(facetKey, facetItems) : [], [facetKey, facetItems])
  const visible = facetItems.filter((item) => inRoute(item, route, routes) && matchesFilters(item, filters))
  const years = useMemo(() => yearsOf(facetItems), [facetItems])
  const showSource = hasMock(facetItems)
  const pickedVisible = visible.filter((item) => picked.has(item.itemId)).length
  const allVisiblePicked = visible.length > 0 && pickedVisible === visible.length
  const tooMany = picked.size > SHEET_MAX_ITEMS

  function toggle(item: GrammarBlankItem) {
    setPicked((current) => {
      const next = new Map(current)
      if (next.has(item.itemId)) next.delete(item.itemId)
      else next.set(item.itemId, item)
      return next
    })
  }

  function toggleAllVisible() {
    setPicked((current) => {
      const next = new Map(current)
      for (const item of visible) {
        if (allVisiblePicked) next.delete(item.itemId)
        else next.set(item.itemId, item)
      }
      return next
    })
  }

  function startPractice() {
    // 没勾：这一类（当前筛选下）随机抽一组；勾了：练勾的，超过一组就分几组按顺序练。
    if (picked.size) {
      const pool = [...picked.values()]
      setPractice({ items: pool.slice(0, PRACTICE_SET_SIZE), pool, mode: 'picked', next: PRACTICE_SET_SIZE })
    } else {
      setPractice({ items: sampleItems(visible, PRACTICE_SET_SIZE), pool: visible, mode: 'random', next: 0 })
    }
    window.scrollTo(0, 0)
  }

  function practiceAgain() {
    setPractice((current) => {
      if (!current) return current
      if (current.mode === 'random') return { ...current, items: sampleItems(current.pool, PRACTICE_SET_SIZE) }
      const start = current.next < current.pool.length ? current.next : 0
      return { ...current, items: current.pool.slice(start, start + PRACTICE_SET_SIZE), next: start + PRACTICE_SET_SIZE }
    })
    window.scrollTo(0, 0)
  }

  const practiceLabel = picked.size
    ? `练已选 ${picked.size} 道`
    : visible.length > PRACTICE_SET_SIZE
      ? `练这一类（${visible.length} 道里随机 ${PRACTICE_SET_SIZE} 道）`
      : `练这一类（${visible.length} 道）`

  const facetCount = (key: string) => facets.state === 'ready' ? facets.value.find((entry) => entry.facetKey === key)?.count ?? 0 : 0

  if (practice) {
    return (
      <div className="app-shell gp-shell">
        <AppTopbar {...shellNav} variant="sub" pageTitle="现在练" onBack={() => setPractice(null)} pageWidth="standard" />
        <main {...pageColumnProps('standard', 'gp-practice-page')} aria-label="现在练">
          <GrammarPracticeSet key={practice.items.map((item) => item.itemId).join()} items={practice.items}
            onAgain={practice.pool.length > PRACTICE_SET_SIZE ? practiceAgain : undefined} onDone={() => setPractice(null)} />
        </main>
      </div>
    )
  }

  return (
    <div className="app-shell gp-shell">
      <AppTopbar {...shellNav} variant="sub" pageTitle="语法考点"
        onBack={facetKey ? () => onNavigate(null, null) : onBack} pageWidth="wide" />
      <main {...pageColumnProps('wide', 'gp-page')} data-has-facet={facetKey ? '' : undefined} aria-label="语法考点">
        <nav className="gp-nav" aria-label="考点">
          <h1 className="gp-nav-title">语法考点<span>按考点挑单空小题</span></h1>
          {facets.state === 'pending' && <SkeletonGate pending label="正在加载考点" skeleton={<>
            <Skeleton height={44} /><Skeleton height={44} /><Skeleton height={44} /><Skeleton height={44} />
          </>} />}
          {facets.state === 'error' && (
            <Notice kind="error" action={{ label: '重试', onClick: () => setAttempt((n) => n + 1) }}>{facets.message}</Notice>
          )}
          {facets.state === 'ready' && groups.length === 0 && (
            <EmptyState otter="otter-sit">单空小题还在整理，稍后再来看</EmptyState>
          )}
          {groups.map((group) => (
            <section key={group.key} className="gp-nav-group" aria-labelledby={`gp-group-${group.key}`}>
              <h2 id={`gp-group-${group.key}`} className="gp-nav-group-title">{group.label}</h2>
              <RowList className="gp-nav-list">
                {group.facets.map((facet) => {
                  const current = facet.facetKey === facetKey
                  return (
                    <FacetRow key={facet.facetKey} label={facet.label} count={facet.count} current={current}
                      onSelect={() => onNavigate(facet.facetKey, null)}>
                      {current && routes.length > 0 && (
                        <ul className="gp-route-list" aria-label={`${facet.label}的判断路线`}>
                          {routes.map((view) => (
                            <Row key={view.route} padding="dense" size="sm" className="gp-route-row"
                              aria-current={view.route === route ? 'true' : undefined}
                              action={{ kind: 'button', label: `${view.label}，${view.count} 道`,
                                onClick: () => onNavigate(facetKey, view.route === route ? null : view.route) }}>
                              <span className="gp-route-name">{view.label}</span>
                              <span className="gp-count">{view.count}</span>
                            </Row>
                          ))}
                        </ul>
                      )}
                    </FacetRow>
                  )
                })}
              </RowList>
            </section>
          ))}
        </nav>

        <section className="gp-items" aria-labelledby="gp-items-title" ref={listTop}>
          {!facetKey && (
            <div className="gp-items-empty">
              <EmptyState otter="otter-sit">选一个考点，看这个考点下的单空小题</EmptyState>
            </div>
          )}
          {facetKey && <>
            <header className="gp-items-head">
              <h2 id="gp-items-title">
                {facetTitle(facetKey)}
                <span className="gp-items-count">{items?.state === 'ready' ? `${visible.length} 道` : ''}</span>
              </h2>
            </header>
            {routes.length > 0 && (
              <div className="gp-route-chips" role="group" aria-label="判断路线">
                <ChipToggle pressed={!route} onClick={() => onNavigate(facetKey, null)}>全部 {facetCount(facetKey) || facetItems.length}</ChipToggle>
                {routes.map((view) => (
                  <ChipToggle key={view.route} pressed={view.route === route}
                    onClick={() => onNavigate(facetKey, view.route === route ? null : view.route)}>
                    {view.label} {view.count}
                  </ChipToggle>
                ))}
              </div>
            )}
            {items?.state === 'ready' && facetItems.length > 0 && (
              <div className="gp-filters" role="group" aria-label="筛选">
                {showSource && (
                  <span className="gp-filter-source" role="group" aria-label="来源">
                    {(['all', 'real', 'mock'] as SourceFilter[]).map((value) => (
                      <ChipToggle key={value} pressed={filters.source === value}
                        onClick={() => setFilters((current) => ({ ...current, source: value }))}>
                        {{ all: '全部', real: '真题', mock: '模拟' }[value]}
                      </ChipToggle>
                    ))}
                  </span>
                )}
                {years.length > 1 && (
                  <SelectField label="年份" hideLabel size="sm" className="gp-filter-year"
                    value={filters.year === null ? '' : String(filters.year)}
                    onChange={(event) => setFilters((current) => ({ ...current, year: event.target.value ? Number(event.target.value) : null }))}
                    options={[{ value: '', label: '全部年份' }, ...years.map((year) => ({ value: String(year), label: `${year} 年` }))]} />
                )}
                <Checkbox className="gp-filter-single" checked={filters.singleOnly}
                  onChange={() => setFilters((current) => ({ ...current, singleOnly: !current.singleOnly }))}>
                  只看单句
                </Checkbox>
              </div>
            )}
            {items?.state === 'pending' && <SkeletonGate pending label="正在加载题目" skeleton={<>
              <Skeleton height={72} /><Skeleton height={72} /><Skeleton height={72} />
            </>} />}
            {items?.state === 'error' && (
              <Notice kind="error" action={{ label: '重试', onClick: () => setAttempt((n) => n + 1) }}>{items.message}</Notice>
            )}
            {items?.state === 'ready' && visible.length === 0 && (
              <EmptyState otter="otter-sit" action={{ label: '清除筛选', onClick: () => { setFilters(DEFAULT_FILTERS); onNavigate(facetKey, null) } }}>
                这样筛没有题
              </EmptyState>
            )}
            {visible.length > 0 && (
              <RowList className="gp-item-list" aria-label={`${facetTitle(facetKey)}的题`}>
                {visible.map((item, index) => (
                  <Row key={item.itemId} padding="paper" className="gp-item-row" data-picked={picked.has(item.itemId) ? '' : undefined}>
                    <Checkbox className="gp-item-check" checked={picked.has(item.itemId)} onChange={() => toggle(item)}
                      aria-label={`选第 ${index + 1} 道`} />
                    <div className="gp-item-body">
                      <GrammarBlankStem stem={item.stem} />
                      <p className="gp-item-meta">
                        <span>{sourceLine(item)}</span>
                        {item.contextKind === 'context' && <Chip>带上文</Chip>}
                        {!route && item.route && routes.some((view) => view.route === item.route) && (
                          <Chip>{routes.find((view) => view.route === item.route)?.label}</Chip>
                        )}
                      </p>
                    </div>
                  </Row>
                ))}
              </RowList>
            )}
          </>}
        </section>

        {(facetKey || picked.size > 0) && (
          <StickyActionBar stick="always" className="gp-actions" role="toolbar" aria-label="勾选的题">
            {visible.length > 0
              ? <Checkbox className="gp-actions-all" checked={allVisiblePicked} onChange={toggleAllVisible}
                  indeterminate={pickedVisible > 0 && !allVisiblePicked}>
                  已选 {picked.size} 道
                </Checkbox>
              : <span className="gp-actions-count">已选 {picked.size} 道</span>}
            <span className="gp-actions-buttons">
              {picked.size > 0 && <Button tone="quiet" onClick={() => setPicked(new Map())}>清空</Button>}
              <span className="gp-desk-only">
                <Button tone="primary" disabled={picked.size === 0 || tooMany} onClick={() => setPreview(true)}>
                  {tooMany ? `一张最多 ${SHEET_MAX_ITEMS} 道` : '做成练习纸'}
                </Button>
              </span>
              <span className="gp-phone-only">
                <Button tone="primary" disabled={!picked.size && !visible.length} onClick={startPractice}>
                  {practiceLabel}
                </Button>
              </span>
            </span>
          </StickyActionBar>
        )}
      </main>
      <GrammarSheetPreview open={preview} items={sheetOrder([...picked.values()])} onClose={() => setPreview(false)} />
    </div>
  )
}
