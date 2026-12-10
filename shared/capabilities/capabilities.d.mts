// 类型声明：shared/capabilities/capabilities.mjs（ADR-0030）。
export type CapabilityKey = 'bank.read' | 'bank.answers' | 'bank.analysis' | 'dictionary.read' | 'dictionary.insights' | 'recommend.use' | 'listening.practice' | 'listening.precision' | 'listening.download' | 'notebook.use' | 'vocab.notebook' | 'vocab.review' | 'space.use' | 'progress.detail' | 'analysis.personal' | 'draft.compose' | 'export.pdf' | 'sheet.print' | 'copybook.create' | 'copybook.batch' | 'roster.manage' | 'dictation.assign' | 'lecture.project' | 'toolbox.use' | 'class.manage' | 'class.join' | 'share.open' | 'share.link' | 'share.listed' | 'community.rate' | 'community.report' | 'community.request'
export type LimitKey = 'bank.analysis.daily' | 'notebook.items' | 'vocab.words' | 'draft.saved' | 'export.pdf.daily'
export type PackKey = 'free_student' | 'student_plus' | 'teacher' | 'teacher_plus' | 'internal'
export type AccountType = 'student' | 'teacher'
export type GrantKind = 'pack' | 'capability' | 'deny' | 'withdraw' | 'account_type'

/** null = 不限 */
export type AccountLimits = Partial<Record<LimitKey, number | null>>
export type AccountAccess = { accountType: AccountType; capabilities: CapabilityKey[]; limits: AccountLimits }

export type PackCellAdjustment = { has: boolean; limit?: number | null }
export type PackAdjustments = Partial<Record<string, Partial<Record<string, PackCellAdjustment>>>>

export type GrantRow = {
  id: string
  kind: GrantKind | string
  target: string
  starts_at?: string | null
  ends_at?: string | null
  startsAt?: string | null
  endsAt?: string | null
}

export const CAPABILITIES: Readonly<Record<CapabilityKey, { label: string; description: string; implies?: CapabilityKey[]; locked?: true }>>
export const CAPABILITY_KEYS: readonly CapabilityKey[]
export const LOCKED_CAPABILITY_KEYS: readonly CapabilityKey[]
export const LIMITS: Readonly<Record<LimitKey, { capability: CapabilityKey; label: string; per: 'day' | null }>>
export const LIMIT_KEYS: readonly LimitKey[]
export const CAPABILITY_PACKS: Readonly<Record<PackKey, {
  label: string
  includes: PackKey[]
  capabilities: readonly CapabilityKey[]
  limits: AccountLimits
}>>
export const PACK_KEYS: readonly PackKey[]
export const ACCOUNT_TYPES: Readonly<Record<AccountType, { label: string; pack: PackKey }>>
export const ACCOUNT_TYPE_KEYS: readonly AccountType[]
export const FALLBACK_ACCOUNT_TYPE: 'student'
export const GRANT_KINDS: Readonly<Record<GrantKind, string>>
export const GRANT_SOURCES: Readonly<Record<string, string>>

export function isCapabilityKey(value: unknown): value is CapabilityKey
export function isPackKey(value: unknown): value is PackKey
export function isAccountTypeKey(value: unknown): value is AccountType
export function normalizeAccountType(value: unknown): AccountType
export type ResolvedPack = { includes: readonly string[]; capabilities: Set<string>; limits: AccountLimits }
export const LIMIT_OF_CAPABILITY: Readonly<Partial<Record<CapabilityKey, LimitKey>>>
export function flattenPacks(adjustments?: PackAdjustments | null): Record<PackKey, ResolvedPack>
export function activeGrants<T extends GrantRow>(grants: readonly T[], now?: number | string): T[]
export function computeAccountAccess(input?: {
  role?: string
  accountKind?: string
  accountType?: unknown
  grants?: readonly GrantRow[]
  now?: number | string
  packs?: Record<string, ResolvedPack> | null
}): AccountAccess
