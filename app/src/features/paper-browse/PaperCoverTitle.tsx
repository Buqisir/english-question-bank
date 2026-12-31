import { Fragment, type CSSProperties } from 'react'
import { coverNameChunks, type PaperCoverName } from '../../../../shared/paper-canonical/paperCoverName.mjs'

// 卷头（BUB-524）：和打印 HTML（server/print-renderer.mjs coverTitleHtml）同一套结构和 class，
// 样子在 shared/papersurface/paperLayout.css。真题只印「英 语」。
// 每段一个不可拆的行内块，只在段与段之间折行；段尾空格放到块外。
function Wrappable({ text }: { text: string }) {
  return coverNameChunks(text).map((chunk, index) => (
    <Fragment key={index}><span className="canonical-cover-name-chunk">{chunk.trimEnd()}</span>{chunk.endsWith(' ') ? ' ' : null}</Fragment>
  ))
}

export function PaperCoverTitle({ cover, subjectTitle }: { cover: PaperCoverName | null; subjectTitle: string }) {
  if (!cover) return <h1 className="canonical-paper-cover-title" data-canonical-cover-title="">{subjectTitle}</h1>
  const style = { '--canonical-cover-name-size': `${cover.fontSizePt}pt` } as CSSProperties
  return (
    <h1
      className="canonical-paper-cover-title canonical-paper-cover-name"
      data-canonical-cover-title=""
      data-canonical-mock-name=""
      data-cover-name-kind={cover.kind}
      style={style}
    >
      {cover.kind === 'line' ? <Wrappable text={cover.text} /> : (
        <>
          <span className="canonical-cover-name-lead"><Wrappable text={cover.lead} /></span>
          <span className="canonical-cover-name-matrix">
            {cover.matrix.map((row, index) => (
              <span key={index} className="canonical-cover-name-matrix-row">
                {row.map((item, index) => <span key={index}>{item}</span>)}
              </span>
            ))}
          </span>
          <span className="canonical-cover-name-rest"><Wrappable text={cover.rest} /></span>
        </>
      )}
    </h1>
  )
}
