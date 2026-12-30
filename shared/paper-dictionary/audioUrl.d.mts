export function allowedAudioUrl(value: string): string | null
export declare function allowedClipUrl(value: unknown): string | null
export function sentenceClipUrl(value: unknown, start: number, end: number): string | null
export const WORD_AUDIO_ID_LENGTH: number
export const WORD_AUDIO_PATH: RegExp
export function wordAudioUrl(id: string | null | undefined): string | null
