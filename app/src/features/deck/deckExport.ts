import { exportDeckPptx } from '../../../../shared/deck/export.mjs'
import type { DeckExportResult } from '../../../../shared/deck/export.d.mts'
import type { DeckRecipeV1 } from '../../../../shared/deck/recipe.d.mts'
import { loadDeckExportDeps } from './openmaic/exportDeps.ts'
import { saveBlobToTarget } from '../../services/fileDownload.ts'

const PPTX_TYPE = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'

/** 导出 PPT 并下载（全站同一个下载写法 services/fileDownload.ts）：答案在 PowerPoint 里点击出现（规格第 1 节第 7 条）。导出的三个库点了才加载。 */
export async function exportAndDownloadDeck(recipe: DeckRecipeV1): Promise<DeckExportResult> {
  const deps = await loadDeckExportDeps()
  // 宽屏 13.333 × 7.5（默认）；对不上形状的答案改为直接显示，个数在 result.shownAnswers，页面据此提示老师。
  const result = await exportDeckPptx(recipe, deps, { answers: 'click' })
  const blob = result.data instanceof Blob ? result.data : new Blob([result.data as BlobPart], { type: PPTX_TYPE })
  await saveBlobToTarget(blob, result.fileName)
  return result
}
