// 小卡标题的汉字。标题用卷面的宋体粗体，可卷面只取自己用到的字，粗体又是一片约 90 KB 按需取：
// 开了卡才取，一张要等四五片，等的时候汉字是后备字体。所以服务器把一份卷的标题字切成一个小字体，跟小卡一起取。
import { titleFontChars } from '../../../../../shared/reading-cards/cards.mjs'
import { apiFetch } from '../../../services/httpClient.ts'
import { ensurePaperFontRuns } from '../../../shared-ui/papersurface/paperFontLoader.ts'

const FAMILY = 'EQB Card Title'
const ready = new Set<string>()
const pending = new Map<string, { chars: readonly string[]; load: Promise<void> }>()
/** 开卡时最多等标题字体这么久，再不到就取分片。 */
const WAIT_MS = 1_500

/** 取一份卷的标题字体。取不到不报错，开卡时按卷面字体的分片补。 */
export function loadCardTitleFont(url: string, titles: readonly string[]) {
  const chars = titleFontChars(titles)
  if (pending.has(url) || chars.every(char => ready.has(char))) return
  const load = (async () => {
    const response = await apiFetch(url, { signal: AbortSignal.timeout(10_000) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const face = await new FontFace(FAMILY, await response.arrayBuffer(), {
      weight: '700', unicodeRange: chars.map(char => `U+${char.codePointAt(0)!.toString(16)}`).join(','),
    }).load()
    document.fonts.add(face)
    for (const char of chars) ready.add(char)
  })().catch(() => {}).finally(() => pending.delete(url))
  pending.set(url, { chars, load })
}

/** 开卡时：标题字体还在路上就等它，它没有的字再取卷面字体的分片。 */
export async function ensureCardTitleFont(title: string) {
  const missing = titleFontChars([title]).filter(char => !ready.has(char))
  const coming = [...pending.values()].filter(({ chars }) => missing.some(char => chars.includes(char))).map(({ load }) => load)
  if (coming.length) await Promise.race([Promise.all(coming), new Promise(resolve => setTimeout(resolve, WAIT_MS))])
  const text = [...title].filter(char => !ready.has(char)).join('')
  await ensurePaperFontRuns([{ text, bold: true, italic: false }]).catch(() => {})
}
