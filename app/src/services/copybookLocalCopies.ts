// 关网页时还没存上的字帖，在本机留一份（BUB-630）。这里只管本机存取和「现在是谁」，补存在 copybookSaver.ts。
//
// - 一份字帖一条，写上是谁的。学校机房几个人共用一台电脑：只读自己的，退出登录时清掉自己的。
// - 留 14 天，比服务器认防重编号的 30 天短，过期的旧编号不会再拿去新建。
// - 每条有自己的 stamp，清的时候要对得上：另一个窗口后来写的，不会被这个窗口清掉。
import type { CopybookRecipe } from '../../../shared/copybook/copybookRecipe.mjs'

export type CopybookLocalCopy = {
  userId: string
  /** 还没建过的是 null，这时有 requestId：新建用的防重编号。 */
  documentId: string | null
  requestId: string | null
  revision: number
  /** 发出去了、没等到回信的那一份。 */
  uncertain: CopybookRecipe | null
  latest: CopybookRecipe
  /** 用这个编号发过的新建内容（指纹）：服务器上那份是其中之一，就还是自己的。 */
  created: string[]
  at: number
  stamp: string
}
/** 本机某一条的位置；清的时候用。 */
export type LocalCopyHandle = { key: string; stamp: string }

const PREFIX = 'eqb-copybook-unsaved:'
const SIGN_OUT_KEY = 'eqb-copybook-sign-out'
const KEEP_MS = 14 * 24 * 60 * 60 * 1000
/** 没有账号的本地开放模式。 */
export const OPEN_MODE_USER = 'local'

function storage(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage } catch { return null }
}

export const localCopyKey = (copy: Pick<CopybookLocalCopy, 'userId' | 'documentId' | 'requestId'>) =>
  `${PREFIX}${copy.userId}:${copy.documentId ?? `new-${copy.requestId}`}`
/** 别处改过、等人决定的那一份另放一处，不被之后的新改动盖掉。 */
export const keptCopyKey = (userId: string, documentId: string) => `${PREFIX}${userId}:${documentId}:kept`

function parse(text: string | null): CopybookLocalCopy | null {
  try {
    const copy = JSON.parse(text ?? 'null') as CopybookLocalCopy | null
    return copy && typeof copy.userId === 'string' && typeof copy.at === 'number' && typeof copy.stamp === 'string'
      && Array.isArray(copy.latest?.blocks) && (copy.documentId || copy.requestId) ? copy : null
  } catch { return null }
}

/** 存不下（满了、被禁用）就算了，返回 null：照常发请求，只是少一层保险。 */
export function writeLocalCopy(key: string, copy: CopybookLocalCopy): LocalCopyHandle | null {
  try {
    const store = storage()
    if (!store) return null
    store.setItem(key, JSON.stringify(copy))
    return { key, stamp: copy.stamp }
  } catch { return null }
}

/** 这个位置上是不是另一个窗口写的（stamp 不是自己的）。 */
export function foreignCopy(key: string, userId: string, own: LocalCopyHandle | null): CopybookLocalCopy | null {
  const copy = readLocalCopy(key, userId)
  return copy && copy.stamp !== own?.stamp ? copy : null
}

export function readLocalCopy(key: string, userId: string): CopybookLocalCopy | null {
  try {
    const copy = parse(storage()?.getItem(key) ?? null)
    return copy && copy.userId === userId && Date.now() - copy.at < KEEP_MS ? copy : null
  } catch { return null }
}

export function clearLocalCopy(handle: LocalCopyHandle) {
  try {
    const store = storage()
    if (store && parse(store.getItem(handle.key))?.stamp === handle.stamp) store.removeItem(handle.key)
  } catch { /* 清不掉就等过期。 */ }
}

function keys(prefix: string): string[] {
  try {
    const store = storage()
    return store ? Array.from({ length: store.length }, (_, index) => store.key(index) ?? '').filter(key => key.startsWith(prefix)) : []
  } catch { return [] }
}

/** 这个人还没建成的新字帖。 */
export function unsavedNewCopies(userId: string): Array<{ key: string; copy: CopybookLocalCopy }> {
  return keys(`${PREFIX}${userId}:new-`).flatMap((key) => {
    const copy = readLocalCopy(key, userId)
    return copy ? [{ key, copy }] : []
  })
}

function remove(list: string[]) {
  for (const key of list) try { storage()?.removeItem(key) } catch { /* 同上。 */ }
}
function removeExpired() {
  remove(keys(PREFIX).filter((key) => {
    try {
      const copy = parse(storage()?.getItem(key) ?? null)
      return !copy || Date.now() - copy.at >= KEEP_MS
    } catch { return false }
  }))
}
/** 字帖被本人删掉了。 */
export function removeCopiesOf(userId: string, documentId: string) {
  remove([localCopyKey({ userId, documentId, requestId: null }), keptCopyKey(userId, documentId)])
}

/** 自动保存那边挂上来的：settle 等路上的存完；stop 不再存，keep 为真时没存上的先留在本机。 */
type Saves = { settle: () => Promise<void>; stop: (userId: string, keep: boolean) => void }
let saves: Saves | null = null
let user: string | null = null

export const copybookUser = () => user ?? OPEN_MODE_USER

export function attachCopybookSaves(next: Saves) {
  saves = next
  if (typeof window === 'undefined') return
  // 别的窗口退出登录：这边没存上的也不再存、不再往本机留。
  window.addEventListener('storage', (event) => { if (event.key === SIGN_OUT_KEY && event.newValue) saves?.stop(event.newValue, false) })
}

/** App 告诉这里现在是谁。换了人，上一个人没存上的不能用这个人的登录去存。 */
export function setCopybookUser(next: string) {
  if (user === next) return
  if (user === null) removeExpired()
  else saves?.stop(user, true)
  user = next
}

/** 退出登录之前：把没存完的存完，最多等 2 秒。 */
export async function finishCopybookSaves() {
  await Promise.race([saves?.settle(), new Promise(resolve => setTimeout(resolve, 2000))])
}

/** 已经退出登录：这个人在本机留的全清掉，也告诉别的窗口。审核页不经过 App，没说过现在是谁，要自己带上。 */
export function signOutCopybooks(userId = copybookUser()) {
  saves?.stop(userId, false)
  remove(keys(`${PREFIX}${userId}:`))
  try {
    storage()?.setItem(SIGN_OUT_KEY, userId)
    storage()?.removeItem(SIGN_OUT_KEY)
  } catch { /* 通知不到时，别的窗口留下的那份也只有本人读得到。 */ }
}
