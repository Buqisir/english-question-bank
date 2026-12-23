// 课件台（课件台一期 B，BUB-474）：?view=deck&paperId=…&groupId=…
// 规格：项目文件 openmaic-research/deck-phase1-spec.md 第 1、7 节。只对 staff 开（入口和这一页都由 App 判断）。
// 流程：取题库数据 → 有本机保存就问「接着上次的改」还是「重新生成」→ 开始页勾页面类型 → 课件台。
// 宽度 ≤ 900px 不加载编辑器代码块，只给只读预览和导出。
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { useAuthLease } from '../../auth/AuthGate.tsx'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar.tsx'
import { Dialog } from '../../shared-ui/Dialog.tsx'
import { EmptyState } from '../../shared-ui/EmptyState.tsx'
import { Skeleton, SkeletonGate } from '../../shared-ui/Skeleton.tsx'
import { Surface } from '../../shared-ui/Surface.tsx'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy.ts'
import { pageColumnProps } from '../../shared-ui/pageColumnProps.ts'
import type { DeckRecipeV1 } from '../../../../shared/deck/recipe.d.mts'
import type { DeckSource } from '../../../../shared/deck/source.d.mts'
import { readLatestDeck } from './deckAutosave.ts'
import { deckStoreKey, type SavedDeck } from './deckLocalStore.ts'
import { blankDeck, deckQrImage, generateDeck, generateDefaultDeck } from './deckRecipe.ts'
import { loadDeckSource } from './deckSourceLoader.ts'
import { DeckStartPage } from './DeckStartPage.tsx'
import { useNarrowDeck } from './useNarrowDeck.ts'
import './deck.css'

const DeckWorkbench = lazy(() => import('./DeckWorkbench.tsx'))
const DeckPreview = lazy(() => import('./DeckPreview.tsx'))

export type DeckPageProps = {
  paperId: string
  groupId: string
  shellNav: AppTopbarNav
  /** 回到来源（整卷页这组题）。 */
  onBack: () => void
}

type Phase =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'unsupported' }
  | { kind: 'ask'; source: DeckSource; saved: SavedDeck }
  | { kind: 'start'; source: DeckSource }
  | { kind: 'work'; source: DeckSource; recipe: DeckRecipeV1; fresh: boolean }

/** 照开始页画（DeckStartPage）：标题两行、一板可选页、一个键。 */
function DeckStartSkeleton() {
  return (
    <div className="deck-start-body" aria-hidden="true">
      <div className="deck-start-skeleton-head"><Skeleton width={160} height={18} /><Skeleton width={200} height={12} /></div>
      <Surface padding="md" className="deck-start-skeleton">
        {[72, 40, 88].map(width => (
          <span key={width}><Skeleton width={width} height={12} /><Skeleton width={28} height={12} /></span>
        ))}
      </Surface>
      <Skeleton width={132} height={36} />
    </div>
  )
}

