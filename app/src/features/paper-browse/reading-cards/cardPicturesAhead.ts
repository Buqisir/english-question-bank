// 小卡配图提前取（BUB-729）：停下来看的这一屏和上下各半屏里的标记，趁空闲先取它们的图，点开时图已经在。
// 不一次取整份卷；省流量时不提前取，点开再取。
import { readingCardPictureUrl } from '../../../services/readingCards.ts'
import { prefersSaveData } from '../listeningAudioSource.ts'

/** 滚动停下多久才取：一路滚过去的不取。 */
const SETTLE_MS = 300

export type CardPicture = { host: HTMLElement; picture: string }

const asked = new Set<string>()
function askFor(picture: string) {
  if (asked.has(picture)) return
  asked.add(picture)
  const image = new Image()
  image.fetchPriority = 'low'
  image.onerror = () => asked.delete(picture)
  image.src = readingCardPictureUrl(picture)
}

export function fetchPicturesNearby(pictures: readonly CardPicture[]): () => void {
  const pictureOf = new Map(pictures.map(({ host, picture }) => [host as Element, picture]))
  const near = new Set<string>()
  let settle = 0
  let idle = 0
  const ask = () => { if (!prefersSaveData()) near.forEach(askFor) }
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      const picture = pictureOf.get(target)
      if (!picture) continue
      if (isIntersecting) near.add(picture)
      else near.delete(picture)
    }
    window.clearTimeout(settle)
    settle = window.setTimeout(() => {
      // Safari 没有 requestIdleCallback：停下来就取。
      if (window.requestIdleCallback) idle = window.requestIdleCallback(ask, { timeout: 2_000 })
      else ask()
    }, SETTLE_MS)
  }, { rootMargin: '50% 0px' })
  for (const host of pictureOf.keys()) observer.observe(host)
  return () => {
    observer.disconnect()
    window.clearTimeout(settle)
    if (idle) window.cancelIdleCallback(idle)
  }
}
