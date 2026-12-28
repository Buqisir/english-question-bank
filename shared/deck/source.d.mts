// 课件的题库数据（课件台一期，BUB-473）：生成函数只吃这一份整理好的数据，不直接读卷子资产。
// 页面（线程 B）用来源页面已有的只读接口取到卷子资产和讲评数据，交给 deckSourceFromPaper 整理。

import type { DeckGroupKind } from './groupKind.d.mts'
export type { DeckGroupKind }

/** runs：原卷的划线、加粗（只在给了 canonicalGroup 且文字对得上时有），拼起来等于 text。 */
/** no：出现顺序；place：和讲评册一样的段落位置（「第 3 段」、分节文章的小标题、「标题」「小标题」，算不出时「原文」）。 */
export type DeckParagraph = { id: string; no: number; place: string; text: string; runs?: { text: string; underline: boolean; bold: boolean }[] }

/** figure：选项是图时有（data URL），这时 text 为空；图嵌不了时没有 figure，text 写「〔图：见原卷〕」。 */
export type DeckOption = { label: string; text: string; translationZh?: string; figure?: { src: string; width: number; height: number } }

export type DeckTrap = {
  label: string
  text: string
  /** 错因中文名，如「原词照搬」；没有分类时为 null。 */
  type: string | null
  note: string
  /** 错因分类原名，如 sourceLexicalTrap；生成页按它配色。 */
  key: string | null
  /** 错因对照：选项说的、原文说的；词真在选项、原文里才有。 */
  optionSide: string | null
  sourceSide: string | null
  /** 这个错项在原文里的出处；讲评没给或对不上原文时为 null。 */
  spot: DeckSpot | null
}

/** 原文里的一处：text 等于这段文字的 [start, end)。 */
export type DeckSpot = { paragraphId: string; place: string; text: string; start: number; end: number }

export type DeckQuestion = {
  id: string
  no: number
  stem: string
  stemZh: string | null
  /** 设问类型中文名，如「细节理解」。 */
  skill: string | null
  focus: string | null
  options: DeckOption[]
  /** 正确选项字母；卷子没有答案时为 null（这时不出答案元素）。 */
  answer: string | null
  /** 依据句：所在段号和原句；第一条是主依据。start、end 是它在段落文字里的位置，对不上时没有。 */
  evidence: { paragraphId: string; place: string; quote: string; start?: number; end?: number }[]
  /** 依据是图时，「见图：…」的说明。 */
  figures?: string[]
  traps: DeckTrap[]
  /** 正确项和原文的对应说法（讲评的 locationParaphrases）：说明、关系、选项里的词、原文里的词、在原文哪里。 */
  correctNote: string | null
  correctRelation: string | null
  correctSource: string | null
  correctTarget: string | null
  correctSpot: DeckSpot | null
  /** 题干关键词和它在原文里对应的地方。 */
  stemLocate: { stemText: string; spot: DeckSpot } | null
  /** 题目内容指纹（shared/content-fingerprint 的 questionFingerprint）。 */
  fingerprint: string
}

export type DeckBlank = {
  id: string
  no: number
  /** 括号里的提示词，如 benefit；没有时为 null。 */
  hint: string | null
  answer: string
  /** 空所在的整句，以空为界切成前后两半；句中别的空已填上答案。 */
  before: string
  after: string
  /** 一句话讲解（teachingNote）。 */
  note: string | null
  /** 考点中文名，如「非谓语动词」。 */
  point: string | null
  /** 规范化整句 + 答案的哈希（语法填空还没有共享指纹规则，见 README）。 */
  fingerprint: string
}

export type DeckSentence = {
  text: string
  translationZh: string | null
  parts: { label: string; text: string }[]
}

export type DeckVocabItem = { headword: string; gloss: string; example: string | null }

export type DeckSource = {
  paperId: string
  groupId: string
  kind: DeckGroupKind
  /** 卷名，如「2024 年 1 月浙江卷」。 */
  paperTitle: string
  /** 题组名，如「阅读理解 B 篇」「语法填空」。 */
  groupTitle: string
  /** 题号范围。 */
  questionRange: { from: number; to: number }
  /** 体裁（记叙文…）；没有时为 null。 */
  genre: string | null
  wordCount: number
  overview: string | null
  paragraphs: DeckParagraph[]
  /** 语篇结构：每段大意和作用。没有讲评数据时为空。 */
  structure: { paragraphId: string; place: string; summary: string; function: string | null }[]
  questions: DeckQuestion[]
  blanks: DeckBlank[]
  sentences: DeckSentence[]
  vocab: DeckVocabItem[]
  /** 讲评和原文、答案对不上的地方，一条一句话：引文找不到、答案不一致、没有答案。列在开始页给老师核对，不印到课件上。 */
  unplaced: string[]
  /** 二维码地址（这组题在题库里的页面）；为 null 时不出 qr 页。 */
  qrUrl: string | null
  /** 题组内容指纹：原文、题目、空的指纹合起来的哈希。 */
  fingerprint: string
}

