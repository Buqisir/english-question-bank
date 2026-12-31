// 字帖的自动保存（BUB-630）：把共用的 features/shared/autosave.ts 接到字帖接口上，加上关网页时本机留一份、
// 下次打开补存。编辑器离开后，没存完的在这里接着存；字帖列表读之前先等它们一下。
import { validateCopybookRecipe, type CopybookRecipe } from '../../../shared/copybook/copybookRecipe.mjs'
import { createAutosave } from '../features/shared/autosave.ts'
import {
  copybookCreateKey, createCopybookDocument, fetchCopybookDocument, saveCopybookDocument, sendCopybookOnClose, WorkshopConflictError,
} from './copybook.ts'
import {
  attachCopybookSaves, clearLocalCopy, copybookUser, foreignCopy, keptCopyKey, localCopyKey, readLocalCopy, removeCopiesOf,
  unsavedNewCopies, writeLocalCopy, type CopybookLocalCopy, type LocalCopyHandle,
} from './copybookLocalCopies.ts'
import { adoptRequestId, newIntent, requestIdFor } from './createOnce.ts'

export type CopybookRef = { id: string; revision: number }
export type CopybookSaver = ReturnType<typeof createSaver>
export type OpenedCopybook = {
  saver: CopybookSaver
  recipe: CopybookRecipe
  /** 上次关掉时没存上、之后别处又改过的那一份。换不换由人决定，这里不替他丢。 */
  kept: CopybookRecipe | null
}

/** 列表最多等路上的保存这么久；更慢的存完后由 onCopybookSaved 通知。 */
const SETTLE_MS = 4000

const live = new Set<CopybookSaver>()
const savedListeners = new Set<() => void>()
let closing = false

const normal = (recipe: CopybookRecipe) => validateCopybookRecipe(recipe).recipe
/** 内容的指纹，只用来认「是不是自己发过的那份」。 */
function fingerprint(recipe: CopybookRecipe): string {
  const text = JSON.stringify(normal(recipe))
  let a = 0xdeadbeef, b = 0x41c6ce57
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    a = Math.imul(a ^ code, 2654435761)
    b = Math.imul(b ^ code, 1597334677)
  }
  return `${text.length}-${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}`
}
const same = (a: CopybookRecipe, b: CopybookRecipe) => JSON.stringify(normal(a)) === JSON.stringify(normal(b))

