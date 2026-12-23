// 课件的自动保存（BUB-630）：共用的 features/shared/autosave.ts 接到本机的 IndexedDB 上。
// 没有别的人会改这一份，所以没有版本号，也没有冲突；写不进去就隔一阵再试。
import type { DeckRecipeV1 } from '../../../../shared/deck/recipe.d.mts'
import { validateDeckRecipe } from '../../../../shared/deck/recipe.mjs'
import { createAutosave } from '../shared/autosave.ts'
import { keepDeckOnClose, writeSavedDeck } from './deckLocalStore.ts'

/** 超过上限的课件：重试没有用，等下一次改动。message 是给老师看的话。 */
export class DeckOverLimitError extends Error {}

const NOT_WRITTEN = '课件没能保存在这台电脑上'

export type DeckSaver = ReturnType<typeof createDeckSaver>

/** 每组题只有一个在存：重新打开时，上一次没写进去、还在重试的那个让位，免得旧稿盖掉新稿。 */
const live = new Map<string, DeckSaver>()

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
  const onHide = () => {
    const recipe = last()
    if (recipe) keepDeckOnClose(storeKey, recipe)
  }
  // 手机上切到后台可能就此被关掉，不再有 pagehide。
  const onHidden = () => { if (document.visibilityState === 'hidden') void autosave.flush() }
  const saver = {
    autosave,
    open(callbacks: { onSaved: (recipe: DeckRecipeV1) => void; onProblem: (message: string | null) => void }) {
      if (live.get(storeKey) !== saver) live.get(storeKey)?.autosave.cancel()
      live.set(storeKey, saver)
      onSaved = callbacks.onSaved
      onProblem = callbacks.onProblem
      const leave = autosave.start()
      window.addEventListener('pagehide', onHide)
      document.addEventListener('visibilitychange', onHidden)
      return () => {
        window.removeEventListener('pagehide', onHide)
        document.removeEventListener('visibilitychange', onHidden)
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
