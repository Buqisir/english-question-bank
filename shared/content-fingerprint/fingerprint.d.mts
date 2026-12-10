export declare const CONTENT_FINGERPRINT_VERSION: 1
export type FingerprintFamily = 'listening' | 'reading' | 'cloze' | 'seven-choices' | 'grammar-fill' | 'error-correction'
  | 'application-writing' | 'continuation-writing'
export declare const FINGERPRINT_RULE_BY_FAMILY: Readonly<Record<FingerprintFamily, 'choice' | null>>
export declare class ContentFingerprintUnsupportedError extends Error {
  code: 'CONTENT_FINGERPRINT_UNSUPPORTED'
  family: string
}
export declare function normalizeContentText(text: string): string
export declare function optionFingerprint(text: string): string | null
export declare function questionFingerprint(question: {
  family: FingerprintFamily
  stem?: string
  options?: Array<string | { text: string }>
  context?: string
}): string
export declare function stripSpeakerLabels(text: string): string
export declare function sentenceFingerprint(en: string): string
/** 整段正文的指纹（字帖按整篇绑定题库原文用）；规范化后为空时是 null。 */
export declare function passageFingerprint(text: string): string | null
