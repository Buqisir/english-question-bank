import type { SceneName } from './SceneArt.tsx'

const pathOf = (scene: SceneName, still: boolean) => `/brand/scenes/${still ? 'still/' : ''}${scene}.svg`

/** 先取好的，留在内存里（一张十来 KB，不收）。 */
const kept = new Map<string, string>()
const asked = new Set<string>()

/** 场景图的地址；still 是减少动态效果时用的静止版。先取好的给内存里的那份。 */
export const sceneFile = (scene: SceneName, still = false) => kept.get(pathOf(scene, still)) ?? pathOf(scene, still)

/** 马上要用的场景图先取好，换到那一页时直接在，断了网也有。取不到没关系，页面照常自己取。 */
export function preloadScene(scene: SceneName) {
  const path = pathOf(scene, window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  if (asked.has(path)) return
  asked.add(path)
  fetch(path).then(response => {
    if (!response.ok) throw new Error(String(response.status))
    return response.blob()
  }).then(blob => { kept.set(path, URL.createObjectURL(blob)) }).catch(() => { asked.delete(path) })
}
