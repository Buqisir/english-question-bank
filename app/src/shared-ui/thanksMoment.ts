// 致谢时刻的文案和「当天第一次」记录（ThanksMoment.tsx 用；单独放一个文件，组件文件只导出组件）。
export type ThanksKind = 'report' | 'fixed' | 'rating' | 'shared'
export type ThanksFigure = 'scallop' | 'flower' | 'starfish'

/** 三种贡献各递一样东西（规划线程 12-10 建议，待 Owner 挑稿定）：纠错和修好=扇贝、评价=小花、题集第一次被拿去用=海星。 */
export const THANKS_FIGURE_FOR_KIND: Record<ThanksKind, ThanksFigure> = {
  report: 'scallop',
  fixed: 'scallop',
  rating: 'flower',
  shared: 'starfish',
}

/**
 * 轮换的感谢语：具体说出这次贡献的用处，不堆感叹号、不夸张（方案「文案」一行）。
 * 不写「獭獭说」，AI 不自称（BRAND.md §1.3）。
 */
export const THANKS_LINES: Record<ThanksKind, readonly string[]> = {
  report: [
    '收到，我们会核对这道题',
    '谢谢，核对后会把它改好',
    '记下了，修好会在「今天」里告诉你',
    '谢谢你替后面做这套卷的人把关',
  ],
  fixed: [
    '改好了，谢谢你指出来',
    '这处已经改好，谢谢你',
    '修好了，后面的人不会再被它绊住',
  ],
  rating: [
    '谢谢，下一位老师选卷时会看到你的判断',
    '收到，你的判断会帮别人选卷',
    '谢谢，选卷的人会参考这一票',
  ],
  shared: [
    '你的题集第一次被人拿去用了',
    '有人拿你的题集去用了，谢谢分享',
  ],
}

/** 这次真的递了一件纪念物进小海湾时，感谢语下面加的一行（人文关怀 K1）。只陈述，不带数字、不引导去看。 */
export const THANKS_KEPT_IN_COVE = '收进小海湾了'

/** 按种子取一句；同一种子总是同一句（调用处可传报告编号，测试里稳定）。 */
export function thanksLine(kind: ThanksKind, seed: string | number = Date.now()): string {
  const lines = THANKS_LINES[kind]
  const text = String(seed)
  let hash = 0
  for (let index = 0; index < text.length; index += 1) hash = (hash * 31 + text.charCodeAt(index)) >>> 0
  return lines[hash % lines.length]
}

const STORAGE_PREFIX = 'eqb.thanks.full.'

function localDay(now = new Date()) {
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

/**
 * 今天这一类是不是第一次：是就记下并返回 true（演完整版），不是返回 false（静态）。
 * 本机存不了（隐私模式）时当第一次，演一遍也无妨。
 */
export function claimThanksFullToday(kind: ThanksKind, now = new Date()): boolean {
  const key = `${STORAGE_PREFIX}${kind}`
  const today = localDay(now)
  try {
    if (window.localStorage.getItem(key) === today) return false
    window.localStorage.setItem(key, today)
  } catch {
    return true
  }
  return true
}

export function prefersReducedMotion() {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** 动画总长（卡片入场 + 东西升起），演完叫 onPlayed。和 thanksMoment.css 里一致。 */
export const THANKS_PLAY_MS = 1000
/** 浮着的那种停多久自己退。 */
export const THANKS_FLOAT_STAY_MS = 4200
