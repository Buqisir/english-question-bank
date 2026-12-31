export declare function stripPrintedQuestionMarks<T>(analysis: T): T
export declare function listeningAnalysisForReading<T>(analysis: T): T
export declare function stripPrintedMarkOffsets<M extends { from: number; to: number }>(material: unknown, questions: unknown,
  marks: Record<string, M[]>): Record<string, M[]>
