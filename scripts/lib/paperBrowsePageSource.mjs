// 整卷页 PaperBrowsePage.tsx 拆成了下面这些文件（BUB-670）：主文件管状态和画面，只算不动的代码在旁边的文件里。
// 要查「整卷页里有 / 没有某段代码」的检查用 readPaperBrowsePageSource()，拿到主文件加这些文件的整份内容。
// 以后再从主文件搬出文件，要登记进来，不然「不许再有」的断言会漏看它。主文件排第一，按位置截取的检查才不变。
// 写成 new URL(…, import.meta.url)，ship-main 才看得出这些检查和这些文件有关，改到时会挑上它们。
import { readFileSync } from 'node:fs'

export const PAPER_BROWSE_PAGE_PARTS = [
  new URL('../../app/src/features/paper-browse/PaperBrowsePage.tsx', import.meta.url),
  new URL('../../app/src/features/paper-browse/paperSheetModels.ts', import.meta.url),
  new URL('../../app/src/features/paper-browse/paperBlockPlan.ts', import.meta.url),
  new URL('../../app/src/features/paper-browse/paperRailModel.ts', import.meta.url),
  new URL('../../app/src/features/paper-browse/paperBrowseZoom.ts', import.meta.url),
  new URL('../../app/src/features/paper-browse/PaperBrowseOpeningSkeleton.tsx', import.meta.url),
  new URL('../../app/src/features/paper-browse/usePaperDownloads.tsx', import.meta.url),
  new URL('../../app/src/features/paper-browse/cssAttr.ts', import.meta.url),
  new URL('../../app/src/features/paper-browse/lectureSelection.ts', import.meta.url),
  new URL('../../app/src/features/paper-browse/useProjector.ts', import.meta.url),
  new URL('../../app/src/features/paper-browse/useLectureAnalysis.ts', import.meta.url),
  new URL('../../app/src/features/paper-browse/useSimilarRail.ts', import.meta.url),
  new URL('../../app/src/features/paper-browse/LectureAnalysisBody.tsx', import.meta.url),
  new URL('../../app/src/features/paper-browse/lectureMaterial.tsx', import.meta.url),
  new URL('../../app/src/features/paper-browse/writingTaskType.ts', import.meta.url),
  new URL('../../app/src/features/paper-browse/usePaperRail.ts', import.meta.url),
  new URL('../../app/src/features/paper-browse/PaperRailPanel.tsx', import.meta.url),
]

export function readPaperBrowsePageSource() {
  return PAPER_BROWSE_PAGE_PARTS.map((file) => readFileSync(file, 'utf8')).join('\n')
}
