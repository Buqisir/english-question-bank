import { useLayoutEffect, useRef, useState } from 'react'

// 冷启动的启动壳（BUB-332）：獭石标志从水里浮上来，之后跟着水起伏（BUB-583）。index.html 里有一份一模一样的静态标记，
// 入口代码还没到时就显示；入口代码到了、登录还在核对时 AuthGate 渲染这一份。两份要一起改。
// 动画写在图里（public/brand/scenes/boot.svg，scripts/brand/scenes.mjs 合成），减少动态效果时换 still/ 那张。
// 样式只在 index.css（入口样式，首屏就有）：整块等 --wait-show-delay（300ms）再出，出了以后至少留 --wait-min-visible（AuthGate 等）。
//
// index.html 那一份还在页面上时，把它的图原样接过来，不另画一张：另画的话门槛从头数、浮出来再演一遍，
// 标志会消失 0.3 秒又重新浮一次（2026-12-22 逐帧看到的）。

let staticMark: { node: HTMLElement; elapsed: number | null } | null = null

/** 页面上还有 index.html 那一份就记下来。门槛还在走就记走了多久；动画已经结束说明早就出来了。 */
function claimStaticMark() {
  const node = document.querySelector<HTMLElement>('[data-boot-static]')
  if (!node) return false
  const reveal = node.getAnimations().find((animation) => animation.playState !== 'finished')
  staticMark = { node, elapsed: reveal ? Number(reveal.currentTime ?? 0) : null }
  return true
}

function moveStaticMark(host: HTMLElement) {
  if (!staticMark) return
  const { node, elapsed } = staticMark
  node.removeAttribute('data-boot-static')
  if (elapsed === null) node.style.animation = 'none'
  else node.style.animationDelay = `calc(var(--wait-show-delay) - ${elapsed}ms)`
  host.replaceChildren(node)
}

export function AppBootShell({ label = '正在打开獭石' }: { label?: string }) {
  const [claimed] = useState(claimStaticMark)
  const host = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (claimed && host.current) moveStaticMark(host.current)
  }, [claimed])

  return (
    <div className="auth-gate-loading app-boot-shell" role="status" aria-busy="true">
      <span className="visually-hidden">{label}</span>
      {claimed ? <div ref={host} /> : (
        <div className="app-boot-shell-body" aria-hidden="true">
          <picture>
            <source media="(prefers-reduced-motion: reduce)" srcSet="/brand/scenes/still/boot.svg" />
            <img className="app-boot-shell-mark" src="/brand/scenes/boot.svg" alt="" />
          </picture>
        </div>
      )}
    </div>
  )
}
