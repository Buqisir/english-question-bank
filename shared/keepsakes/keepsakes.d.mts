export type KeepsakeKind = 'stone' | 'flower' | 'scallop' | 'starfish' | 'clam' | 'kelp' | 'flatstone' | 'listen' | 'word' | 'notebook' | 'copybook'
  | 'whale' | 'clover' | 'moonflower' | 'thrift'
export declare const KEEPSAKE_KINDS: readonly KeepsakeKind[]
export declare const KEEPSAKE_RULE_VERSION: number
export declare const KEEPSAKE_FALLBACK_TIME_ZONE: string
export declare const KEEPSAKE_TIME_ZONE_HEADER: string
export declare const COVE_SCENE_MAX: number
export declare const FLOWER_FULL_DAYS: number
export declare function normalizeTimeZone(value: unknown): string | null
export declare function keepsakeDay(iso: string | Date, timeZone?: string): string | null
export declare function addDays(day: string, n: number): string
export declare function daysBetween(a: string, b: string): number | null
