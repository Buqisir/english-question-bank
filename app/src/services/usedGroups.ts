// 找题「不看用过的」（BUB-807）：本人用过的题组。怎样算用过由服务器定（server/used-groups/usedGroups.mjs），
// 这里只管取和查。每次打开找题页都重新取（刚导出完回来要算上），取的时候先用上一份；换账号就丢掉。
import { useCallback, useEffect, useState } from 'react'
import { currentAuthGenerationNumber, onAuthChange } from '../auth/session.ts'
import { apiFetch, apiErrorFromResponse, readJsonResponse } from './httpClient'
import type { UsedGroups } from '../concierge/filters'

export type UsedGroupsState = { status: 'loading' | 'ready' | 'error'; used: UsedGroups }

// 记着是哪一次登录取的：换了人但没收到登录广播时（靠窗口聚焦才发现），代号也会变，旧的一份就不作数。
let last: { generation: number; used: UsedGroups } | null = null
const lastUsed = (): UsedGroups => (last?.generation === currentAuthGenerationNumber() ? last.used : null)
const reloaders = new Set<() => void>()
let watching = false

function watchAuth() {
  if (watching) return
  watching = true
  onAuthChange(() => {
    last = null
    for (const reload of reloaders) reload()
  })
}

async function fetchUsedGroups(): Promise<UsedGroups> {
  const response = await apiFetch('/api/used-groups')
  if (!response.ok) throw await apiErrorFromResponse(response)
  const body = await readJsonResponse<{ groupIds: string[]; paperIds: string[] }>(response)
  return { groupIds: new Set(body.groupIds), paperIds: new Set(body.paperIds) }
}

export function useUsedGroups(): UsedGroupsState & { reload: () => void } {
  const [state, setState] = useState<UsedGroupsState>(() => {
    const used = lastUsed()
    return { status: used ? 'ready' : 'loading', used }
  })
  const reload = useCallback(() => {
    const generation = currentAuthGenerationNumber()
    const current = () => generation === currentAuthGenerationNumber()
    fetchUsedGroups().then(
      used => {
        // 取的中途换了账号：这份是上一个人的，不用。
        if (!current()) return
        last = { generation, used }
        setState({ status: 'ready', used })
      },
      () => {
        if (!current()) return
        const used = lastUsed()
        setState({ status: used ? 'ready' : 'error', used })
      },
    )
  }, [])
  useEffect(() => {
    watchAuth()
    // 换了账号：上一个人的先清掉，再取新的。
    const restart = () => { setState({ status: 'loading', used: null }); reload() }
    reloaders.add(restart)
    reload()
    return () => { reloaders.delete(restart) }
  }, [reload])
  return { ...state, reload }
}
