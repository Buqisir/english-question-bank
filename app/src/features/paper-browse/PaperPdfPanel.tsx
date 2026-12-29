// 顶栏的「PDF」（BUB-739，Owner 2026-12-28）：一个键开一块面板。点一行在新标签页打开那一版，行尾「下载」存到电脑。电脑、手机同一块。
import { useRef, useState } from 'react'
import { ExternalLink } from '../../icons'
import { DownloadFeedbackIcon } from '../../icons/MotionIcons.tsx'
import { Button } from '../../shared-ui/Button.tsx'
import { Popover } from '../../shared-ui/Popover.tsx'
import { Row, RowList } from '../../shared-ui/Row.tsx'
import { InlineWaitDots } from '../../shared-ui/WaitDots.tsx'
import { PdfBehindLine } from './PdfBehindLine.tsx'
import type { PaperPdfItem } from './usePaperDownloads.tsx'
import './paperPdfPanel.css'

export function PaperPdfPanel({ papers, answerSheets, pending, busyKey, slow, behindText, onOpen }: {
  papers: PaperPdfItem[]
  answerSheets: PaperPdfItem[]
  /** 试卷有哪几版还在读。 */
  pending: boolean
  /** 正在下的那一项。 */
  busyKey: string | null
  /** 下了 10 秒还没好。 */
  slow: boolean
  /** 试卷的 PDF 还是上一版时的那一句；都是新的就空着。 */
  behindText: string
  onOpen: () => void
}) {
  const [open, setOpen] = useState(false)
  const [instant, setInstant] = useState(false)
  const anchorRef = useRef<HTMLButtonElement>(null)
  const section = (title: string, items: PaperPdfItem[], spoken = '', note = '') => items.length > 0 && (
    <section>
      <h3>{title}</h3>
      <PdfBehindLine text={note} />
      <RowList board={false}>
        {items.map(({ key, label, href, download }) => (
          <Row key={key} size="sm" padding="none" className="paper-browse-pdf-row"
            action={{ kind: 'link', label: `${spoken}${label}（在新标签页打开）`, href, onNavigate: () => window.open(href, '_blank', 'noopener,noreferrer') }}>
            <span className="paper-browse-pdf-name"><ExternalLink size={16} aria-hidden="true" />{label}</span>
            <Button size="sm" tone="subtle" aria-label={`下载 ${spoken}${label}`} busy={busyKey === key} disabled={busyKey !== null && busyKey !== key} onClick={download}>下载</Button>
          </Row>
        ))}
      </RowList>
    </section>
  )
  return (
    <>
      {/* 图标自己演「正在做」：面板关了也看得见（DESIGN.md §5 Waiting「图标自己演」）。 */}
      <Button ref={anchorRef} className="paper-browse-pdf-key" size="sm" tone="quiet" selected={open} aria-expanded={open} aria-haspopup="dialog"
        icon={<DownloadFeedbackIcon size={16} icon="paper" variant={open ? 'fill' : 'line'} working={busyKey !== null} />}
        onClick={event => { setInstant(event.detail === 0); if (!open) onOpen(); setOpen(value => !value) }}>
        PDF
      </Button>
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} label="PDF" placement="bottom-end" instant={instant} className="paper-browse-pdf-panel">
        {section('试卷', papers, '', behindText)}
        {pending && <p className="paper-browse-pdf-pending" role="status">正在读试卷的几个版本<InlineWaitDots pending /></p>}
        {section('答题卡', answerSheets, '答题卡 ')}
        {slow && <p className="paper-browse-pdf-pending" role="status">正在生成 PDF，比平时慢，可以先去做别的<InlineWaitDots pending /></p>}
      </Popover>
    </>
  )
}
