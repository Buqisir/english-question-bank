// 导出要用的三个库，点「导出 PPT」时才加载（导出代码块 gzip 约 200 KB）。
import type { DeckExportDeps } from '../../../../../shared/deck/export.d.mts'

export async function loadDeckExportDeps(): Promise<DeckExportDeps> {
  const [{ exportPptx }, { normalizeSlide }, { default: JSZip }] = await Promise.all([
    import('@openmaic/exporter/pptx'),
    import('@openmaic/dsl'),
    import('jszip'),
  ])
  return {
    exportPptx: exportPptx as unknown as DeckExportDeps['exportPptx'],
    normalizeSlide: normalizeSlide as unknown as DeckExportDeps['normalizeSlide'],
    JSZip,
  }
}

/** 「扫码回到题库」页的二维码（PNG data URL）。勾了这类页时再调：会加载导出代码块。 */
export async function loadDeckQrImage(url: string): Promise<string> {
  const { qrPngDataUrl } = await import('@openmaic/exporter/pptx')
  return qrPngDataUrl(url)
}
