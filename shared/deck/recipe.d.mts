// 课件配方 v1（课件台一期，BUB-473）。规格：/mnt/project-files/openmaic-research/deck-phase1-spec.md 第 5 节。

/** 画布：和 @openmaic/dsl 一致，1000 × 562.5，所有块绝对定位。 */
export declare const DECK_CANVAS: Readonly<{ width: 1000; height: 562.5; ratio: 0.5625 }>
export declare const DECK_SCHEMA_VERSION: 1
/** 配方上限：单份序列化后 ≤ 2.5 MB、≤ 80 页。 */
export declare const DECK_LIMITS: Readonly<{ maxBytes: 2621440; maxPages: 80 }>

export type DeckPageKind =
  | 'cover' | 'structure' | 'passage' | 'question' | 'paraphrase' | 'distractor'
  | 'sentence' | 'vocab' | 'grammar' | 'qr' | 'text' | 'blank'
export declare const DECK_PAGE_KINDS: readonly DeckPageKind[]

/**
 * 页面元素。结构和 @openmaic/dsl 的 PPTElement 相同；shared/deck 不依赖 dsl 包，这里只写用得到的字段，
 * 其余字段原样保留（适配层把 DeckSlide 当作 dsl 的 Slide 交给编辑器和导出）。
 */
export type DeckElement = {
  id: string
  type: 'text' | 'shape' | 'table' | 'line' | 'image' | string
  left: number
  top: number
  width: number
  height: number
  rotate?: number
  [key: string]: unknown
}

/** 一页画布，即 @openmaic/dsl 的 Slide（viewportSize 1000、viewportRatio 0.5625）。 */
export type DeckSlide = {
  id: string
  viewportSize: 1000
  viewportRatio: 0.5625
  theme: Record<string, unknown>
  background?: Record<string, unknown>
  elements: DeckElement[]
  [key: string]: unknown
}

/**
 * 生成来源：一页是从题组的哪部分生成的。kind 和页面 kind 相同；
 * part 是同一类里的第几页（原文分页、语法每页几句、干扰项表分页），从 0 起；
 * questionId 只有 question、distractor（单题）页有。
 */
export type DeckPageRef = {
  kind: Exclude<DeckPageKind, 'text' | 'blank'>
  part?: number
  questionId?: string
}

export type DeckPage = {
  /** 页 id，配方内唯一（复制一页要换新 id，用 newDeckPageId）。 */
  id: string
  kind: DeckPageKind
  /** 生成来的页有；老师自己加的文字页、空白页为 null。 */
  origin: { ref: DeckPageRef; fingerprint: string } | null
  slide: DeckSlide
  /**
   * 放映和导出时「先藏后显」的元素 id，按点击顺序排。
   * 生成的答案元素 id 是 `g:<角色>:<序号>`；答案角色的序号就是点击步数：同一 <序号> 的元素一次点击一起出现，
   * 序号小的先出现。不是生成格式的 id 各自成一步，排在最后。
   */
  answerElementIds: string[]
  /** 讲课备注（纯文字，导出为 PowerPoint 的备注）。 */
  notes: string
}

export type DeckSourceRef = {
  kind: 'question-group'
  paperId: string
  groupId: string
  /** 生成时题组内容的指纹（见 source.d.mts 的 deckSourceFingerprint）。 */
  fingerprint: string
}

export type DeckRecipeV1 = {
  schemaVersion: 1
  tool: 'deck'
  title: string
  source: DeckSourceRef
  pages: DeckPage[]
}

export type DeckRecipeProblem = {
  /** 出错的位置，如 `pages[3].slide.elements[2]`。 */
  path: string
  code:
    | 'too-large' | 'too-many-pages' | 'no-pages' | 'bad-shape' | 'bad-kind'
    | 'duplicate-page-id' | 'duplicate-element-id' | 'bad-element-id'
  /** 给开发看的说明。 */
  detail: string
}

/** 元素 id 长度上限。元素 id 只要求非空、≤ 64 字、同页唯一；`g:<角色>:<序号>` 是生成元素的保留格式，其余一律当老师的元素。 */
export declare const DECK_ELEMENT_ID_MAX: 64

export type DeckRecipeCheck =
  | { ok: true; bytes: number }
  | {
    ok: false
    problems: DeckRecipeProblem[]
    /** 给老师看的一句人话（超限时如「这份课件太大了，最多 80 页」）。 */
    message: string
  }

/**
 * 校验配方：结构、页 kind、页 id 唯一、元素 id 非空 ≤ 64 字且同页唯一、大小和页数上限。不改入参。
 * 答案 id 不在页上不算错（老师可以删掉答案框，删了就不再藏）。
 */
export declare function validateDeckRecipe(recipe: unknown): DeckRecipeCheck

/** 生成的元素 id：`g:<角色>:<序号>`（序号从 1 起）。 */
export declare function generatedElementId(role: string, index: number): string
/** 老师加的元素 id：`u:<随机串>`；给编辑器的 host.createElementId 用。 */
export declare function userElementId(): string
export declare function isGeneratedElementId(id: string): boolean
/** 解析 `g:<角色>:<序号>`，不是生成的 id 时为 null。 */
export declare function parseGeneratedElementId(id: string): { role: string; index: number } | null
/** 新页 id。 */
export declare function newDeckPageId(): string

/**
 * 答案的点击步骤：按 answerElementIds 里生成 id 的序号分组，序号升序；
 * 页上已不存在的 id 跳过；非生成 id 各自成一步，排在最后。
 */
export declare function revealSteps(page: DeckPage): string[][]

/** 只在自己那一步显示、下一下点击就收起的元素（讲解卡、指向原文出处的箭头、错项出处标色）。 */
export declare function isTransientRevealId(id: string): boolean
/** 放映放到第 step 步（0 = 一下都没点）时要藏起来的元素：还没讲到的，加上前面几步里讲完就收起的。 */
export declare function hiddenAtStep(page: DeckPage, step: number): string[]
/** 逐项讲解的那几步（每题一页）：讲哪个选项、是放映的第几下。别的页为空。 */
export declare function explainSteps(page: DeckPage): { label: string; step: number }[]
/** 文字底下有标色块的文本框角色（原文、题干、选项）：行高在画布和 PPT 里都正好是 lineHeight × 字号。 */
export declare const DECK_EXACT_LINE_ROLES: readonly string[]

/** answerElementIds 里页上已不存在的 id（生成函数的自检；老师删掉答案框后也会出现）。 */
export declare function missingAnswerElements(page: DeckPage): string[]
