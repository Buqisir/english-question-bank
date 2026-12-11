import { exportDeckPptx } from '../../../../shared/deck/export.mjs'
import type { DeckExportResult } from '../../../../shared/deck/export.d.mts'
import type { DeckRecipeV1 } from '../../../../shared/deck/recipe.d.mts'
import { loadDeckExportDeps } from './openmaic/exportDeps.ts'
import { downloadBlob } from './deckRecipe.ts'

/** 导出 PPT 并下载：答案在 PowerPoint 里点击出现（规格第 1 节第 7 条）。导出的三个库点了才加载。 */
export async function exportAndDownloadDeck(recipe: DeckRecipeV1): Promise<DeckExportResult> {
  const deps = await loadDeckExportDeps()
  const result = await exportDeckPptx(recipe, deps, { answers: 'click' })
  downloadBlob(result.data, result.fileName)
  return result
}
