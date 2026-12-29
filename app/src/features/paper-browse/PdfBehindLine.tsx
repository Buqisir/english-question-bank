// 改过错字、PDF 还是上一版时的一行灰字（BUB-766，Owner 2026-12-29 定）。整卷页的 PDF 面板和试卷审核用同一句、同一个样子。
// 不自动播报：读屏读到这一组时念出来就够。
import './pdfBehindLine.css'

export function PdfBehindLine({ text }: { text: string }) {
  return text ? <p className="pdf-behind-line">{text}</p> : null
}
