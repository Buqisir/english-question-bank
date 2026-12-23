export type KeepsakeKind = 'stone' | 'flower' | 'scallop' | 'starfish' | 'clam' | 'kelp' | 'flatstone' | 'listen' | 'word' | 'notebook' | 'copybook'
export type FlowerStageLabel = 'sprout' | 'bud' | 'opening' | 'full'
export declare const KEEPSAKE_KINDS: readonly KeepsakeKind[]
export declare const KEEPSAKE_RULE_VERSION: number
export declare const KEEPSAKE_FALLBACK_TIME_ZONE: string
export declare const KEEPSAKE_TIME_ZONE_HEADER: string
export declare const COVE_SCENE_MAX: number
export declare const FLOWER_FULL_DAYS: number
export declare function normalizeTimeZone(value: unknown): string | null
export declare function keepsakeDay(iso: string | Date, timeZone?: string): string | null
export declare function daysBetween(a: string, b: string): number | null
export declare function flowerGrowth(plantedDay: string, today: string): { days: number; t: number }
export declare function flowerStageLabel(days: number): FlowerStageLabel
