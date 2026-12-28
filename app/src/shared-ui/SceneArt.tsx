/**
 * 场景图（BUB-583）：空白页、长等待和开站用的那一组画，EmptyState、OtterWait 和「今天复习完了」共用。
 *
 * 文件在 app/public/brand/scenes/，由 scripts/brand/scenes.mjs 合成，动画写在 SVG 里，页面不带播放器。
 * 系统开了「减少动态效果」时换 still/ 里的静止版：放在 <img> 里的 SVG 读不到这个设置（Chromium 实测 2026-12-22），
 * 只能由 <picture> 在外面换。图是装饰，对读屏隐藏。
 */

import './emptyState.css'

export type SceneName =
  // 整页是空的，各画各的事
  | 'draft' | 'copybook' | 'words' | 'mistakes' | 'listening' | 'saved'
  // 讲评栏开着、还没点题（BUB-739 样稿）
  | 'lecture'
  // 做完了；没找到
  | 'done' | 'not-found'
  // 没打开；已经不在了（贝壳，不放獭獭）
  | 'offline' | 'gone'
  // 要等好几秒；开站
  | 'wait' | 'boot'

export function SceneArt({ scene }: { scene: SceneName }) {
  return (
    <picture className="eqb-scene" data-scene-name={scene} aria-hidden="true">
      <source media="(prefers-reduced-motion: reduce)" srcSet={`/brand/scenes/still/${scene}.svg`} />
      <img src={`/brand/scenes/${scene}.svg`} alt="" draggable={false} />
    </picture>
  )
}
