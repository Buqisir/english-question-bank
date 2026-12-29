// 小卡标题的汉字（BUB-728）：把一份卷所有标题用到的粗体字切成一个小字体，跟小卡一起取。
// 切字体在 worker 里做：头一次要读整个字体，在主线程上会卡住全站 0.2–0.7 秒（BUB-712）。
// 卷面的粗体按需分片，一片约 90 KB；标题常用生僻一点的字，一张卡要等四五片，等的时候先画成后备字体。切好的一份通常几 KB 到 50 KB。
import { createHash } from 'node:crypto'
import { paperFontFaces } from '../../shared/papersurface/paperFonts.mjs'
import { titleFontChars } from '../../shared/reading-cards/cards.mjs'
import { createSupervisedWorker } from '../workers/supervisedWorker.mjs'

const FACE = paperFontFaces.find(({ family, weight }) => family === 'EQB Source Han Serif' && weight === '700')
const VERSION = 1

const codepointsOf = cards => titleFontChars(cards.map(({ title }) => title)).map(char => char.codePointAt(0))

/** 这几张卡的标题字体的编号：字一样编号就一样。没有要用它的字是 null。 */
export function titleFontId(cards) {
  const codes = codepointsOf(cards)
  return codes.length ? createHash('sha256').update(JSON.stringify([VERSION, FACE.sha256, codes])).digest('hex').slice(0, 32) : null
}

// 线程新起时切一次要多等 0.2 秒以上；生产上隔一两分钟就有人取，停早了几乎次次新起。
const IDLE_MS = 10 * 60_000
const cutting = new Map()
let worker = null
let idleTimer = null

function cut(codepoints) {
  clearTimeout(idleTimer)
  worker ??= createSupervisedWorker({ url: new URL('./titleFontWorker.mjs', import.meta.url), name: 'title-font', label: '标题字体' })
  return worker.request('cut', [FACE.sha256, codepoints])
}

/** 停掉 worker，等它退出；下一次切字体会再起一个。 */
export async function closeTitleFontWorker() {
  clearTimeout(idleTimer)
  const ending = worker
  worker = null
  await ending?.stop()
}

/** 这几张卡的标题字体。同一个编号同时来的请求只切一次。 */
export function titleFontBytes(cards) {
  const id = titleFontId(cards)
  if (!cutting.has(id)) {
    cutting.set(id, cut(codepointsOf(cards)).then(bytes => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)).finally(() => {
      cutting.delete(id)
      if (cutting.size === 0) {
        idleTimer = setTimeout(() => void closeTitleFontWorker(), IDLE_MS)
        idleTimer.unref()
      }
    }))
  }
  return cutting.get(id)
}
