/**
 * 纪念物小图（共享组件 KeepsakeFigure，K2，2026-12-10；Owner 12-10 12:44 PT 同意新建）。
 *
 * 清单行里用：一件纪念物画成一个小方图。
 * - 花不在这里画：坡上的花用 field/CoveField.tsx 的 PlantFigure（BUB-574）。
 * - 石头、扇贝、海星、敲开的蛤：品牌定稿的生态物件（design/brand-2026-10-13/mascot/objects/）。
 * - 不认识的 kind（二期的巨藻、扁石还没画）返回 null，调用方照常排版。
 * 底下垫一块浅雾薄荷圆角底，和 PlantFigure 一致。
 * 只是装饰：默认对读屏隐身，名字由旁边的文字说；要单独出现时传 label。
 */
import { COVE } from './palette.ts'
import { CoveObjectUse } from './coveSymbols.tsx'
import { isCoveObject, useCoveSymbols } from './coveSprite.ts'

export type KeepsakeFigureProps = {
  kind: string
  /** 边长，CSS 像素。默认 36。 */
  size?: number
  /** 读屏名字；不给就隐身。 */
  label?: string
  className?: string
}

export function KeepsakeFigure({ kind, size = 36, label, className }: KeepsakeFigureProps) {
  useCoveSymbols()
  const a11y = label ? { role: 'img' as const, 'aria-label': label } : { 'aria-hidden': true as const }
  const cls = className ? `eqb-keepsake-figure ${className}` : 'eqb-keepsake-figure'
  if (!isCoveObject(kind)) return null
  return (
    <svg className={cls} width={size} height={size} viewBox="0 0 240 240" {...a11y}>
      <rect width={240} height={240} rx={53} fill={COVE.paleMint} />
      <CoveObjectUse kind={kind} size={240} />
    </svg>
  )
}
