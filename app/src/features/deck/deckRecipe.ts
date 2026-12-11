// 页面这边用到的配方小工具（BUB-474）。生成和校验本身在 shared/deck。
import { createCanvasTextMeasurer } from '../../../../shared/deck/measure.mjs'
import { createBlankPage, deckPageKindOptions, generateDeckRecipe } from '../../../../shared/deck/generate.mjs'
import type { TextMeasurer } from '../../../../shared/deck/measure.d.mts'
import type { DeckPageKind, DeckRecipeV1 } from '../../../../shared/deck/recipe.d.mts'
import type { DeckSource } from '../../../../shared/deck/source.d.mts'

let measurer: TextMeasurer | null = null

/** 浏览器里的文字测量（canvas），整页共用一个。 */
export function deckMeasure(): TextMeasurer {
  measurer ??= createCanvasTextMeasurer()
  return measurer
}

export function defaultDeckTitle(source: DeckSource) {
  return `${source.paperTitle} · ${source.groupTitle} 讲评`
}

export function generateDeck(source: DeckSource, kinds: readonly DeckPageKind[]): DeckRecipeV1 {
  return generateDeckRecipe(source, kinds, { measure: deckMeasure() })
}

/** 开始页默认勾的那几类，直接生成（窄屏没有本机保存时的只读预览用）。 */
export function generateDefaultDeck(source: DeckSource): DeckRecipeV1 {
  const kinds = deckPageKindOptions(source, { measure: deckMeasure() }).filter(option => option.defaultSelected).map(option => option.kind)
  return generateDeck(source, kinds)
}

/** 从空白开始：一页空白页。 */
export function blankDeck(source: DeckSource): DeckRecipeV1 {
  return {
    schemaVersion: 1,
    tool: 'deck',
    title: defaultDeckTitle(source),
    source: { kind: 'question-group', paperId: source.paperId, groupId: source.groupId, fingerprint: source.fingerprint },
    pages: [createBlankPage()],
  }
}

/** 建议的文件名会去掉不允许的字符；这里只给下载用。 */
export function downloadBlob(data: Blob | Uint8Array, fileName: string) {
  const blob = data instanceof Blob ? data : new Blob([data as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
}
