// 课件的自动保存（BUB-630）：共用的 features/shared/autosave.ts 接到本机的 IndexedDB 上。
// 没有别的人会改这一份，所以没有版本号，也没有冲突；写不进去就隔一阵再试。
import type { DeckRecipeV1 } from '../../../../shared/deck/recipe.d.mts'
import { validateDeckRecipe } from '../../../../shared/deck/recipe.mjs'
import { createAutosave } from '../shared/autosave.ts'
import { keepDeckOnClose, readSavedDeck, writeSavedDeck, type SavedDeck } from './deckLocalStore.ts'

/** 超过上限的课件：重试没有用，等下一次改动。message 是给老师看的话。 */
export class DeckOverLimitError extends Error {}

const NOT_WRITTEN = '课件没能保存在这台电脑上'

export type DeckSaver = ReturnType<typeof createDeckSaver>

/** 每组题只有一个在存：重新打开时，上一次没写进去、还在重试的那个让位，它没存上的由新的接着存。 */
const live = new Map<string, DeckSaver>()

/** 上一次打开时改的，到现在还没写进这台电脑。 */
export const hasUnsavedDeck = (storeKey: string) => Boolean(live.get(storeKey)?.autosave.unsaved())

/** 打开这组题时用的那一份：还没写进去的最新，其次才是本机存着的。 */
export async function readLatestDeck(storeKey: string): Promise<SavedDeck | null> {
  // 先看内存里的：等读完本机再看，后台可能刚好补存成功，手上拿的却是补存之前读到的旧稿。
  const recipe = live.get(storeKey)?.last()
  return recipe ? { recipe, savedAt: Date.now() } : readSavedDeck(storeKey)
}

let listening = false
/** 离开编辑器、还在后台重试的也管：关网页时一样当场留一份。 */
function listen() {
  if (listening) return
  listening = true
  window.addEventListener('pagehide', () => {
    for (const [storeKey, saver] of live) {
      const recipe = saver.last()
      if (recipe) keepDeckOnClose(storeKey, recipe)
    }
  })
  // 手机上切到后台可能就此被关掉，不再有 pagehide。
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') for (const saver of live.values()) void saver.autosave.flush()
  })
}

export function createDeckSaver(storeKey: string, saved: DeckRecipeV1 | null) {
  let onSaved: ((recipe: DeckRecipeV1) => void) | null = null
  let onProblem: ((message: string | null) => void) | null = null
  const accept = (recipe: DeckRecipeV1) => {
    const check = validateDeckRecipe(recipe)
    if (!check.ok) { onProblem?.(check.message); throw new DeckOverLimitError(check.message) }
    onSaved?.(recipe)
  }
  const autosave = createAutosave<DeckRecipeV1, true>({
    delayMs: 600, initial: saved && { value: saved, ref: true },
    store: {
      async save(recipe) {
        accept(recipe)
        if (!await writeSavedDeck(storeKey, recipe)) { onProblem?.(NOT_WRITTEN); throw new Error(NOT_WRITTEN) }
        onProblem?.(null)
        return { ref: true }
      },
      outcome: error => error instanceof DeckOverLimitError ? 'refused' : 'unknown',
    },
  })
  /** 还没存上、又没超限的最后一版。 */
  const last = () => {
    const left = autosave.unsaved()
    try { if (left) accept(left.value) } catch { return null }
    return left && left.value
  }
  const saver = {
    autosave, last,
    open(callbacks: { onSaved: (recipe: DeckRecipeV1) => void; onProblem: (message: string | null) => void }) {
      listen()
      if (live.get(storeKey) !== saver) live.get(storeKey)?.autosave.cancel()
      live.set(storeKey, saver)
      onSaved = callbacks.onSaved
      onProblem = callbacks.onProblem
      const leave = autosave.start()
      return () => {
        // 不等路上那一笔，直接再写一次：IndexedDB 按先后写，马上又打开时读到的是这一版。
        const recipe = last()
        if (recipe) void writeSavedDeck(storeKey, recipe)
        onSaved = null
        onProblem = null
        leave()
      }
    },
  }
  return saver
}
