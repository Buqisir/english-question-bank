// 词汇难度（獭獭词典第二档）：全部可见题组的课标词覆盖率和档位，一次取全表，整页共用一份。
// 服务器第一次算要几秒，那时回 503；隔几秒再取，最多三次。取不到就当没有这一维（找题不出这行、详情页不出标签）。
import { useEffect, useState } from 'react'
import { apiFetch, readJsonResponse } from './httpClient'
import type { VocabBand } from '../concierge/filters'

export type GroupDifficulty = { coverage: number; band: VocabBand }
export type GroupDifficultyMap = ReadonlyMap<string, GroupDifficulty>

const RETRY_MS = 4000
const RETRIES = 3
let pending: Promise<GroupDifficultyMap | null> | null = null

async function load(): Promise<GroupDifficultyMap | null> {
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, RETRY_MS))
    const response = await apiFetch('/api/paper-dictionary/group-difficulty').catch(() => null)
    if (!response) return null
    if (response.status === 503) continue
    if (!response.ok) return null
    const body = await readJsonResponse<{ groups?: Record<string, GroupDifficulty> }>(response).catch(() => null)
    return new Map(Object.entries(body?.groups ?? {}))
  }
  return null
}

export function fetchGroupDifficulty(): Promise<GroupDifficultyMap | null> {
  // 失败的结果不留：下次打开页面再试。
  pending ??= load().then(value => {
    if (!value) pending = null
    return value
  })
  return pending
}

export function useGroupDifficulty(): GroupDifficultyMap | null {
  const [value, setValue] = useState<GroupDifficultyMap | null>(null)
  useEffect(() => {
    let live = true
    fetchGroupDifficulty().then(map => { if (live) setValue(map) })
    return () => { live = false }
  }, [])
  return value
}