/** owner 不给时，打开编辑器那一刻再定：不刷新页面就换了人时，渲染比「现在是谁」更新得早。 */
function createSaver(initial: { value: CopybookRecipe; ref: CopybookRef } | null, owner: string | null) {
  let userId = owner
  const mine = () => userId ??= copybookUser()
  const created = new Set<string>()
  const intent = newIntent()
  const requestId = () => requestIdFor(copybookCreateKey(intent))
  let onConflict: (() => void) | null = null
  let opened = 0
  let stopped = false
  let copy: LocalCopyHandle | null = null
  const autosave = createAutosave<CopybookRecipe, CopybookRef>({
    delayMs: 800, initial,
    onConflict: () => onConflict?.(),
    store: {
      async save(recipe, base) {
        if (base) {
          const document = await saveCopybookDocument(base.id, recipe, base.revision).catch((error: unknown) => {
            // 连接断在半路时浏览器会自己把同一个请求再发一遍，第二遍撞上的是自己刚存的那一版。
            if (error instanceof WorkshopConflictError && same(error.document.recipe, recipe)) return error.document
            throw error
          })
          return { ref: { id: document.id, revision: document.revision } }
        }
        created.add(fingerprint(recipe))
        const { document, replayed } = await createCopybookDocument(recipe, intent, mine())
        // 拿回的是上一次建好的那份（那次的回信丢了），里面可能还是旧内容。
        return { ref: { id: document.id, revision: document.revision }, stale: replayed && !same(document.recipe, recipe) }
      },
      async check(sent, base) {
        // 新建用同一个防重编号重发就是，不会多建。
        if (!base) return { kind: 'unsaved' }
        const document = await fetchCopybookDocument(base.id)
        const ref = { id: document.id, revision: document.revision }
        if (same(document.recipe, sent)) return { kind: 'saved', ref }
        return document.revision === base.revision ? { kind: 'unsaved' } : { kind: 'changed', ref }
      },
      conflict: error => error instanceof WorkshopConflictError ? { id: error.document.id, revision: error.document.revision } : null,
    },
  })
  autosave.subscribe(() => {
    if (autosave.getState().status !== 'saved') return
    if (copy) { clearLocalCopy(copy); copy = null }
    if (opened) return
    live.delete(saver)
    for (const listener of [...savedListeners]) listener()
  })

  const saver = {
    autosave, mine,
    /** 本机那一条是不是这个正在存的留的。 */
    holds: (key: string) => copy?.key === key,
    /** 编辑器打开着。返回的函数是离开：没存完的在后台接着存。 */
    open(conflicted: () => void) {
      mine()
      opened += 1
      onConflict = conflicted
      live.add(saver)
      const leave = autosave.start()
      return () => {
        opened -= 1
        if (opened) return
        onConflict = null
        leave()
        if (!autosave.unsaved()) live.delete(saver)
      }
    },
    /** 接着存本机留下的那一份；存上后才清掉它。 */
    resume(recipe: CopybookRecipe, handle: LocalCopyHandle) {
      listen()
      if (copy && copy.key !== handle.key) clearLocalCopy(copy)
      copy = handle
      live.add(saver)
      autosave.change(recipe)
      return autosave.flush()
    },
    /** 在本机留一份没存上的。 */
    keepCopy() {
      const left = stopped ? null : autosave.unsaved()
      if (!left) return
      const next: CopybookLocalCopy = {
        userId: mine(), documentId: left.ref?.id ?? null, requestId: left.ref ? null : requestId(), revision: left.ref?.revision ?? 0,
        uncertain: left.uncertain, latest: left.value, created: left.ref ? [] : [...created], at: Date.now(), stamp: newIntent(),
      }
      // 两个窗口都没存上同一份：先写的那份另放，不直接盖掉。
      const other = left.ref && foreignCopy(localCopyKey(next), mine(), copy)
      if (other) setAside(other, localCopyKey(next), left.ref!.id)
      const written = writeLocalCopy(localCopyKey(next), next)
      if (!written) return
      if (copy && copy.key !== written.key) clearLocalCopy(copy)
      copy = written
    },
    /** 网页要关了：本机留一份，再趁关之前发一次。 */
    close() {
      const left = stopped ? null : autosave.unsaved()
      if (!left) return
      if (!left.ref) created.add(fingerprint(left.value))
      saver.keepCopy()
      if (sendCopybookOnClose(left.value, left.ref, requestId, mine())) autosave.assumeSent()
    },
    stop() {
      stopped = true
      autosave.cancel()
      live.delete(saver)
    },
  }
  return saver
}

let listening = false
function listen() {
  if (listening || typeof window === 'undefined') return
  listening = true
  // 切到后台：马上存，也先留一份，手机上可能就此被系统关掉。关网页时 pagehide 在前，那之后不再发普通请求。
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden' || closing) return
    for (const saver of live) { saver.keepCopy(); void saver.autosave.flush() }
  })
  window.addEventListener('pagehide', () => {
    closing = true
    for (const saver of live) saver.close()
  })
  window.addEventListener('pageshow', () => { closing = false })
}

export function newCopybookSaver(): CopybookSaver {
  listen()
  return createSaver(null, null)
}

export async function openCopybook(documentId: string): Promise<OpenedCopybook> {
  listen()
  const userId = copybookUser()
  const kept = () => readLocalCopy(keptCopyKey(userId, documentId), userId)?.latest ?? null
  // 刚离开、还没存完就又打开：接着用那一个，屏幕上是最新的。
  const going = [...live].find(saver => saver.mine() === userId && saver.autosave.getState().ref?.id === documentId)
  const left = going?.autosave.unsaved()
  if (going && left) {
    void going.autosave.flush()
    return { saver: going, recipe: left.value, kept: kept() }
  }

  // 404 也不清本机那份：可能只是登录的人刚换了。本人删掉时由 forgetCopybook 清，其余等过期。
  const document = await fetchCopybookDocument(documentId)
  const recipe = normal(document.recipe)
  const saver = createSaver({ value: recipe, ref: { id: document.id, revision: document.revision } }, userId)
  const key = localCopyKey({ userId, documentId, requestId: null })
  const copy = readLocalCopy(key, userId)
  if (!copy) return { saver, recipe, kept: kept() }
  if (same(recipe, copy.latest)) clearLocalCopy({ key, stamp: copy.stamp })
  else if (document.revision === copy.revision || (copy.uncertain && same(recipe, copy.uncertain))) {
    const latest = normal(copy.latest)
    void saver.resume(latest, { key, stamp: copy.stamp })
    return { saver, recipe: latest, kept: kept() }
  } else setAside(copy, key, documentId)
  return { saver, recipe, kept: kept() }
}

