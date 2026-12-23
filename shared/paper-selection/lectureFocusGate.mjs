const DEFAULT_DOUBLE_CLICK_WAIT_MS = 500
const DEFAULT_DRAG_THRESHOLD_PX = 4

export function createLectureFocusGate({
  now = () => Date.now(),
  doubleClickWaitMs = DEFAULT_DOUBLE_CLICK_WAIT_MS,
  dragThresholdPx = DEFAULT_DRAG_THRESHOLD_PX,
  isNonCollapsedSelection = () => false,
} = {}) {
  let pointer = null
  let pending = null
  let suppressUntil = 0
  const waitMs = Number.isFinite(doubleClickWaitMs) && doubleClickWaitMs >= 0
    ? doubleClickWaitMs
    : DEFAULT_DOUBLE_CLICK_WAIT_MS

  const isTouch = () => pointer?.pointerType === 'touch'

  function cancelPending() {
    if (!pending) return
    if (typeof pending.cancel === 'function') pending.cancel()
    pending = null
  }

  function suppress(ms = waitMs) {
    cancelPending()
    suppressUntil = Math.max(suppressUntil, now() + ms)
  }

  return {
    doubleClickWaitMs: waitMs,
    pointerDown(event) {
      if (event?.button != null && event.button !== 0) return
      const at = now()
      const isSecond = Boolean(
        pointer
        && at - pointer.downAt <= waitMs
        && Math.abs((event?.clientX ?? 0) - pointer.x) <= dragThresholdPx * 2
        && Math.abs((event?.clientY ?? 0) - pointer.y) <= dragThresholdPx * 2,
      )
      pointer = {
        x: event?.clientX ?? 0,
        y: event?.clientY ?? 0,
        downAt: at,
        dragging: false,
        isSecond,
        pointerType: event?.pointerType || 'mouse',
      }
      if (!isSecond) return
      // 触屏连点不一定选中词（选词靠长按），第二下不能直接当双击丢掉，只重新计时，到点时真选中了词才不换题。
      // 也不能先撤掉第一下：第二次按下可能是接着滑动滚屏，不会再来 click（BUB-622）。
      if (isTouch()) pending?.restart()
      else suppress(waitMs)
    },
    pointerMove(event) {
      if (!pointer) return
      // 手指滑动是滚屏，浏览器自己不再发 click；手指轻微抖动仍是点，不能按拖选压掉（BUB-622）。
      if (isTouch()) return
      if (event?.buttons === 0) return
      const dx = (event?.clientX ?? pointer.x) - pointer.x
      const dy = (event?.clientY ?? pointer.y) - pointer.y
      if ((dx * dx) + (dy * dy) >= dragThresholdPx * dragThresholdPx) {
        pointer.dragging = true
        suppress(50)
      }
    },
    pointerUp() {},
    selectionChanged() {
      if (isNonCollapsedSelection()) suppress(50)
    },
    cancelPending,
    /**
     * immediate：点了题卷面不会挪（电脑上讲评栏停靠或抽屉），单击就换讲评，不等双击窗口。
     * 双击查词的第一下照样换到这道题（双击是单击再加查词，两步不冲突，见 BUB-522 跟进），
     * 第二下和拖选仍然压掉。触屏照旧等：手机上选题会升起讲评面板、卷面跟着走。
     * 触屏上只有真选中了词才不换题，连点和抖动都照点题算。
     *
     * @returns {{ action: 'apply' } | { action: 'suppress' } | { action: 'defer', waitMs: number }}
     */
    arbitrateLectureFocus({ source = 'pointer', immediate = false } = {}) {
      if (source === 'keyboard') {
        cancelPending()
        return { action: 'apply' }
      }
      const at = now()
      if (at < suppressUntil) return { action: 'suppress' }
      if (pointer?.dragging || (pointer?.isSecond && !isTouch())) return { action: 'suppress' }
      if (isNonCollapsedSelection()) {
        suppress(50)
        return { action: 'suppress' }
      }
      if (!pointer || at - pointer.downAt > waitMs + 50) {
        return { action: 'apply' }
      }
      if (immediate && !isTouch()) {
        cancelPending()
        return { action: 'apply' }
      }
      return { action: 'defer', waitMs }
    },
    scheduleDeferred(apply, schedule = (fn, ms) => setTimeout(fn, ms), unschedule = (id) => clearTimeout(id)) {
      cancelPending()
      const start = () => schedule(() => {
        pending = null
        if (now() < suppressUntil) return
        if (isNonCollapsedSelection()) return
        apply()
      }, waitMs)
      let id = start()
      pending = {
        cancel() {
          unschedule(id)
        },
        restart() {
          unschedule(id)
          id = start()
        },
      }
    },
  }
}
