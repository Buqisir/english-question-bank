/**
 * 找题页「语法考点」视图（规格「语法单空题库与两个入口」入口一，线程 B）。
 *
 * 层级（Owner 12-10 定，定义在 shared/grammar-single-blank/hierarchy.mjs）：有提示词 / 无提示词 → 大类 → 考点 →
 * （非谓语多一层成分）→ 判断路线。任何一层都能点选，点上层 = 选它下面全部；每层带题数；0 道的不显示；
 * 路线不少于 5 道才单列，其余并「其他」。所选节点在地址里（?node=），刷新、分享后还在。
 *
 * 电脑：左栏共享 TreeNav（默认展开到第二层，选中项自动展开上级），右边是所选节点下的单空小题，一行一道，行首勾选；
 *   标题给完整路径；吸底条「做成练习纸」「清空」。
 * 手机：不用树，逐层进入的列表（点大类进考点，点考点进成分 / 题目），题目页顶上路线是一排胶囊；顶栏返回上一层。
 *   吸底条「现在练」：当场做一组（最多 10 道），对答案后先提示、再给答案和思考点，不记作答、不出正确率。
 *
 * 只用共享组件：TreeNav、RowList / Row、Checkbox、ChipToggle、Chip、StickyActionBar、Button、SelectField、Notice、EmptyState、Skeleton。
 * 一期不放「收进题本」（通用题本还没建）和「没练过的」（单空题还没有作答记录）。
 */
import { usePageName } from '../../components/documentTitle.ts'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar'
import { Button } from '../../shared-ui/Button.tsx'
import { Checkbox } from '../../shared-ui/Checkbox.tsx'
import { Chip, ChipToggle } from '../../shared-ui/Chip.tsx'
import { EmptyState } from '../../shared-ui/EmptyState.tsx'
import { SelectField } from '../../shared-ui/Field.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { Row, RowChevron, RowList } from '../../shared-ui/Row.tsx'
import { RowListSkeleton } from '../../shared-ui/RowListSkeleton.tsx'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { StickyActionBar } from '../../shared-ui/StickyActionBar.tsx'
import { Toast } from '../../shared-ui/Toast.tsx'
import { TreeNav, type TreeNavNode } from '../../shared-ui/TreeNav.tsx'
import { addBlockToCurrentDraftPaper } from '../../services/draftPapers.ts'
import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import { describeError } from '../shared/errorCopy.ts'
import {
  fetchGrammarFacets,
  fetchGrammarItemsOfFacet,
  type GrammarBlankItem,
  type GrammarFacetCount,
} from '../../services/grammarSingleBlank.ts'
import {
  buildGrammarTree,
  facetKeysUnder,
  findGrammarNode,
  itemInGrammarNode,
  type GrammarTreeNode,
} from '../../../../shared/grammar-single-blank/hierarchy.mjs'
import { GrammarBlankStem } from './GrammarBlankStem.tsx'
import { GrammarPracticeSet } from './GrammarPracticeSet.tsx'
import { GrammarSheetPreview } from './GrammarSheetPreview.tsx'
import {
  DEFAULT_FILTERS,
  PRACTICE_SET_SIZE,
  SHEET_MAX_ITEMS,
  defaultExpanded,
  grammarFacetLabel,
  hasMock,
  mapLimited,
  matchesFilters,
  pathLabels,
  phoneScreen,
  resolveLegacyNode,
  routeChipsFor,
  routeTag,
  sampleItems,
  sheetOrder,
  sourceLine,
  yearsOf,
  type ItemFilters,
  type SourceFilter,
} from './grammarPointsModel.ts'
import { ScrollRow } from '../../shared-ui/ScrollRow.tsx'
import './grammarPoints.css'

type Props = {
  shellNav: AppTopbarNav
  /** 所选节点（?node=）。 */
  nodeId: string | null
  /** 老链接（讲评栏「同考点的空」）只带 facet / route，进来后换成节点 id。 */
  legacyFacet: string | null
  legacyRoute: string | null
  onNavigate: (nodeId: string | null, replace?: boolean) => void
  onBack: () => void
  /** 练习纸放进草稿卷以后：刷新顶栏草稿卷；「去草稿卷」打开它。 */
  onDraftChanged: () => void
  onOpenDraft: (draftPaperId: string) => void
}

function toTreeNav(nodes: readonly GrammarTreeNode[]): TreeNavNode[] {
  return nodes.map(node => ({ key: node.id, label: node.label, count: node.count, children: toTreeNav(node.children) }))
}

