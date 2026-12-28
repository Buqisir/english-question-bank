/**
 * 空状态：页面本来就空的时候，一张图、一句说明、可选的一个动作（构件厂，2026-11-14；
 * 设计记录 design/components-2026-11-13/migrate-empty/README.md；2026-12-22 BUB-583 换成场景图）。
 *
 * 照 DESIGN.md §5「Empty states」：桌色底、不放白卡片（Owner 2026-11-13 选 B），图在上，一句话在中间，动作在最下面。
 *
 * 放什么图由「空的是什么」定（BRAND.md §7 第 133 条，Owner 2026-12-22 点头）：
 * - 整页是空的：scene 选这一页的事（草稿卷、字帖、生词本、错题、听力、已保存的 PDF），獭獭正在做那件事。
 * - 做完了（今天的词复习完）：done。找题没找到：not-found，獭獭从卡片上沿探出来。
 * - 没打开、没连上：offline，合着的扇贝，带一个重试；已经不在了：gone，空的贝壳。出错时不放獭獭。
 * - 页面里的一小块空着（筛选没结果、这一类没有、还在整理）：不给图，只写一句话。
 * 做题、读卷、编辑的时候都不出（整卷页空着的讲评栏是例外，用 OtterBoard，第 138 条）。要加新的画面先改那一条，再在 scripts/brand/scenes.mjs 里加一张。
 *
 * 「没找到」是一张卡片：卡片边就是水面（BRAND.md 第 31 条），獭獭从卡片上沿露出水面以上那一截。
 * 只有这一种用卡片，所以不单开 surface 选项，由 scene 决定。
 *
 * 动作只演一次就停（第 118 条）。图是装饰，读屏只读那句话和动作。
 */

import type { HTMLAttributes, Ref } from 'react'
import { EmptyIllustration, type EmptyIllustrationKind } from '../components/EmptyIllustration'
import { Button } from './Button.tsx'
import { SceneArt, type SceneName } from './SceneArt.tsx'
import './emptyState.css'

export type EmptyStateScene = Exclude<SceneName, 'wait' | 'boot'>

/** 原语插图（BRAND.md §5.2）。spot-paper.svg ← design/brand-2026-10-13/illustration/spot-paper.svg，逐字节一样。 */
export type EmptyStatePrimitive = 'paper'

const PRIMITIVE_SRC: Record<EmptyStatePrimitive, string> = {
  paper: '/brand/spot-paper.svg',
}

/** 场景图、平涂插图、原语插图选一样；都不给就只有文字（页面里的一小块空着）。 */
export type EmptyStateArt =
  | { scene?: EmptyStateScene; illustration?: undefined; primitive?: undefined }
  | { illustration: EmptyIllustrationKind; scene?: undefined; primitive?: undefined }
  | { primitive: EmptyStatePrimitive; scene?: undefined; illustration?: undefined }

export type EmptyStateAction = {
  label: string
  onClick: () => void
  /** primary 雾薄荷主键（默认，空态里「现在最该点的那一下」）；strong 墨字透明底，
   *  给原来就是一条墨色文字链接的出路（「没找到」的「返回浏览全部 N 套卷」）。 */
  tone?: 'primary' | 'strong'
}

export type EmptyStateProps = Omit<HTMLAttributes<HTMLDivElement>, 'children'> &
  EmptyStateArt & {
    /** 一句说明，照 DESIGN.md §9「空态指向第一动作，宁缺勿假」。 */
    children: string
    /** 可选的一个动作，用 Button 大号（36）。 */
    action?: EmptyStateAction
    ref?: Ref<HTMLDivElement>
  }

export function EmptyState({ scene, illustration, primitive, children, action, className, ref, ...rest }: EmptyStateProps) {
  const art = scene ?? (primitive ? `primitive-${primitive}` : illustration ? 'illustration' : 'none')
  return (
    <div
      ref={ref}
      className={className ? `eqb-empty-state ${className}` : 'eqb-empty-state'}
      data-art={art}
      data-scene={scene ? '' : undefined}
      {...rest}
    >
      {art !== 'none' && (
        <span className="eqb-empty-state-art" aria-hidden="true">
          {scene ? <SceneArt scene={scene} /> : primitive ? (
            <img className="eqb-empty-state-primitive" src={PRIMITIVE_SRC[primitive]} alt="" draggable={false} />
          ) : illustration ? (
            <EmptyIllustration kind={illustration} />
          ) : null}
        </span>
      )}
      <p className="eqb-empty-state-text">{children}</p>
      {action && (
        <Button tone={action.tone ?? 'primary'} size="lg" className="eqb-empty-state-action" onClick={action.onClick}>
          {action.label}
        </Button>
      )}
    </div>
  )
}
