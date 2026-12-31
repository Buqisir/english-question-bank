// 课件的本机保存（BUB-474，规格第 1 节第 8 条）：存在这台电脑的浏览器里（IndexedDB），不存服务器。
// 一组题一份：键是 paperId + groupId。存不进去（隐私模式、空间满）时只是不保存，不打断老师。
import type { DeckRecipeV1 } from '../../../../shared/deck/recipe.d.mts'
import { validateDeckRecipe } from '../../../../shared/deck/recipe.mjs'

const DB_NAME = 'eqb-deck'
const STORE = 'recipes'

export type SavedDeck = { recipe: DeckRecipeV1; savedAt: number }

export function deckStoreKey(paperId: string, groupId: string) {
  return `${paperId}\u0000${groupId}`
}

let opening: Promise<IDBDatabase> | null = null

function openDeckDb(): Promise<IDBDatabase> {
  if (opening) return opening
  opening = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('indexedDB unavailable')); return }
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('indexedDB blocked'))
  })
  opening.catch(() => { opening = null })
  return opening
}

function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  return openDeckDb().then(db => new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(STORE, mode)
    const request = action(transaction.objectStore(STORE))
    transaction.oncomplete = () => resolve(request.result as T)
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  }))
}

// 关网页那一刻 IndexedDB 来不及写完（Chromium 实测 8 次全丢），localStorage 是当场写好的：先放那里，下次读时搬回来。
const closingKey = (key: string) => `eqb-deck-closing:${key}`

/** 网页正在关：当场留一份。放不下就算了，返回 false。 */
export function keepDeckOnClose(key: string, recipe: DeckRecipeV1): boolean {
  try {
    window.localStorage.setItem(closingKey(key), JSON.stringify({ recipe, savedAt: Date.now() } satisfies SavedDeck))
    return true
  } catch {
    return false
  }
}

function readKeptDeck(key: string): SavedDeck | null {
  try {
    const kept = JSON.parse(window.localStorage.getItem(closingKey(key)) ?? 'null') as SavedDeck | null
    return kept && validateDeckRecipe(kept.recipe).ok ? kept : null
  } catch {
    return null
  }
}

export async function readSavedDeck(key: string): Promise<SavedDeck | null> {
  const kept = readKeptDeck(key)
  const stored = await readStoredDeck(key)
  // 两边都有就用较新的：关网页时没放进去（空间满），留着的可能是更早一次的。
  if (!kept || (stored && stored.savedAt > kept.savedAt)) return stored
  // 写进 IndexedDB 后 writeSavedDeck 会清掉它；没写进去就留着，下次再搬。
  await writeSavedDeck(key, kept.recipe)
  return kept
}

async function readStoredDeck(key: string): Promise<SavedDeck | null> {
  try {
    const value = await run<SavedDeck | undefined>('readonly', store => store.get(key))
    // 旧格式或坏数据（比如 0 页）当没有保存，免得编辑器、放映拿到坏配方。
    return value && validateDeckRecipe(value.recipe).ok ? value : null
  } catch {
    return null
  }
}

/** 存一份；成功为 true。 */
export async function writeSavedDeck(key: string, recipe: DeckRecipeV1): Promise<boolean> {
  let savedAt = 0
  try {
    await run('readwrite', store => store.put({ recipe, savedAt: savedAt = Date.now() } satisfies SavedDeck, key))
  } catch {
    return false
  }
  // 写的这会儿网页正在关、又留了更新的一份：那份不能清。
  if ((readKeptDeck(key)?.savedAt ?? 0) > savedAt) return true
  try { window.localStorage.removeItem(closingKey(key)) } catch { /* 读不了 localStorage 的浏览器里也没放过。 */ }
  return true
}