/** 只看结构：卷子资产（PaperAssetV1）里用得到的部分。 */
export type DeckPaperAssetInput = {
  paper: { paperId: string; title?: string | null }
  content: {
    groups: Record<string, {
      groupId: string
      groupType: string
      title?: string | null
      questionIds?: string[]
      blankIds?: string[]
      passage?: { paragraphs?: { paragraphId: string; text: string }[] } | null
      [key: string]: unknown
    }>
    questions: Record<string, {
      questionId: string
      questionNo: number
      stem?: string
      options?: { label: string; text: string }[]
      [key: string]: unknown
    }>
    [key: string]: unknown
  }
  answerKey?: { answers?: Record<string, { answer?: string | null }> } | null
  [key: string]: unknown
}

type DeckFigureArtifact = { mimeType: string; encodedBytes?: string; pixelWidth: number; pixelHeight: number }

export type DeckSourceInput = {
  asset: DeckPaperAssetInput
  groupId: string
  /** 卷名；不给时用 asset.paper.title。 */
  paperTitle?: string | null
  /** analyses/reading-choice-analysis-v1.json。 */
  readingAnalysis?: unknown
  /** analyses/grammar-fill-analysis-v1.json。 */
  grammarFillAnalysis?: unknown
  /** 本卷词汇接口（paper-vocabulary-v1）的结果；只取本组出现的、默认勾选的词。 */
  vocabulary?: { items: unknown[] } | null
  /** 长难句（一期没有接口，留空就不出 sentence 页）。 */
  sentences?: DeckSentence[] | null
  /** 这组题页面的 https 地址（二维码指向它）；还要在生成时给 qrImage，才出「扫码」页。 */
  qrUrl?: string | null
  /** 这组题的规范卷段落块（shared/analysis/joinedPassage.mjs 的 canonicalGroupBlocks）：把原卷换页断开的段接上。 */
  canonicalBlocks?: ReadonlyArray<unknown> | null
  /**
   * 规范卷投影里这组阅读的输出（shared/paper-canonical 的 projectCanonicalConsumerGroup）：
   * 用它顶层 paragraph 块的 inlines[].marks 画原卷划线、加粗：block.nodeId 对资产段落 id、文字和资产原文一致才用；不给就没有划线。
   * role 用来认标题、小标题；questions 里选项的图用来出图选项。
   */
  canonicalGroup?: { blocks?: readonly { kind: string; nodeId?: string; role?: string; inlines?: readonly { kind: string; text?: string; marks?: readonly ('bold' | 'underline')[] }[] }[]
    questions?: readonly { questionId: string; options: readonly { label: string; figure?: { mediaId: string; mediaArtifact: DeckFigureArtifact & { displayVariant?: DeckFigureArtifact } } }[] }[] } | null
}

/**
 * 讲评文字里的段落记号换成位置：[[paragraphId]] → 「第 N 段」，[[paragraphId|原文词]] → 「第 N 段首句 / 末句 / 第 M 句」
 * （分句和讲评册同一套），认不出的写「原文」。deckSourceFromPaper 已对讲解、错项说明、段落大意、语法讲解都用过。
 */
export declare function deckProseResolver(paragraphs: readonly { id: string; place: string; text: string; parts?: readonly { id: string }[] }[]): (value: unknown) => string

/** 转出 ./groupKind.mjs 的同名函数；页面请直接引 groupKind.mjs（不带依赖）。 */
export declare function deckGroupKind(asset: DeckPaperAssetInput, groupId: string): DeckGroupKind | null

/** 整理题库数据。题型不支持或题组不存在时为 null。纯函数，不发请求。 */
export declare function deckSourceFromPaper(input: DeckSourceInput): DeckSource | null

/** 题组内容指纹（DeckSource.fingerprint 就是它）。 */
export declare function deckSourceFingerprint(source: Omit<DeckSource, 'fingerprint'>): string