type Load<T> = { state: 'pending' } | { state: 'error'; message: string; closed?: boolean } | { state: 'ready'; value: T }

export function GrammarPointsPage({ shellNav, nodeId, legacyFacet, legacyRoute, onNavigate, onBack, onDraftChanged, onOpenDraft }: Props): ReactNode {
  const [facets, setFacets] = useState<Load<GrammarFacetCount[]>>({ state: 'pending' })
  // 每个考点的题各拉一次、留着：在层级里上下点不重复请求。
  const [facetItems, setFacetItems] = useState<Map<string, Load<GrammarBlankItem[]>>>(() => new Map())
  const [attempt, setAttempt] = useState(0)
  const [filters, setFilters] = useState<ItemFilters>(DEFAULT_FILTERS)
  // 勾选跨考点保留：老师可以从几个考点各挑几道拼一张纸。
  const [picked, setPicked] = useState<Map<string, GrammarBlankItem>>(() => new Map())
  // 现在练：pool 是这一轮的题源，mode 定「再来一组」怎么取——这一类就重新随机抽，已选的就按顺序取下一组。
  const [practice, setPractice] = useState<{ items: GrammarBlankItem[]; pool: GrammarBlankItem[]; mode: 'random' | 'picked'; next: number } | null>(null)
  const [preview, setPreview] = useState(false)
  const [added, setAdded] = useState<{ draftPaperId: string; count: number; token: number } | null>(null)
  const [expanded, setExpanded] = useState<Set<string> | null>(null)

  useEffect(() => {
    let alive = true
    fetchGrammarFacets()
      .then((value) => { if (alive) setFacets({ state: 'ready', value }) })
      .catch((error) => { if (alive) setFacets({ state: 'error', closed: (error as { status?: number }).status === 404, message: describeError('加载考点', error) }) })
    return () => { alive = false }
  }, [attempt])

  const tree = useMemo(() => facets.state === 'ready' ? buildGrammarTree(facets.value) : [], [facets])
  const blocked = facets.state !== 'pending' && tree.length === 0
  const treeNav = useMemo(() => toTreeNav(tree), [tree])
  const found = useMemo(() => findGrammarNode(tree, nodeId), [tree, nodeId])
  const node = found?.node ?? null
  const path = useMemo(() => found?.path ?? [], [found])

  // 老链接换成节点；地址里的节点不在树上（题数变 0 了）就回到首层。
  useEffect(() => {
    if (facets.state !== 'ready') return
    if (!nodeId && legacyFacet) onNavigate(resolveLegacyNode(tree, legacyFacet, legacyRoute), true)
    else if (nodeId && !found) onNavigate(null, true)
  }, [facets.state, tree, nodeId, found, legacyFacet, legacyRoute, onNavigate])

  // 默认展开到第二层；选中项和它的上级自动展开（手动收起的不强行打开，除非换了选中项）。
  useEffect(() => {
    if (!tree.length) return
    setExpanded((current) => {
      const base = current ?? defaultExpanded(tree)
      if (current && path.every((entry) => base.has(entry.id))) return current
      const next = new Set(base)
      for (const entry of path) next.add(entry.id)
      return next
    })
  }, [tree, path])

  usePageName(node ? `${node.label} · 语法考点` : null)

  const neededFacets = useMemo(() => facetKeysUnder(node), [node])
  useEffect(() => { setFilters(DEFAULT_FILTERS) }, [nodeId])
  useEffect(() => {
    const missing = neededFacets.filter((key) => {
      const entry = facetItems.get(key)
      return !entry || entry.state === 'error'
    })
    if (!missing.length) return
    const controller = new AbortController()
    setFacetItems((current) => {
      const next = new Map(current)
      for (const key of missing) next.set(key, { state: 'pending' })
      return next
    })
    void mapLimited(missing, 4, async (key) => {
      try {
        const value = await fetchGrammarItemsOfFacet(key, controller.signal)
        setFacetItems((current) => new Map(current).set(key, { state: 'ready', value }))
      } catch (error) {
        if (!controller.signal.aborted) {
          setFacetItems((current) => new Map(current).set(key, { state: 'error', message: describeError('加载题目', error) }))
        }
      }
    })
    return () => controller.abort()
    // facetItems 不进依赖：只在要的考点变了、或点了重试时补拉。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [neededFacets, attempt])

  const loads = neededFacets.map((key) => facetItems.get(key))
  const itemsPending = node !== null && loads.some((entry) => !entry || entry.state === 'pending')
  const itemsError = loads.find((entry) => entry?.state === 'error') as { state: 'error'; message: string } | undefined
  const scopeItems = useMemo(() => neededFacets.flatMap((key) => {
    const entry = facetItems.get(key)
    return entry?.state === 'ready' ? entry.value : []
  }).filter((item) => itemInGrammarNode(node, item, path)), [neededFacets, facetItems, node, path])
  const visible = scopeItems.filter((item) => matchesFilters(item, filters))
  const years = useMemo(() => yearsOf(scopeItems), [scopeItems])
  const showSource = hasMock(scopeItems)
  const pickedVisible = visible.filter((item) => picked.has(item.itemId)).length
  const allVisiblePicked = visible.length > 0 && pickedVisible === visible.length
  const tooMany = picked.size > SHEET_MAX_ITEMS
  const screen = phoneScreen(node)
  const chips = routeChipsFor(found)
  const parentId = path.length > 1 ? path[path.length - 2].id : null
  // 一次选了好几个考点（大类）时，题目行上标出它属于哪个考点。
  const multiFacet = neededFacets.length > 1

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
        onBack={node ? () => onNavigate(parentId) : onBack} pageWidth="wide" />
      <main {...pageColumnProps('wide', 'gp-page')} data-phone-screen={screen} aria-label="语法考点">
        {/* 考点一个都没有（没读到、还在整理）：左栏和右栏都没东西可放，整页只说这一件事，电脑和手机一样。 */}
        {blocked ? <section className="gp-blocked">
          <h1 className="visually-hidden">语法考点</h1>
          {facets.state === 'error' && facets.closed
            ? <EmptyState scene="saved" action={{ label: '返回找题', onClick: onBack }}>语法考点还没开放</EmptyState>
            : facets.state === 'error'
            ? <EmptyState scene="offline" role="alert" action={{ label: '重试', onClick: () => setAttempt((n) => n + 1) }}>{facets.message}</EmptyState>
            : <EmptyState scene="saved">单空小题还在整理，稍后再来看。</EmptyState>}
        </section> : <>
        <nav className="gp-nav" aria-label="考点">
          <h1 className="gp-nav-title">语法考点<span>按考点挑单空小题</span></h1>
          {facets.state === 'pending' && <SkeletonGate pending label="正在加载考点" skeleton={
            <div className="eqb-skeleton-stack">{[120, 176, 148, 160, 104].map((width) => <Skeleton key={width} width={width} height={14} />)}</div>
          } />}
          {tree.length > 0 && (
            <TreeNav className="gp-tree" label="语法考点" nodes={treeNav} selectedKey={node?.id ?? null}
              expandedKeys={expanded ?? defaultExpanded(tree)}
              onSelect={(key) => onNavigate(key)}
              onToggle={(key) => setExpanded((current) => {
                const next = new Set(current ?? defaultExpanded(tree))
                if (next.has(key)) next.delete(key)
                else next.add(key)
                return next
              })} />
          )}
        </nav>

        {facets.state === 'pending' && screen !== 'items' && (
          <section className="gp-drill" aria-label="语法考点">
            <h1 className="gp-drill-title">语法考点</h1>
            <SkeletonGate pending label="正在加载考点" skeleton={<RowListSkeleton rows={5} />} />
          </section>
        )}
        {/* 手机：逐层进入。首层按「有提示词 / 无提示词」分两段列大类；往下每层是一列可点的行。 */}
        {tree.length > 0 && screen !== 'items' && (
          <section className="gp-drill" aria-label={node ? node.label : '语法考点'}>
            {!node && <h1 className="gp-drill-title">语法考点</h1>}
            {node && <DrillHeader path={path} />}
            {(node ? [node] : tree).map((group) => (
              <section key={group.id} className="gp-drill-group" aria-label={group.label}>
                {!node && <h2 className="gp-drill-group-title">{group.label}<span>{group.count}</span></h2>}
                <RowList className="gp-drill-list">
                  {group.children.map((child) => (
                    <Row key={child.id} padding="paper" className="gp-drill-row"
                      action={{ kind: 'link', label: `${child.label}，${child.count} 道`, href: `/?view=grammar-points&node=${encodeURIComponent(child.id)}`,
                        onNavigate: () => onNavigate(child.id) }}>
                      <span className="gp-drill-name">{child.label}</span>
                      <span className="gp-count">{child.count}</span>
                      <RowChevron />
                    </Row>
                  ))}
                </RowList>
              </section>
            ))}
          </section>
        )}

        <section className="gp-items" aria-labelledby="gp-items-title">
          {!node && tree.length > 0 && (
            <div className="gp-items-empty">
              <EmptyState>在左边选一类，看这一类的单空小题</EmptyState>
            </div>
          )}
          {node && <>
            <header className="gp-items-head">
              <DrillHeader path={path} id="gp-items-title" count={itemsPending ? null : visible.length} />
            </header>
            {chips && (
              <ScrollRow className="gp-route-chips" role="group" aria-label="判断路线">
                <ChipToggle pressed={node.id === chips.owner.id} onClick={() => onNavigate(chips.owner.id, true)}>全部 {chips.owner.count}</ChipToggle>
                {chips.routes.map((routeNode) => (
                  <ChipToggle key={routeNode.id} pressed={routeNode.id === node.id}
                    onClick={() => onNavigate(routeNode.id === node.id ? chips.owner.id : routeNode.id, true)}>
                    {routeNode.label} {routeNode.count}
                  </ChipToggle>
                ))}
              </ScrollRow>
            )}
            {node && !itemsPending && !itemsError && scopeItems.length > 0 && (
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
            {itemsPending && <SkeletonGate pending label="正在加载题目" skeleton={<>
              <Skeleton height={72} /><Skeleton height={72} /><Skeleton height={72} />
            </>} />}
            {itemsError && (
              <Notice kind="error" action={{ label: '重试', onClick: () => setAttempt((n) => n + 1) }}>{itemsError.message}</Notice>
            )}
            {node && !itemsPending && !itemsError && visible.length === 0 && (
              <EmptyState action={{ label: '清除筛选', onClick: () => setFilters(DEFAULT_FILTERS) }}>
                这样筛没有题
              </EmptyState>
            )}
            {!itemsPending && visible.length > 0 && (
              <RowList className="gp-item-list" aria-label={`${node?.label ?? ''}的题`}>
                {visible.map((item, index) => {
                  const tag = node?.kind === 'route' ? null : routeTag(item)
                  return (
                    <Row key={item.itemId} padding="paper" className="gp-item-row" data-picked={picked.has(item.itemId) ? '' : undefined}>
                      <Checkbox className="gp-item-check" checked={picked.has(item.itemId)} onChange={() => toggle(item)}
                        aria-label={`选第 ${index + 1} 道`} />
                      <div className="gp-item-body">
                        <GrammarBlankStem stem={item.stem} />
                        <p className="gp-item-meta">
                          <span>{sourceLine(item)}</span>
                          {item.contextKind === 'context' && <Chip>带上文</Chip>}
                          {multiFacet && <Chip>{grammarFacetLabel(item.facetKey)}</Chip>}
                          {tag && <Chip>{tag}</Chip>}
                        </p>
                      </div>
                    </Row>
                  )
                })}
              </RowList>
            )}
          </>}
        </section>

        {(node || picked.size > 0) && (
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
        </>}
      </main>
      <GrammarSheetPreview open={preview} items={sheetOrder([...picked.values()])} onClose={() => setPreview(false)}
        onAddToDraft={async (itemIds, answersAtEnd) => {
          const { draftPaper } = await addBlockToCurrentDraftPaper('grammar-single-blank', { itemIds, answersAtEnd })
          setPreview(false)
          setPicked(new Map())
          setAdded({ draftPaperId: draftPaper.id, count: itemIds.length, token: Date.now() })
          onDraftChanged()
        }} />
      <Toast kind="success" message={added ? `已放进草稿卷 · 单句语法填空 ${added.count} 道` : null} token={added?.token}
        duration={6000} onClose={() => setAdded(null)}
        action={added ? { label: '去草稿卷', onClick: () => onOpenDraft(added.draftPaperId) } : undefined} />
    </div>
  )
}

/** 右侧（手机上是页头）的完整路径：前面几层弱色小字，最后一层是标题。 */
function DrillHeader({ path, id, count }: { path: readonly GrammarTreeNode[]; id?: string; count?: number | null }) {
  const labels = pathLabels(path)
  return (
    <div className="gp-path">
      {labels.length > 1 && <p className="gp-path-trail">{labels.slice(0, -1).join(' / ')} /</p>}
      <h2 id={id}>
        {labels.at(-1)}
        {count !== undefined && <span className="gp-items-count">{count === null ? '' : `${count} 道`}</span>}
      </h2>
    </div>
  )
}
