/**
 * 纪念物小图（共享组件 KeepsakeFigure，K2，2026-12-10；Owner 12-10 12:44 PT 同意新建）。
 *
 * 清单行、个人空间首页那条矮带、致谢时刻里用：一件纪念物画成一个小方图。
 * - 花：品种由 coveSeed + id 定，长到哪由种下那天（day）到今天（today）定，和海湾画面里那朵是同一朵。
 * - 石头、扇贝、海星、敲开的蛤：品牌定稿的生态物件（design/brand-2026-10-13/mascot/objects/）。
 * - 不认识的 kind（二期的巨藻、扁石还没画）返回 null，调用方照常排版。
 * 底下垫一块浅雾薄荷圆角底：白花瓣在白清单上才看得见。
 * 只是装饰：默认对读屏隐身，名字由旁边的文字说；要单独出现时传 label。
 */
import { flowerGrowth } from '../../../../shared/keepsakes/keepsakes.mjs'
import { CoveFlower } from './CoveFlower.tsx'
import { coveFlowerTip } from './flowerShape.ts'
import { COVE } from './palette.ts'
import { CoveObjectUse } from './coveSymbols.tsx'
import { isCoveObject, useCoveSymbols } from './coveSprite.ts'

export type KeepsakeFigureProps = {
  kind: string
  id: string | number
  coveSeed: string | number
  /** 花才用得上：种下那天和今天（YYYY-MM-DD，服务端按用户时区给）。 */
  day?: string
  today?: string
  /** 边长，CSS 像素。默认 36。 */
  size?: number
  /** 夜里（海滩月见草合上）。 */
  night?: boolean
  /** 读屏名字；不给就隐身。 */
  label?: string
  className?: string
}

export function KeepsakeFigure({ kind, id, coveSeed, day, today, size = 36, night = false, label, className }: KeepsakeFigureProps) {
  useCoveSymbols()
  const a11y = label ? { role: 'img' as const, 'aria-label': label } : { 'aria-hidden': true as const }
  const cls = className ? `eqb-keepsake-figure ${className}` : 'eqb-keepsake-figure'
  if (kind === 'flower') {
    const { t } = day && today ? flowerGrowth(day, today) : { t: 1 }
    // 取景对准花头（36px 的小图看整株只剩一根线）：小苗连根一起看，长高了只看上半截。
    const tip = coveFlowerTip(coveSeed, id, t)
    const side = 60
    const x = tip.x - side / 2
    const y = Math.min(-side + 4, tip.y - (tip.spike ? 12 : 22))
    return (
      <svg className={cls} width={size} height={size} viewBox={`${x} ${y} ${side} ${side}`} {...a11y}>
        <rect x={x} y={y} width={side} height={side} rx={side * 0.22} fill={COVE.paleMint} />
        <CoveFlower coveSeed={coveSeed} id={id} t={t} night={night} />
      </svg>
    )
  }
  if (!isCoveObject(kind)) return null
  return (
    <svg className={cls} width={size} height={size} viewBox="0 0 240 240" {...a11y}>
      <rect width={240} height={240} rx={53} fill={COVE.paleMint} />
      <CoveObjectUse kind={kind} size={240} />
    </svg>
  )
}
