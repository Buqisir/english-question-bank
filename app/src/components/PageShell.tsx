/**
 * 页面壳（全站过渡一期，BUB-499；方案 BUB-498 规矩 R1「壳不动」、R2「先回应，后等待」，Owner 2026-12-11 定「全按建议」）。
 *
 * 原来每个页面各包一层 <Suspense fallback={空白}>，按需加载的那一段整页连顶栏都是空的（线上首页到个人空间约 1 秒）。
 * 现在：
 * 1. App 只有一个常驻的 Suspense 边界（PageShellBoundary），换页走 React 的过渡更新（startTransition）：
 *    已经显示的页面不会退回占位，新页的代码没到之前旧页（连同它的顶栏）留着。
 * 2. 过渡在等时，旧页的正文立刻变淡（html[data-page-pending]，「状态」角色 120ms），100ms 内有回应；
 *    等过 --wait-show-delay（300ms）还没好，换成新页的壳：新页的顶栏 + 空的正文栏（PageShellPlaceholder），
 *    新页自己的灰块照它自己的门槛出。等待和淡入的两段在 pageShellMotion.ts（快速刷新要求组件文件只导出组件）。
 * 3. 新页画出来时正文 120ms 淡入，不位移（fadeInPageContent，「出现」角色；减少动态效果时照样淡入）。
 *
 * 顶栏的位置不在这里管：AppTopbar 一律对齐宽档 1200（D3），换页不横移。
 */

import { Suspense, type ReactNode } from 'react'
import { pageColumnProps, type PageWidth } from '../shared-ui/pageColumnProps.ts'
import { WaitDots } from '../shared-ui/WaitDots.tsx'
import './pageShell.css'

/** 唯一的路由边界。所有页面都挂在它下面，换页时它一直在（已显示的内容在过渡更新里不会退回 fallback）。 */
export function PageShellBoundary({ fallback, children }: { fallback: ReactNode; children: ReactNode }): ReactNode {
  return <Suspense fallback={fallback}>{children}</Suspense>
}

/**
 * 新页的壳：调用处画新页的顶栏（和页面自己画的同一套属性），这里给正文栏占位。
 * 正文栏只在页标题的位置放一组等待点（壳出现时已经过了 300ms 门槛，Fable 验收第一轮），带 aria-busy 和读屏的一句；
 * 新页挂上后自己的灰块照它自己的门槛出，不在这里另画一套通用灰块（尺寸对不上会跳）。
 * width 不传 = 纸面页（整卷、草稿卷），正文由调用处给 className（和页面自己的首屏同一个容器）。
 */
export function PageShellPlaceholder({ topbar, width, className, label, root }: {
  topbar: ReactNode
  width?: PageWidth
  className?: string
  label: string
  /** 页面自己的根容器类名（整卷 paper-browse-page）；null = 页面本来就不包一层（草稿卷）；不传用 app-shell。 */
  root?: string | null
}): ReactNode {
  const mainProps = width ? pageColumnProps(width, className) : { className }
  const body = <>
    {topbar}
    <main {...mainProps} aria-busy="true" data-page-shell-placeholder="">
      {/* main 地标照旧，读屏的「正在打开」放在里面的 status 里（审查意见）。 */}
      <div role="status">
        <span className="visually-hidden">{label}</span>
        <WaitDots className="page-shell-wait" />
      </div>
    </main>
  </>
  return root === null ? body : <div className={root ?? 'app-shell'}>{body}</div>
}