export function DeckPage({ paperId, groupId, shellNav, onBack }: DeckPageProps) {
  const lease = useAuthLease()
  const narrow = useNarrowDeck()
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const storeKey = deckStoreKey(paperId, groupId)
  const waitPhase = useDelayedBusy(phase.kind === 'loading')

  useEffect(() => {
    if (!lease) return
    const controller = new AbortController()
    void (async () => {
      try {
        const [load, saved] = await Promise.all([
          loadDeckSource(paperId, groupId, lease, controller.signal),
          readLatestDeck(storeKey),
        ])
        if (controller.signal.aborted) return
        if (load.status !== 'ready') { setPhase({ kind: 'unsupported' }); return }
        // 有二维码图才出扫码页：先取好，开始页的可选页才算得准（取不到就没有扫码页）。
        await deckQrImage(load.source)
        if (controller.signal.aborted) return
        setPhase(saved ? { kind: 'ask', source: load.source, saved } : { kind: 'start', source: load.source })
      } catch {
        if (!controller.signal.aborted) setPhase({ kind: 'error' })
      }
    })()
    return () => controller.abort()
  }, [lease, paperId, groupId, storeKey, attempt])

  // 课件台每存一次就记下最新配方（不再算「刚生成」）：窗口变窄 / 变宽时预览和重新挂载的课件台不会回到旧稿。
  const keepLatest = useCallback((recipe: DeckRecipeV1) => {
    setPhase(current => current.kind === 'work' && current.recipe !== recipe ? { ...current, recipe, fresh: false } : current)
  }, [])

  const startFresh = useCallback((source: DeckSource) => setPhase({ kind: 'start', source }), [])

  const topbar = (title: string) => (
    <AppTopbar {...shellNav} variant="sub" pageTitle={title} onBack={onBack} backLabel="返回这组题" pageWidth="standard" />
  )

  if (phase.kind === 'loading' || waitPhase === 'waiting') {
    return (
      <div className="app-shell deck-page">
        {topbar('做课件')}
        <main {...pageColumnProps('standard', 'deck-start')} aria-busy="true">
          <SkeletonGate pending phase={waitPhase} label="正在打开这组题" skeleton={<DeckStartSkeleton />} />
        </main>
      </div>
    )
  }

  if (phase.kind === 'error' || phase.kind === 'unsupported') {
    return (
      <div className="app-shell deck-page">
        {topbar('做课件')}
        <main {...pageColumnProps('standard', 'deck-start')}>
          <h1 className="visually-hidden">做课件</h1>
          {phase.kind === 'error'
            ? <EmptyState scene="offline" role="alert" action={{ label: '重试', onClick: () => { setPhase({ kind: 'loading' }); setAttempt(n => n + 1) } }}>这组题没打开。</EmptyState>
            : <EmptyState scene="gone" action={{ label: '回到这组题', onClick: onBack, tone: 'strong' }}>这类题暂时做不成课件。</EmptyState>}
        </main>
      </div>
    )
  }

  // 窄屏：只读预览。有本机保存就看保存的，没有就按默认勾选生成一份。
  if (narrow) {
    const recipe = phase.kind === 'work' ? phase.recipe
      : phase.kind === 'ask' ? phase.saved.recipe
        : generateDefaultDeck(phase.source)
    return (
      <Suspense fallback={<div className="app-shell deck-page">{topbar(recipe.title)}</div>}>
        <DeckPreview recipe={recipe} shellNav={shellNav} onBack={onBack} />
      </Suspense>
    )
  }

  if (phase.kind === 'work') {
    return (
      <Suspense fallback={<div className="app-shell deck-page">{topbar(phase.recipe.title)}<main className="deck-workbench-pending" aria-busy="true" /></div>}>
        <DeckWorkbench
          source={phase.source}
          initialRecipe={phase.recipe}
          saveFresh={phase.fresh}
          storeKey={storeKey}
          shellNav={shellNav}
          onBack={onBack}
          onSaved={keepLatest}
        />
      </Suspense>
    )
  }

  const source = phase.source
  return (
    <div className="app-shell deck-page">
      {topbar(`${source.groupTitle} · 做课件`)}
      <main {...pageColumnProps('standard', 'deck-start')}>
        {phase.kind === 'start' && (
          <DeckStartPage
            source={source}
            onGenerate={async kinds => setPhase({ kind: 'work', source, recipe: await generateDeck(source, kinds), fresh: true })}
            onBlank={() => setPhase({ kind: 'work', source, recipe: blankDeck(source), fresh: true })}
          />
        )}
      </main>
      <Dialog
        open={phase.kind === 'ask'}
        onClose={() => { if (phase.kind === 'ask') setPhase({ kind: 'work', source, recipe: phase.saved.recipe, fresh: false }) }}
        tone="dialog"
        size="sm"
        title="这组题上次做过课件"
        cancel={{ label: '重新生成', onClick: () => startFresh(source) }}
        confirm={{
          label: '接着上次的改',
          onClick: () => { if (phase.kind === 'ask') setPhase({ kind: 'work', source, recipe: phase.saved.recipe, fresh: false }) },
        }}
      />
    </div>
  )
}
