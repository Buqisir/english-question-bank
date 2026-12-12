export declare const LINE_WRAP_MAX_PAUSE_SECONDS: number
export declare const LINE_WRAP_RULE_VERSION: string
type Sentence = { id: string; speaker?: string; en: string; zh?: string; utf16Start: number; utf16End: number;
  passes: { start: number; end: number }[]; questionNumbers?: number[] }
export declare function isLineWrapBreak(before: string, after: string): boolean
export declare function lineWrapGroups(transcript: string, sentences: readonly Sentence[]): number[][]
export declare function mergeLineWrappedSentences<T extends Sentence>(transcript: string, sentences: T[]): (T & { mergedIds?: string[] })[]
export declare function mergeLineWrappedAnalysis<T>(analysis: T): T
export declare function mergeLineWrappedMarks<M extends { from: number; to: number }>(transcript: string,
  sentences: readonly Sentence[], marks: Record<string, M[]>): Record<string, M[]>
