// 从讲评栏录音稿打开的分析卡放在哪（BUB-723）。和讲评栏一样宽，不挡旁边正对着看的卷面。
// 依次让：先滚录音稿和讲评栏；还放不下，卡往上移，盖住原句（卡里有整句），刚好放下就停；
// 移到栏头下面仍放不下，工具行以下的整块在卡里滚，底边停在半行字上，看得出下面还有。
const GAP = 12
/** 量之前先按常见的高留。 */
const USUAL = 336
/** 头几下字和标签还在排；过了就定住，点「难点」「收短」或标签时卡不上下跳。 */
const SETTLE = 250

const scrolls = (element: Element) => element.scrollHeight > element.clientHeight && /auto|scroll/.test(getComputedStyle(element).overflowY)

function reserveRoom(range: Range, list: Element, room: number) {
  const row = range.getBoundingClientRect()
  const top = list.getBoundingClientRect().top + 4
  const missing = row.bottom + room - window.innerHeight
  if (row.top < top || missing > 0) list.scrollTop += Math.min(row.top - top, Math.max(missing, 0))
  let panel = list.parentElement
  while (panel && !scrolls(panel)) panel = panel.parentElement
  const left = range.getBoundingClientRect().bottom + room - window.innerHeight
  // 栏头钉在上面，别把句子滚到它底下。
  if (panel && left > 0) panel.scrollTop += Math.max(0, Math.min(left, list.getBoundingClientRect().top - panel.getBoundingClientRect().top - 72))
}

/** 不超过 limit 的高里，底边落在一行字正中的最大一个。 */
function halfLine(card: HTMLElement, limit: number) {
  const frame = card.getBoundingClientRect()
  // 开卡的那一下是从小放大的，量到的要还原。
  const scale = frame.width / card.offsetWidth || 1
  let best = 0
  for (const part of card.querySelectorAll('.sa-sentence, .sa-translation-body')) {
    const range = document.createRange()
    range.selectNodeContents(part)
    for (const box of range.getClientRects()) {
      const middle = (box.top + box.height / 2 - frame.top) / scale + card.scrollTop
      if (middle <= limit && middle > best) best = middle
    }
  }
  return best > limit * .6 ? Math.floor(best) : limit
}

export function placeTranscriptCard(floating: HTMLElement, range: Range, transcript: Element) {
  const head = transcript.closest('.paper-browse-lecture-panel, .eqb-docked-sheet')?.querySelector('.paper-browse-lecture-head')
  let settled = false
  let lift = 0
  const setLimit = (height: number) => floating.style.setProperty('--sa-available-height', `${height}px`)
  const highest = () => Math.max(GAP, (head?.getBoundingClientRect().bottom ?? 0) + 4)
  const measure = () => {
    if (settled) return
    const card = floating.querySelector<HTMLElement>('.paper-sentence-analysis')
    const limit = Math.floor(window.innerHeight - GAP - highest())
    if (card) {
      const hidden = [card, ...card.querySelectorAll('.sa-analysis-scroll, .sa-translation')].reduce((sum, part) => sum + part.scrollHeight - part.clientHeight, 0)
      const long = card.offsetHeight + hidden > limit + 1
      floating.toggleAttribute('data-long', long)
      setLimit(long ? halfLine(card, limit) : limit)
      reserveRoom(range, transcript, card.offsetHeight + hidden + 2 * GAP)
    }
  }
  floating.setAttribute('data-narrow', '')
  setLimit(Math.floor(window.innerHeight - GAP - highest()))
  reserveRoom(range, transcript, USUAL + 2 * GAP)
  const observer = new ResizeObserver(measure)
  observer.observe(floating)
  // 截住以后外框不再变，里面的标签晚一步才排好，也要跟着重量。
  for (const part of floating.querySelectorAll('.sa-sentence-wrap, .sa-translation')) observer.observe(part, { box: 'border-box' })
  let timer = 0
  const settle = () => {
    settled = false
    window.clearTimeout(timer)
    measure()
    timer = window.setTimeout(() => {
      settled = true
      // 之后卡再长高，也只长到窗口底边。
      if (!floating.hasAttribute('data-long')) setLimit(Math.floor(window.innerHeight - GAP - floating.getBoundingClientRect().top))
    }, SETTLE)
  }
  settle()
  window.addEventListener('resize', settle)
  return {
    /** 句子下面的位置，放不下就往上让。 */
    top(below: number) {
      if (!settled) lift = Math.max(0, below - Math.max(highest(), Math.min(below, window.innerHeight - GAP - floating.offsetHeight)))
      return below - lift
    },
    stop() {
      observer.disconnect()
      window.clearTimeout(timer)
      window.removeEventListener('resize', settle)
      floating.removeAttribute('data-narrow')
      floating.removeAttribute('data-long')
      floating.style.removeProperty('--sa-available-height')
    },
  }
}
