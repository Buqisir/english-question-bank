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

export async function readSavedDeck(key: string): Promise<SavedDeck | null> {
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
  try {
    await run('readwrite', store => store.put({ recipe, savedAt: Date.now() } satisfies SavedDeck, key))
    return true
  } catch {
    return false
  }
}
