/**
 * 记住哪些「第一次用到」提示已经看过（H5，docs/cuts/ui-hint-layers/spec.md 第 2 节）。
 *
 * - 记在本机 localStorage（键 eqb-seen-tips-v1，值是 id 列表）。学生多数没有账号，换设备会再看到一次，可以接受。
 * - 读写不了（隐私模式、被禁用）时当成都看过：不出提示，不报错。
 * - 同一时刻全站只出一条：第一条关掉，排着的下一条才出。
 */

import { useCallback, useSyncExternalStore } from 'react'
import type { FirstUseTipId } from './firstUseTips.ts'

export const SEEN_TIPS_STORAGE_KEY = 'eqb-seen-tips-v1'

type Snapshot = { seen: ReadonlySet<string>; storageOk: boolean; active: string | null }

const listeners = new Set<() => void>()
const waiting: string[] = []
let snapshot: Snapshot | null = null

function readSeen(): Snapshot {
  try {
    const raw = window.localStorage.getItem(SEEN_TIPS_STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    const ids = Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
    return { seen: new Set(ids), storageOk: true, active: null }
  } catch {
    return { seen: new Set(), storageOk: false, active: null }
  }
}

function current(): Snapshot {
  if (!snapshot) snapshot = typeof window === 'undefined' ? { seen: new Set(), storageOk: false, active: null } : readSeen()
  return snapshot
}

function emit(next: Snapshot) {
  snapshot = next
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function markSeen(id: string) {
  const state = current()
  const seen = new Set(state.seen)
  seen.add(id)
  try {
    window.localStorage.setItem(SEEN_TIPS_STORAGE_KEY, JSON.stringify([...seen]))
  } catch {
    // 写不进去也照样关掉，本次会话里不再出。
  }
  const index = waiting.indexOf(id)
  if (index >= 0) waiting.splice(index, 1)
  const nextActive = state.active === id ? (waiting.find((waitingId) => !seen.has(waitingId)) ?? null) : state.active
  emit({ ...state, seen, active: nextActive })
}

/** 想出一条提示：没人在出就轮到它，否则排队。 */
function request(id: string) {
  const state = current()
  if (!state.storageOk || state.seen.has(id) || state.active === id) return
  if (state.active === null) {
    emit({ ...state, active: id })
    return
  }
  if (!waiting.includes(id)) waiting.push(id)
}

/** 不想出了（条件不成立、组件卸载）：让出位置，但不算看过。 */
function release(id: string) {
  const index = waiting.indexOf(id)
  if (index >= 0) waiting.splice(index, 1)
  const state = current()
  if (state.active !== id) return
  emit({ ...state, active: waiting.find((waitingId) => !state.seen.has(waitingId)) ?? null })
}

export function useSeenTips() {
  const state = useSyncExternalStore(subscribe, current, current)
  return {
    /** 这条该不该出现在屏幕上（没看过、轮到它）。 */
    isShowing: useCallback((id: FirstUseTipId) => state.active === id && !state.seen.has(id), [state]),
    hasSeen: useCallback((id: FirstUseTipId) => !state.storageOk || state.seen.has(id), [state]),
    request: request as (id: FirstUseTipId) => void,
    release: release as (id: FirstUseTipId) => void,
    markSeen: markSeen as (id: FirstUseTipId) => void,
  }
}

/** 测试用：清掉内存里的状态，下次重新读 localStorage。 */
export function resetSeenTipsForTest() {
  snapshot = null
  waiting.length = 0
}
