// 窄屏（≤ 900px）只读预览（规格第 1、7 节）：竖排各页加「导出 PPT」，不加载编辑器代码块。
import { useState } from 'react'
import { AppTopbar, type AppTopbarNav } from '../../components/AppTopbar.tsx'
import { Download, Eye } from '../../icons'
import { Button } from '../../shared-ui/Button.tsx'
import { Notice } from '../../shared-ui/Notice.tsx'
import { Toast, type ToastKind } from '../../shared-ui/Toast.tsx'
import { DECK_PAGE_KIND_LABELS } from '../../../../shared/deck/generate.mjs'
import type { DeckRecipeV1 } from '../../../../shared/deck/recipe.d.mts'
import DeckSlideView from './openmaic/DeckSlideView.tsx'
import { hiddenWhenAnswersShown } from './deckRecipe.ts'
import { exportAndDownloadDeck } from './deckExport.ts'

export type DeckPreviewProps = {
  recipe: DeckRecipeV1
  shellNav: AppTopbarNav
  onBack: () => void
}

export default function DeckPreview({ recipe, shellNav, onBack }: DeckPreviewProps) {
  const [showAnswers, setShowAnswers] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [toast, setToast] = useState<{ message: string; kind: ToastKind; token: number } | null>(null)

  const runExport = async () => {
    setExporting(true)
    try {
      const result = await exportAndDownloadDeck(recipe)
      setToast(result.shownAnswers > 0
        ? { message: `已导出，有 ${result.shownAnswers} 处答案改为直接显示`, kind: 'info', token: Date.now() }
        : { message: `已导出 ${result.fileName}`, kind: 'success', token: Date.now() })
    } catch {
      setToast({ message: '没导出成功，再试一次', kind: 'error', token: Date.now() })
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="app-shell deck-page">
      <AppTopbar {...shellNav} variant="sub" pageTitle={recipe.title} onBack={onBack} backLabel="返回这组题" pageWidth="standard" />
      <main className="deck-preview">
        <h1 className="visually-hidden">{recipe.title}</h1>
        <Notice kind="info">请在电脑上编辑</Notice>
        <div className="deck-preview-actions">
          <Button tone="quiet" icon={<Eye size={16} variant={showAnswers ? 'fill' : 'line'} />} selected={showAnswers} aria-pressed={showAnswers}
            onClick={() => setShowAnswers(on => !on)}>
            {showAnswers ? '藏起答案' : '显示答案'}
          </Button>
          <Button tone="primary" icon={<Download size={16} />} busy={exporting} onClick={() => void runExport()} data-deck-action="export">
            导出 PPT
          </Button>
        </div>
        <ol className="deck-preview-list">
          {recipe.pages.map((page, index) => (
            <li key={page.id} className="deck-preview-page" aria-label={`第 ${index + 1} 页 · ${DECK_PAGE_KIND_LABELS[page.kind]}`}>
              <span className="deck-thumb-no" aria-hidden="true">{index + 1}</span>
              <div className="deck-preview-frame">
                <DeckSlideView slide={page.slide} hiddenElementIds={showAnswers ? hiddenWhenAnswersShown(page) : page.answerElementIds} />
              </div>
            </li>
          ))}
        </ol>
      </main>
      <Toast message={toast?.message ?? null} token={toast?.token} kind={toast?.kind} duration={5000} onClose={() => setToast(null)} />
    </div>
  )
}
