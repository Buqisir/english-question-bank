export type LearnerResumeKind = 'recent-group' | 'listening-answer'
/** choice 为 null 是墓碑（已核对或重做）。 */
export type ListeningAnswerValue = { choice: string | null }
export type ResumeCopy<V = unknown> = { value: V; touchedAt: string; updatedAt?: string }

export const LEARNER_RESUME_KINDS: readonly LearnerResumeKind[]
export const RECENT_GROUP_CAP: number
export const LISTENING_ANSWER_CAP: number
export const LISTENING_ANSWER_TTL_DAYS: number
export const MAX_BATCH_ITEMS: number
export const MAX_VALUE_BYTES: number
export const MAX_CLOCK_SKEW_MS: number
export const GROUP_ID_PATTERN: RegExp
export const NOTEBOOK_SCOPE_PATTERN: RegExp
export const ANSWER_KEY_PATTERN: RegExp
export const OPTION_ID_PATTERN: RegExp
export function pickNewer<V>(a: ResumeCopy<V> | null | undefined, b: ResumeCopy<V> | null | undefined): ResumeCopy<V>
export function clampTouchedAt(touchedAt: string | null | undefined, now?: Date): string
