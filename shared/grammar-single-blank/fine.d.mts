export interface FineGrammarInput {
  facetKey: string | null
  route: string | null
  features?: readonly string[]
  hint?: string | null
  answers?: readonly string[]
  answer?: string
  voice?: string | null
  form?: string | null
  stem?: { before: string; after: string } | null
  qc?: { partner?: string | null; joins?: string | null; position?: string | null } | null
}
export interface FineGrammarCategory { key: string; label: string; pending?: 'partner' | 'joins' }
export declare const PREPOSITION_PARTNERS: Readonly<Record<string, string>>
export declare const AND_JOINS: Readonly<Record<string, string>>
export declare function finiteTense(answer: string, hint: string | null, route: string | null): string | null
export declare function suffixCategory(hint: string | null, answer: string, target: 'noun' | 'adjective' | 'verb'): { key: string; label: string } | null
export declare function participlePosition(features: readonly string[] | undefined, stem: { before: string; after: string } | null): 'pre' | 'post' | null
export declare function fineGrammarCategory(item: FineGrammarInput): FineGrammarCategory | null
export declare function relativeRestriction(features: readonly string[] | undefined, route: string | null, stem: { before: string; after: string } | null): 'restrictive' | 'non-restrictive' | null
export declare function missingFineLabel(item: FineGrammarInput): 'partner' | 'joins' | 'position' | null
