/**
 * 举牌子的獭獭（OtterSign）：一块地方空着、等人从别处点一样东西时，獭獭两爪举着一块牌子，牌子就是键。
 * 2026-12-28 Owner 在三版里选了「举着的牌子就是键」（BUB-739），用在整卷页空着的讲评栏。
 *
 * - 牌子写「现在点下去会打开什么」（title）和一行小字（note），由调用处跟着页面换。
 * - 给了 onOpen，牌子是真的 button，读屏名用 label：以牌子上平时的字开头，鼠标停在别处引起的换字不改它。
 *   不给 onOpen，牌子只是一块写着字的板，不能点（比如「还没做好」）；两种之间来回换，獭獭不重画、进场不重演。
 * - 下面一句 caption 说还能怎么做。獭獭不用第一人称说话。
 *
 * 图：正面半身，身子和爪子两层，牌子夹在中间（和致谢时刻同一个身体，scripts/brand/scenes.mjs 合成，BRAND.md 第 138 条）。
 * 图是装饰，读屏只读牌子和那一句。
 * 动效：牌子从爪子后面升起、眨一次眼，只在挂上时演一次；减少动态效果时全静止。点下去牌子长大的那一下在 growOtterSign。
 */

import bodySvg from './otterSign/body.svg?raw'
import pawsSvg from './otterSign/paws.svg?raw'
import './otterSign.css'

export type OtterSignProps = {
  title: string
  note?: string
  caption: string
  /** 点牌子。不给就不能点。 */
  onOpen?: (sign: HTMLElement) => void
  /** 读屏名（能点时必填），比如「阅读 B：看讲评」。 */
  label?: string
  className?: string
}

export function OtterSign({ title, note, caption, onOpen, label, className }: OtterSignProps) {
  // 只在换了大字时重新淡入；小字（比如解析到了，「点开看」换成「看讲评」）直接换。
  const face = (
    <span className="eqb-otter-sign-face" key={title}>
      <b>{title}</b>
      {note && <span>{note}</span>}
    </span>
  )
  return (
    <div className={className ? `eqb-otter-sign ${className}` : 'eqb-otter-sign'}>
      <div className="eqb-otter-sign-stage">
        {/* 品牌定稿 SVG 原样内联：牌子要夹在两层中间，眼睛要能单独眨。 */}
        <span className="eqb-otter-sign-body" aria-hidden="true" dangerouslySetInnerHTML={{ __html: bodySvg }} />
        <span className="eqb-otter-sign-rise">
          {onOpen ? (
            <button type="button" className="eqb-otter-sign-board" aria-label={label} onClick={(event) => onOpen(event.currentTarget)}>{face}</button>
          ) : (
            <span className="eqb-otter-sign-board" data-still="">{face}</span>
          )}
        </span>
        <span className="eqb-otter-sign-paws" aria-hidden="true" dangerouslySetInnerHTML={{ __html: pawsSvg }} />
      </div>
      <p className="eqb-otter-sign-caption">{caption}</p>
    </div>
  )
}
