// 「我的进展」的数据形状和挑最弱一类的规则（单放一个文件：组件文件只导出组件，快速刷新才认得出）。
// 形状 = server/listening-rec/progress.mjs listeningProgress 的返回值。

export type StemTypeProgress = { id: string; label: string; attempted: number; correct: number }
export type ListeningProgress = { attempted: number; correct: number; stemTypes: StemTypeProgress[] }

export const SKILL_BAR_MIN_ATTEMPTS = 5
const WEAK_BELOW = 0.8

/** 最该回去看的一类：做够了、做对不到八成、正确率最低；一样低时取做过多的。没有就是 null。 */
export function weakestStemType(stemTypes: StemTypeProgress[]): StemTypeProgress | null {
  let weakest: StemTypeProgress | null = null
  for (const item of stemTypes) {
    if (item.attempted < SKILL_BAR_MIN_ATTEMPTS || item.correct >= item.attempted) continue
    const ratio = item.correct / item.attempted
    if (ratio >= WEAK_BELOW) continue
    const best = weakest ? weakest.correct / weakest.attempted : Infinity
    if (ratio < best || (ratio === best && weakest && item.attempted > weakest.attempted)) weakest = item
  }
  return weakest
}
