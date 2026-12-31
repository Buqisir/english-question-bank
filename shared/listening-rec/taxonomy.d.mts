export type StemType = 'main_idea' | 'relationship' | 'place' | 'time_number' | 'attitude' | 'intention' | 'next_action' | 'reason' | 'implication' | 'detail'
export type TrapType = 'ting_ci_lian_xiang' | 'zhang_guan_li_dai' | 'fou_ding_zhuan_zhe' | 'shu_zi_ji_suan' | 'shi_tai_wei_fa_sheng'
  | 'yi_pian_gai_quan' | 'cai_ce_ti_wen' | 'ji_hua_bei_gai' | 'other'

export declare const LISTENING_REC_LABELS_SCHEMA: string
export declare const LISTENING_REC_LABELS_FILE: string
export declare const STEM_TYPES: Readonly<Record<StemType, string>>
export declare const TRAP_TYPES: Readonly<Record<TrapType, string>>
export declare const TRAP_HINTS: Readonly<Record<TrapType, string>>
export declare const STEM_TYPE_HINTS: Readonly<Record<StemType, string>>
export declare const DICTATION_CAUSE_HINTS: Readonly<Record<'sound' | 'vocabulary' | 'synonym', string>>
export declare const DICTATION_WORD_KIND_HINTS: Readonly<Record<'function' | 'number' | 'proper' | 'content', string>>
export declare const DICTATION_MODE_HINTS: Readonly<Record<'blanks' | 'sentence', string>>
export declare const TRAP_WEIGHTS: Readonly<Partial<Record<TrapType, number>>>
export declare const SCORE: Readonly<{ stemType: number; trap: number; topic: number; rate: number; rateTolerance: number }>
