// 词汇难度（獭獭词典第二档）：全部可见题组的课标词覆盖率和档位，一次取全表，整页共用一份。
// 服务器第一次算要几秒，那时回 503 带 Retry-After；隔几秒再取，最多三次。索引没启用的 503 不带 Retry-After，不重试
// （不然首页一直有请求，也白等）。取不到就当没有这一维（找题不出这行、详情页不出标签）。
// 员工和普通读者看到的表不一样，登录、退出（含别的标签页）后丢掉缓存，正在用的页面重取。
import { useEffect, useState } from 'react'
import { onAuthChange } from '../auth/session.ts'
import { apiFetch, readJsonResponse } from './httpClient'
import type { VocabBand } from '../concierge/filters'

export type GroupDifficulty = { coverage: number; band: VocabBand }
export type GroupDifficultyMap = ReadonlyMap<string, GroupDifficulty>

const RETRY_MS = 4000
const RETRIES = 3
let pending: Promise<GroupDifficultyMap | null> | null = null
const reloaders = new Set<() => void>()
let watching = false

function watchAuth() {
  if (watching) return
  watching = true
  onAuthChange(() => {
    pending = null
    for (const reload of reloaders) reload()
  })
}

async function load(): Promise<GroupDifficultyMap | null> {
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, RETRY_MS))
    const response = await apiFetch('/api/paper-dictionary/group-difficulty').catch(() => null)
    if (!response) return null
    // 不用的响应也要把正文读完，不然浏览器一直算它在途（首页永远等不到 networkidle，e2e 会超时）。
    if (!response.ok) await response.text().catch(() => '')
    if (response.status === 503 && response.headers.get('retry-after')) continue
    if (!response.ok) return null
    const body = await readJsonResponse<{ groups?: Record<string, GroupDifficulty> }>(response).catch(() => null)
    return new Map(Object.entries(body?.groups ?? {}))
  }
  return null
}

export function fetchGroupDifficulty(): Promise<GroupDifficultyMap | null> {
  // 失败的结果不留：下次打开页面再试。
  watchAuth()
  if (pending) return pending
  const current: Promise<GroupDifficultyMap | null> = load().then(value => {
    if (!value && pending === current) pending = null
    return value
  })
  pending = current
  return current
}

export function useGroupDifficulty(): GroupDifficultyMap | null {
  const [value, setValue] = useState<GroupDifficultyMap | null>(null)
  useEffect(() => {
    let live = true
    // 每次取都记下是第几次，身份变了重取时，旧身份那次晚到的结果不覆盖新的。
    let ticket = 0
    const fetchNow = () => {
      const mine = ++ticket
      fetchGroupDifficulty().then(map => { if (live && mine === ticket) setValue(map) })
    }
    const reload = () => { setValue(null); fetchNow() }
    reloaders.add(reload)
    fetchNow()
    return () => { live = false; reloaders.delete(reload) }
  }, [])
  return value
}
