export type ListeningTopic = {
  theme: string
  themeGroup: string
  subtopic: string
}

export type ListeningSentence = {
  id: string
  speaker?: string
  en: string
  zh?: string
  utf16Start: number
  utf16End: number
  /** Seconds on the whole-paper playback recording. */
  passes: [{ start: number; end: number }, { start: number; end: number }?]
  questionNumbers?: number[]
  /** 只在服务端读出时出现（BUB-478）：这句由印刷折行拆开的几句存储句合成，按顺序列出原句 id；
   *  合成句 id 就是第一个。按存储句算的东西（连读标注、獭獭索引块）用它对回原句。 */
  mergedIds?: string[]
}

export type ListeningMaterialAnalysis = {
  segmentId: string
  questionIds: string[]
  transcript: string
  translationZh: string
  topic: ListeningTopic
  summaryZh: string
  sentences?: ListeningSentence[]
}

export type ListeningQuestionAnalysis = {
  questionId: string
  segmentId: string
  stemTranslationZh: string
  optionTranslationsZh: Record<'A' | 'B' | 'C', string>
  officialAnswer: 'A' | 'B' | 'C'
  evidence: { quote: string }
  reasonZh: string
  distractors?: Array<{ label: 'A' | 'B' | 'C'; explanationZh: string }>
}

export type ListeningAnalysisV1 = {
  schemaVersion: 'listening-analysis-v1'
  paperId: string
  sourceAssetVersion: number
  materials: Record<string, ListeningMaterialAnalysis>
  questions: Record<string, ListeningQuestionAnalysis>
}
