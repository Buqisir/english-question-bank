// 整卷页的 PDF 和答题卡：面板里有哪几项、每项怎么打开和下载、正在下哪一项。
import { useMemo, useState } from 'react'
import { useSlowWait } from '../../shared-ui/useDelayedBusy.ts'
import { errorText } from '../shared/errorCopy'
import type { WholePaperConsumption } from '../paper-intelligence/canonicalConsumptionClient.ts'
import type { PaperAssetV1 } from '../../domain/paperAsset.ts'
import type { QuestionGroupCard } from '../../domain/questionBank'
import { exportPaperAnswerSheet, exportPaperProductPdf, paperAnswerSheetUrl, paperProductPdfUrl } from '../../services/questionGroups.ts'
import { FROZEN_PAPER_PDF_PRODUCTS, type FrozenPaperPdfEdition } from '../../../../shared/paperPdfProducts.mjs'
import { buildAnswerSheetModel } from '../../../../shared/answer-sheet/answerSheetModel.mjs'
import { displayPaperRegion } from '../../../../shared/paperRegion.mjs'
import { usePaperPdfProducts } from './usePaperPdfProducts'
import { prepareFileSaveTarget, saveBlobToTarget } from '../../services/fileDownload.ts'

// 答题卡的几项（不是冻结的 PDF 产品，见 downloadAnswerSheet）。
// 含不含听力按卷子自动判（广东卷不含），判的那项排前面（规划线程 2026-12-10）。
// 配色默认墨色加灰；「红色版」是原卡红粉，给彩色打印用（Owner 2026-12-10）。
type AnswerSheetListeningChoice = 'with' | 'without'
type AnswerSheetColor = 'ink' | 'red'
type AnswerSheetChoice = { listening: AnswerSheetListeningChoice, color: AnswerSheetColor }
const answerSheetLabel = ({ listening, color }: AnswerSheetChoice) =>
  `${listening === 'with' ? '含听力' : '不含听力'}${color === 'red' ? ' · 红色版' : ''}`

/** 「PDF」面板里的一行。 */
export type PaperDownloadFailure = { message: string; detail: string; retry: () => void }

export type PaperPdfItem = { key: string; label: string; href: string; download: () => void }

export function usePaperDownloads({ paperId, asset, canonicalConsumption, reviewRevision, onOpenData, boundOpenProducts, inventory, questionGroupById }: {
  paperId: string
  asset: PaperAssetV1 | null
  canonicalConsumption: WholePaperConsumption | null
  reviewRevision: string | null | undefined
  /** 有它就等开卷那次回包带来库存，不另外去取。 */
  onOpenData: unknown
  boundOpenProducts: unknown
  inventory: unknown
  questionGroupById: Map<string, QuestionGroupCard>
}) {
  const [pdfBusyKey, setPdfBusyKey] = useState<string | null>(null)
  const pdfSlow = useSlowWait(pdfBusyKey !== null)
  /** 没下载下来：说什么没下来、服务器怎么说、怎么再下一次。 */
  const [downloadFailure, setDownloadFailure] = useState<PaperDownloadFailure | null>(null)
  const { editions: pdfEditions, label: pdfEditionLabel, pending: pdfProductsPending, error: pdfProductsError, retry: retryPdfProducts, behindText: pdfBehindText, recheck: recheckPdfProducts } = usePaperPdfProducts({
    paperId,
    publicationDigest: !reviewRevision && canonicalConsumption?.paperId === paperId && (!onOpenData || boundOpenProducts)
      ? canonicalConsumption.publicationDigest : undefined,
    initial: inventory,
  })
  // 答题卡不是发布时冻结的产品，服务器按卷子现排，所以库存读不到时也有。
  const answerSheetVersion = Number.isSafeInteger(canonicalConsumption?.sourceAssetVersion)
    ? Number(canonicalConsumption?.sourceAssetVersion) : null
  const answerSheetDefault = useMemo<AnswerSheetListeningChoice>(() => {
    if (!asset) return 'with'
    const region = displayPaperRegion([...questionGroupById.values()].find(card => card.region)?.region ?? '')
    return buildAnswerSheetModel(asset, { region }).listeningDefault
  }, [asset, questionGroupById])
  const pdfPublicationDigest = canonicalConsumption?.publicationDigest
  const pdfItems: PaperPdfItem[] = pdfPublicationDigest ? pdfEditions.map(edition => ({
    key: edition, label: pdfEditionLabel(edition), href: paperProductPdfUrl(paperId, edition, pdfPublicationDigest),
    download: () => void downloadPaperProduct(edition),
  })) : []
  const answerSheetItems: PaperPdfItem[] = (['ink', 'red'] as const).flatMap(color =>
    (answerSheetDefault === 'with' ? ['with', 'without'] as const : ['without', 'with'] as const)
      .map(listening => ({ key: `answerSheet:${listening}:${color}`, label: answerSheetLabel({ listening, color }),
        href: paperAnswerSheetUrl(paperId, answerSheetVersion, listening, color),
        download: () => void downloadAnswerSheet({ listening, color }) })))

  async function downloadPaperProduct(edition: FrozenPaperPdfEdition): Promise<void> {
    if (!asset || !canonicalConsumption?.publicationDigest || reviewRevision || pdfBusyKey) return
    setDownloadFailure(null)
    try {
      const target = await prepareFileSaveTarget({
        mode: 'download',
        suggestedName: `${asset.paper.title}-${FROZEN_PAPER_PDF_PRODUCTS[edition]}.pdf`,
        mimeType: 'application/pdf',
      })
      if (!target) return
      setPdfBusyKey(edition)
      const result = await exportPaperProductPdf(paperId, edition, canonicalConsumption.publicationDigest)
      await saveBlobToTarget(result.blob, result.fileName, target)
    } catch (downloadError) {
      setDownloadFailure({ message: 'PDF 没下载下来', detail: errorText(downloadError, { subject: '这份卷' }), retry: () => void downloadPaperProduct(edition) })
    } finally {
      setPdfBusyKey(null)
    }
  }

  async function downloadAnswerSheet({ listening, color }: AnswerSheetChoice): Promise<void> {
    if (!asset || reviewRevision || pdfBusyKey) return
    setDownloadFailure(null)
    try {
      const target = await prepareFileSaveTarget({
        mode: 'download',
        suggestedName: `${asset.paper.title}-英语答题卡${color === 'red' ? '-红色版' : ''}.pdf`,
        mimeType: 'application/pdf',
      })
      if (!target) return
      setPdfBusyKey(`answerSheet:${listening}:${color}`)
      const result = await exportPaperAnswerSheet(paperId, answerSheetVersion, listening, color)
      await saveBlobToTarget(result.blob, result.fileName, target)
    } catch (downloadError) {
      setDownloadFailure({ message: '答题卡没下载下来', detail: errorText(downloadError, { subject: '这份卷' }), retry: () => void downloadAnswerSheet({ listening, color }) })
    } finally {
      setPdfBusyKey(null)
    }
  }

  return { pdfItems, answerSheetItems, pdfBusyKey, pdfProductsPending, pdfProductsError, retryPdfProducts, pdfBehindText, recheckPdfProducts, pdfSlow, downloadFailure, clearDownloadFailure: () => setDownloadFailure(null) }
}
