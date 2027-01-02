import { useLayoutEffect } from 'react'
import { ArrowLeft } from '../../icons'
import { Button } from '../../shared-ui/Button.tsx'
import { PaperGroupSkeleton, Skeleton } from '../../shared-ui/Skeleton.tsx'
import { useDelayedBusy } from '../../shared-ui/useDelayedBusy.ts'
import { detailOpening } from './detailOpening.ts'
import './QuestionGroupDetailView.css'

/**
 * 整页在等题组详情时的灰块（等待第五轮，2026-11-15；原来是「返回找题」下面一行「正在读取题组详情」）。
 * 用真页面同一套 class 排：速览头（题型一行、标题、摘要一行、一排键），下面一张纸露一角（同卷面在等时的灰块）。
 * 字的位置放灰块，行高由真规则的字号、行高给。showSkeleton 是外面接成一段的门槛（读详情 → 读卷面）。
 * 等待第七轮（2026-11-15，Owner 同意协调人的建议）：摘要从两行改成一行、小签不画。原来按两行摘要加一排小签画，
 * 没摘要、没小签的题组数据到了纸往上挪约 76px；现在有一行摘要的几乎不动，没摘要的往上挪约 31px（实量见
 * design/components-2026-11-13/migrate-waiting-7/README.md）。
 * BUB-820（2027-01-02）：速览头后来加了「大意」和第二排次要键，手机上纸在它们下面，灰块没跟着加，纸会往下跳 156px；补齐三行大意和四个次要键。
 */
export function DetailOpeningSkeleton({ showSkeleton }: { showSkeleton: boolean }) {
  return (
    <section className="peek-root detail-opening-skeleton" role="status" aria-busy="true">
      <span className="visually-hidden">正在读取题组详情</span>
      {showSkeleton && <>
        <aside className="peek-rail" aria-hidden="true">
          <div className="peek-hero">
            <h3 className="peek-title"><Skeleton width={160} height={20} /></h3>
            <dl className="peek-props">
              {[140, 100, 80, 180].map((width, index) => (
                <div className="peek-prop" key={index}><dt><Skeleton width={28} height={10} /></dt><dd><Skeleton width={width} height={10} /></dd></div>
              ))}
              <div className="peek-prop peek-summary">
                <dt><Skeleton width={28} height={10} /></dt>
                <dd>{['100%', '100%', '60%'].map((width, index) => <span key={index}><Skeleton width={width} height={10} /></span>)}</dd>
              </div>
            </dl>
            <div className="peek-actions">
              <span className="peek-add"><Skeleton width="100%" height={40} /></span>
              {[64, 80, 80, 80].map((width, index) => <span className="detail-opening-key" key={index}><Skeleton width={width} height={10} /></span>)}
            </div>
          </div>
        </aside>
        <div className="peek-paper" aria-hidden="true">
          <div className="peek-paper-skeleton"><PaperGroupSkeleton /></div>
        </div>
      </>}
    </section>
  )
}

/** 详情页的代码还没下载完（首次打开）：返回键和灰块照样在，不留一片空白；代码到了接着这一段等。 */
export function DetailOpeningFallback({ onBack }: { onBack: () => void }) {
  const phase = useDelayedBusy(true)
  useLayoutEffect(() => {
    detailOpening.since = performance.now()
    return () => { detailOpening.since = undefined }
  }, [])
  return (
    <div className="detail-view">
      <Button className="detail-back" tone="subtle" size="sm" icon={<ArrowLeft size={16} aria-hidden="true" />} onClick={onBack}>
        返回找题
      </Button>
      <DetailOpeningSkeleton showSkeleton={phase === 'waiting'} />
    </div>
  )
}
