/**
 * 场景图（BUB-583）：空白页、长等待和开站用的那一组画，EmptyState、OtterWait 和「今天复习完了」共用。
 *
 * 文件在 app/public/brand/scenes/，由 scripts/brand/scenes.mjs 合成，动画写在 SVG 里，页面不带播放器。
 * 系统开了「减少动态效果」时换 still/ 里的静止版：放在 <img> 里的 SVG 读不到这个设置（Chromium 实测 2026-12-22），
 * 只能由 <picture> 在外面换。图是装饰，对读屏隐藏。
 */

import { useState } from 'react'
import { sceneFile } from './sceneFiles.ts'
import './emptyState.css'

export type SceneName =
  // 整页是空的，各画各的事
  | 'draft' | 'copybook' | 'words' | 'mistakes' | 'listening' | 'saved'
  // 做完了；没找到
  | 'done' | 'not-found'
  // 没打开；已经不在了（贝壳，不放獭獭）
  | 'offline' | 'gone'
  // 要等好几秒；开站
  | 'wait' | 'boot'

export function SceneArt({ scene }: { scene: SceneName }) {
  // 画上去以后不再换地址，换了动画会从头来。
  const [files, setFiles] = useState(() => ({ scene, moving: sceneFile(scene), still: sceneFile(scene, true) }))
  if (files.scene !== scene) setFiles({ scene, moving: sceneFile(scene), still: sceneFile(scene, true) })
  return (
    <picture className="eqb-scene" data-scene-name={scene} aria-hidden="true">
      <source media="(prefers-reduced-motion: reduce)" srcSet={files.still} />
      <img src={files.moving} alt="" draggable={false} />
    </picture>
  )
}