/** 别处改过：另放一处，等人决定。放不下就留在原处。 */
function setAside(copy: CopybookLocalCopy, key: string, documentId: string) {
  if (writeLocalCopy(keptCopyKey(copy.userId, documentId), { ...copy, documentId, requestId: null })) clearLocalCopy({ key, stamp: copy.stamp })
}

/** 人选了换成留着的那一份。putBack：又撤销了，那一份照旧留在本机。 */
export function takeKeptCopy(saver: CopybookSaver, documentId: string): { recipe: CopybookRecipe; putBack: () => boolean } | null {
  const key = keptCopyKey(saver.mine(), documentId)
  const copy = readLocalCopy(key, saver.mine())
  if (!copy) return null
  const recipe = normal(copy.latest)
  void saver.resume(recipe, { key, stamp: copy.stamp })
  return { recipe, putBack: () => writeLocalCopy(key, { ...copy, stamp: newIntent() }) !== null }
}

/** 上次关网页时还没建成的新字帖：用原来的编号在后台建好，列表里就看得见。 */
async function createLeftBehind() {
  const userId = copybookUser()
  for (const { key } of unsavedNewCopies(userId)) {
    // 前一条可能等了很久，这一条已经存好清掉或又更新了：发之前重新读。
    const copy = readLocalCopy(key, userId)
    if (!copy) continue
    // 换了人就停；这个窗口里还在存的，由它自己存，不拿本机的旧内容去补。
    if (copybookUser() !== userId) return
    if ([...live].some(saver => saver.holds(key))) continue
    const handle = { key, stamp: copy.stamp }
    const intent = `left:${copy.requestId}`
    try {
      adoptRequestId(copybookCreateKey(intent), copy.requestId!)
      const { document, replayed } = await createCopybookDocument(copy.latest, intent, userId)
      if (!replayed || same(document.recipe, copy.latest)) clearLocalCopy(handle)
      else if (copy.created?.includes(fingerprint(document.recipe))) {
        await createSaver({ value: normal(document.recipe), ref: { id: document.id, revision: document.revision } }, userId)
          .resume(normal(copy.latest), handle)
      } else setAside(copy, key, document.id)
    } catch (error) {
      // 建成过、后来被删了：不再建。其余的留着，下次再试。
      if ((error as { code?: string } | null)?.code === 'CREATE_REQUEST_GONE') clearLocalCopy(handle)
    }
  }
}

let creating: Promise<void> | null = null
export function resumeNewCopybooks(): Promise<void> {
  creating ??= createLeftBehind().finally(() => { creating = null })
  return creating
}

/** 等路上的保存落定，最多 4 秒：列表读到的就是最新的名字，慢的时候也不一直等。 */
export async function settleCopybookSaves() {
  if (typeof window === 'undefined') return
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    Promise.all([resumeNewCopybooks(), ...[...live].map(saver => saver.autosave.flush())]),
    new Promise((resolve) => { timer = setTimeout(resolve, SETTLE_MS) }),
  ])
  clearTimeout(timer)
}

/** 离开编辑器以后才存上的：列表该重新读一次。 */
export function onCopybookSaved(listener: () => void) {
  savedListeners.add(listener)
  return () => { savedListeners.delete(listener) }
}

/** 字帖被本人删掉了：没存完的不用再存。 */
export function forgetCopybook(documentId: string) {
  for (const saver of [...live]) if (saver.autosave.getState().ref?.id === documentId) saver.stop()
  removeCopiesOf(copybookUser(), documentId)
}

attachCopybookSaves({
  settle: async () => { await Promise.all([...live].map(saver => saver.autosave.flush())) },
  stop: (userId, keep) => {
    for (const saver of [...live]) if (saver.mine() === userId) {
      if (keep) saver.keepCopy()
      saver.stop()
    }
  },
})
