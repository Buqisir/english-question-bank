import { apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'
import type { PracticeUnit } from './practiceUnits'

/**
 * 题本里每段材料练过几次、上次错几题（听力题本规划 D：题本页改读服务器进度，换设备不丢）。
 * 数据来自数据底座的派生表 unit_state（GET /api/listening-progress/units?notebookId=，接口约定 v2）。
 * 页面只依赖这里的形状；以后题本条目改成一个单元一行（题本收所有题型），只改这一层。
 */
export type UnitProgress = {
  /** 核对过几次（一次练习算一次）。 */
  sessions: number
  lastAt: string | null
  /** 上一次核对：几题、错几题。 */
  lastTotal: number
  lastWrongs: number
}

/**
 * 读这本题本每段材料的进度，按题本条目 id 给（同一段的几题拿到同一份）。
 * 读不到（未登录、接口还没上线、网络）时返回 null，页面照常显示，只是不带进度。
 */
export async function readUnitProgress(notebookId: string, signal?: AbortSignal): Promise<Map<string, UnitProgress> | null> {
  try {
    const search = new URLSearchParams({ notebookId })
    const response = await apiFetchKeepingNetworkErrors(`/api/listening-progress/units?${search}`, { cache: 'no-store', signal })
    if (!response.ok) return null
    const body = await response.json() as { units?: Record<string, Partial<UnitProgress>>; items?: Record<string, string> }
    const result = new Map<string, UnitProgress>()
    for (const [itemId, key] of Object.entries(body.items ?? {})) {
      const value = body.units?.[key]
      if (!value) continue
      result.set(itemId, {
        sessions: Number(value.sessions) || 0, lastAt: value.lastAt ?? null,
        lastTotal: Number(value.lastTotal) || 0, lastWrongs: Number(value.lastWrongs) || 0,
      })
    }
    return result
  } catch {
    return null
  }
}

/** 一段材料的进度：按它第一题的条目 id 取（没录音的单题也一样）。 */
export const unitProgressOf = (progress: ReadonlyMap<string, UnitProgress>, unit: PracticeUnit) =>
  progress.get(unit.items[0]?.id ?? '')

/** 刚核对完：不等服务器，先把这一次记上（发件箱会补发，服务器下次读到的也是这样）。 */
export function withCheck(previous: UnitProgress | undefined, total: number, wrongs: number, at: string): UnitProgress {
  return { sessions: (previous?.sessions ?? 0) + 1, lastAt: at, lastTotal: total, lastWrongs: wrongs }
}

/** 题单行里的一句：没练过 / 练过 2 次 · 上次全对 / 练过 1 次 · 上次错 2 题。 */
export function unitProgressLabel(progress: UnitProgress | undefined) {
  if (!progress?.sessions) return '没练过'
  const last = progress.lastWrongs ? `上次错 ${progress.lastWrongs} 题` : '上次全对'
  return `练过 ${progress.sessions} 次 · ${last}`
}
