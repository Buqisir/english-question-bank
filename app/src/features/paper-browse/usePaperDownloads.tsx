// 整卷页的 PDF 和答题卡：下拉里有哪几版、选了哪一版、正在不在下、手机「PDF」菜单的各项。
import { useMemo, useState } from 'react'
import { ExternalLink } from '../../icons'
import type { MenuEntry } from '../../shared-ui/Menu.tsx'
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

// 「PDF 版本」下拉里答题卡的几项（不是冻结的 PDF 产品，见 downloadAnswerSheet）。
// 含不含听力按卷子自动判（广东卷不含），判的那项排前面当默认；判错了老师选另一项（规划线程 2026-12-10）。
// 配色默认墨色加灰；「红色版」是原卡红粉，给彩色打印用（Owner 2026-12-10）。
type AnswerSheetListeningChoice = 'with' | 'without'
type AnswerSheetColor = 'ink' | 'red'
export type AnswerSheetChoice = { listening: AnswerSheetListeningChoice, color: AnswerSheetColor }
export const answerSheetValue = ({ listening, color }: AnswerSheetChoice) => `answerSheet:${listening}:${color}`
export const answerSheetChoiceOf = (value: string): AnswerSheetChoice | null => {
  const match = /^answerSheet:(with|without):(ink|red)$/.exec(value)
  return match ? { listening: match[1] as AnswerSheetListeningChoice, color: match[2] as AnswerSheetColor } : null
}
const answerSheetLabel = ({ listening, color }: AnswerSheetChoice) =>
  `答题卡 · ${listening === 'with' ? '含听力' : '不含听力'}${color === 'red' ? ' · 红色版' : ''}`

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
  const [analysisPdfBusy, setAnalysisPdfBusy] = useState(false)
  const analysisPdfSlow = useSlowWait(analysisPdfBusy)
  const [analysisPdfError, setAnalysisPdfError] = useState('')
  const { editions: pdfEditions, edition: pdfEdition, setEdition: setPdfEdition, label: pdfEditionLabel,
    pending: pdfProductsPending, error: pdfProductsError, retry: retryPdfProducts } = usePaperPdfProducts({
    paperId,
    publicationDigest: !reviewRevision && canonicalConsumption?.paperId === paperId && (!onOpenData || boundOpenProducts)
      ? canonicalConsumption.publicationDigest : undefined,
    initial: inventory,
  })
  // 练习用答题卡（2026-12-10）：和四款 PDF 放在同一个「PDF 版本」下拉里，选它时「下载 PDF」下的是答题卡。
  // 答题卡不是发布时冻结的产品，服务器按卷子现排，所以库存读不到时也能选。
  const [answerSheetSelection, setAnswerSheetSelection] = useState<AnswerSheetChoice | null>(null)
  const answerSheetVersion = Number.isSafeInteger(canonicalConsumption?.sourceAssetVersion)
    ? Number(canonicalConsumption?.sourceAssetVersion) : null
  const answerSheetDefault = useMemo<AnswerSheetListeningChoice>(() => {
    if (!asset) return 'with'
    const region = displayPaperRegion([...questionGroupById.values()].find(card => card.region)?.region ?? '')
    return buildAnswerSheetModel(asset, { region }).listeningDefault
  }, [asset, questionGroupById])
  // 没有冻结 PDF 可选时（库存读不到或这份卷没有），下拉只剩答题卡，默认那项选中；库存还在读时不替老师选。
  const answerSheetSelected = answerSheetSelection
    ?? (pdfEdition || pdfProductsPending ? null : { listening: answerSheetDefault, color: 'ink' as const })
  const answerSheetOptions = (['ink', 'red'] as const).flatMap(color =>
    (answerSheetDefault === 'with' ? ['with', 'without'] as const : ['without', 'with'] as const)
      .map(listening => ({ value: answerSheetValue({ listening, color }), label: answerSheetLabel({ listening, color }) })))

  // 手机宽（≤700）把「PDF 版本 / PDF Screen / 下载 PDF」三个控件收进一个共享菜单「PDF」，顶栏的动作只占一行
  // （Owner 2026-12-10 选「三处都做」）。点一个版本就下载那一版；最后一项在新标签页打开当前版。
  // 桌面照旧三个控件，菜单用 CSS 只在手机宽显示（paperBrowsePage.css 手机断点）。
  const pdfPublicationDigest = canonicalConsumption?.publicationDigest
  // 答题卡每份已发布卷都有，几项（含/不含听力、红色版）也收进这个菜单；当前选答题卡时最后一项打开答题卡。
  const phoneAnswerSheet: AnswerSheetChoice | null = answerSheetSelected
    ?? ((pdfEdition && pdfPublicationDigest) || pdfProductsPending ? null : { listening: answerSheetDefault, color: 'ink' })
  const currentPdfScreenHref = phoneAnswerSheet || !pdfEdition || !pdfPublicationDigest
    ? paperAnswerSheetUrl(paperId, answerSheetVersion, (phoneAnswerSheet?.listening ?? answerSheetDefault), (phoneAnswerSheet?.color ?? 'ink'))
    : paperProductPdfUrl(paperId, pdfEdition, pdfPublicationDigest)
  const phonePdfMenuItems: MenuEntry[] = [
    ...(pdfPublicationDigest ? pdfEditions.map((edition): MenuEntry => ({
      key: edition,
      label: `下载${pdfEditionLabel(edition)}`,
      checked: !phoneAnswerSheet && edition === pdfEdition,
      disabled: analysisPdfBusy,
      onSelect: () => {
        setPdfEdition(edition)
        setAnswerSheetSelection(null)
        setAnalysisPdfError('')
        void downloadPaperProduct(edition)
      },
    })) : []),
    ...answerSheetOptions.map(({ value, label }): MenuEntry => ({
      key: value,
      label: `下载${label}`,
      checked: phoneAnswerSheet != null && answerSheetValue(phoneAnswerSheet) === value,
      disabled: analysisPdfBusy,
      onSelect: () => {
        const choice = answerSheetChoiceOf(value)
        if (!choice) return
        setAnswerSheetSelection(choice)
        setAnalysisPdfError('')
        void downloadAnswerSheet(choice)
      },
    })),
    { key: 'pdf-screen-separator', separator: true },
    {
      key: 'pdf-screen',
      label: `在新标签页打开${phoneAnswerSheet || !pdfEdition ? '答题卡' : pdfEditionLabel(pdfEdition)}`,
      icon: <ExternalLink size={16} aria-hidden="true" />,
      href: currentPdfScreenHref,
      onSelect: (event) => {
        event.preventDefault()
        window.open(currentPdfScreenHref, '_blank', 'noopener,noreferrer')
      },
    },
  ]
  // 不带参数：按下拉当前选的（答题卡或冻结版本）；手机菜单点某一版时带上那一版。
  async function downloadPaperProduct(chosen?: FrozenPaperPdfEdition): Promise<void> {
    if (!chosen && answerSheetSelected) {
      await downloadAnswerSheet(answerSheetSelected)
      return
    }
    const edition = chosen ?? pdfEdition
    if (!asset || !canonicalConsumption?.publicationDigest || !edition || reviewRevision || analysisPdfBusy) return
    setAnalysisPdfError('')
    try {
      const target = await prepareFileSaveTarget({
        mode: 'download',
        suggestedName: `${asset.paper.title}-${FROZEN_PAPER_PDF_PRODUCTS[edition]}.pdf`,
        mimeType: 'application/pdf',
      })
      if (!target) return
      setAnalysisPdfBusy(true)
      const result = await exportPaperProductPdf(paperId, edition, canonicalConsumption.publicationDigest)
      await saveBlobToTarget(result.blob, result.fileName, target)
    } catch (downloadError) {
      setAnalysisPdfError(`PDF 没下载下来：${errorText(downloadError, { subject: '这份卷' })}`)
    } finally {
      setAnalysisPdfBusy(false)
    }
  }

  async function downloadAnswerSheet({ listening, color }: AnswerSheetChoice): Promise<void> {
    if (!asset || reviewRevision || analysisPdfBusy) return
    setAnalysisPdfError('')
    try {
      const target = await prepareFileSaveTarget({
        mode: 'download',
        suggestedName: `${asset.paper.title}-英语答题卡${color === 'red' ? '-红色版' : ''}.pdf`,
        mimeType: 'application/pdf',
      })
      if (!target) return
      setAnalysisPdfBusy(true)
      const result = await exportPaperAnswerSheet(paperId, answerSheetVersion, listening, color)
      await saveBlobToTarget(result.blob, result.fileName, target)
    } catch (downloadError) {
      setAnalysisPdfError(`答题卡没下载下来：${errorText(downloadError, { subject: '这份卷' })}`)
    } finally {
      setAnalysisPdfBusy(false)
    }
  }

  return {
    pdfEditions, pdfEdition, setPdfEdition, pdfEditionLabel, pdfProductsPending, pdfProductsError, retryPdfProducts,
    analysisPdfBusy, analysisPdfSlow, analysisPdfError, setAnalysisPdfError,
    answerSheetVersion, answerSheetSelected, answerSheetOptions, setAnswerSheetSelection,
    phonePdfMenuItems, downloadPaperProduct,
  }
}
