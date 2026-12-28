// 页面这边用到的配方小工具（BUB-474）。生成和校验本身在 shared/deck。
import { createCanvasTextMeasurer } from '../../../../shared/deck/measure.mjs'
import { createBlankPage, deckPageKindOptions, generateDeckRecipe } from '../../../../shared/deck/generate.mjs'
import type { TextMeasurer } from '../../../../shared/deck/measure.d.mts'
import { hiddenAtStep, revealSteps } from '../../../../shared/deck/recipe.mjs'
import type { DeckPage, DeckPageKind, DeckRecipeV1, DeckSlide } from '../../../../shared/deck/recipe.d.mts'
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

const qrImages = new Map<string, string | null>()

/**
 * 「扫码回到题库」页的二维码（会加载导出代码块）。没有二维码图就不出扫码页，所以打开课件台时和题库数据一起取，
 * 结果按网址记住，开始页和「加一页」同步用 knownDeckQrImage 算可选页。
 */
export async function deckQrImage(source: DeckSource): Promise<string | null> {
  if (!source.qrUrl) return null
  if (qrImages.has(source.qrUrl)) return qrImages.get(source.qrUrl) ?? null
  let image: string | null
  try {
    const { loadDeckQrImage } = await import('./openmaic/exportDeps.ts')
    image = await loadDeckQrImage(source.qrUrl)
  } catch {
    image = null
  }
  qrImages.set(source.qrUrl, image)
  return image
}

/** 已取到的二维码图（没取过或取不到为 null）。 */
export function knownDeckQrImage(source: DeckSource): string | null {
  return source.qrUrl ? qrImages.get(source.qrUrl) ?? null : null
}

const shownAnswerViews = new WeakMap<DeckSlide, readonly string[]>()

/**
 * 「显示答案」时这一页要藏的元素：每题一页的四张讲解卡占同一个地方，照放映最后一步的样子只留一张。
 * 按 slide 记住结果，没改过的页引用不变，缩略图不用重画。
 */
export function hiddenWhenAnswersShown(page: DeckPage): readonly string[] {
  let hidden = shownAnswerViews.get(page.slide)
  if (!hidden) {
    hidden = hiddenAtStep(page, revealSteps(page).length)
    shownAnswerViews.set(page.slide, hidden)
  }
  return hidden
}

export async function generateDeck(source: DeckSource, kinds: readonly DeckPageKind[]): Promise<DeckRecipeV1> {
  const qrImage = kinds.includes('qr') ? await deckQrImage(source) : null
  return generateDeckRecipe(source, kinds, { measure: deckMeasure(), qrImage })
}

/** 开始页默认勾的那几类，直接生成（窄屏没有本机保存时的只读预览用）。 */
export function generateDefaultDeck(source: DeckSource): DeckRecipeV1 {
  const kinds = deckPageKindOptions(source, { measure: deckMeasure() }).filter(option => option.defaultSelected && option.kind !== 'qr').map(option => option.kind)
  return generateDeckRecipe(source, kinds, { measure: deckMeasure() })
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
