/**
 * 品牌生态物件（石头、扇贝、海星、敲开的蛤、海胆）做成一份 <symbol> 精灵图，整页只插一次，
 * CoveScene 和 KeepsakeFigure 用 <use href> 引用。不插就每个小图都内联一份（扇贝一件约 13 KB）。
 */
import { coveSymbolId, isCoveObject } from './coveSprite.ts'

/** 在一块 svg 里放一件物件（左上角 0,0，边长 size）。不认识的 kind 什么也不画。 */
export function CoveObjectUse({ kind, size }: { kind: string; size: number }) {
  if (!isCoveObject(kind)) return null
  return <use href={`#${coveSymbolId(kind)}`} width={size} height={size} />
}
