// 样稿：一个「PDF」键，点开一块面板。点一行在新标签页打开，行尾「下载」存到电脑。
import { useRef, useState } from 'react'
import { Button } from '../../shared-ui/Button.tsx'
import { Popover } from '../../shared-ui/Popover.tsx'
import { Row, RowList } from '../../shared-ui/Row.tsx'
import { DownloadFeedbackIcon } from '../../icons/MotionIcons.tsx'
import './pdfPanelDraft.css'

type Item = { key: string; label: string; href: string }
export function PdfPanelDraft({ papers, sheets, busy, onDownload }: { papers: Item[]; sheets: Item[]; busy: boolean; onDownload: (key: string) => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLButtonElement>(null)
  const list = (title: string, items: Item[]) => items.length > 0 && <section>
    <h3>{title}</h3>
    <RowList board={false}>{items.map(item => <Row key={item.key} size="sm" padding="dense" className="pdf-panel-row"
      action={{ kind: 'link', label: `${item.label}，打开`, href: item.href, onNavigate: () => window.open(item.href, '_blank', 'noopener') }}>
      <span>{item.label}</span>
      <Button size="sm" tone="subtle" onClick={() => onDownload(item.key)}>下载</Button>
    </Row>)}</RowList>
  </section>
  return <>
    <Button ref={ref} className="paper-browse-pdf-key" size="sm" tone="quiet" selected={open} aria-expanded={open} aria-haspopup="dialog"
      icon={<DownloadFeedbackIcon size={16} icon="paper" variant={open ? 'fill' : 'line'} working={busy} />} onClick={() => setOpen(v => !v)}>PDF</Button>
    <Popover open={open} onClose={() => setOpen(false)} anchorRef={ref} label="PDF" placement="bottom-end" className="pdf-panel">
      {list('试卷', papers)}{list('答题卡', sheets)}
    </Popover>
  </>
}
