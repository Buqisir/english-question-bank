// 整卷页按需加载（BUB-332）：首页、登录页不再下载整卷页的代码块。
// 直接打开整卷页地址时 main.tsx 和 App 一起先拿这个代码块（不多等一轮）；拿到以后 App 里的 lazy 当场就能渲染，
// 不闪 Suspense 的占位（React 的 lazy 认同步回调的 thenable）。
import type { ComponentType } from 'react'

type PaperBrowseModule = typeof import('./PaperBrowsePage')
type PaperBrowseComponent = PaperBrowseModule['PaperBrowsePage']

let loaded: PaperBrowseModule | null = null
let loading: Promise<PaperBrowseModule> | null = null

export function loadPaperBrowsePage(): Promise<PaperBrowseModule> {
  loading ??= import('./PaperBrowsePage').then((module) => {
    loaded = module
    return module
  }, (error) => {
    loading = null
    throw error
  })
  return loading
}

/** 给 React.lazy 的工厂：已经拿到时回一个同步的 thenable。 */
export function paperBrowsePageForLazy(): Promise<{ default: ComponentType<Parameters<PaperBrowseComponent>[0]> }> {
  if (loaded) {
    const module = { default: loaded.PaperBrowsePage }
    return { then: (resolve: (value: typeof module) => unknown) => resolve(module) } as unknown as Promise<typeof module>
  }
  return loadPaperBrowsePage().then((module) => ({ default: module.PaperBrowsePage }))
}
