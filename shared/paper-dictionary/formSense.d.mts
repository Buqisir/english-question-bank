type FormEntry = { headword: string; forms?: { form: string; tags?: string[] }[] }
export function pastTenseOnly(entry: FormEntry | null | undefined, surface: string | null | undefined): boolean
export function verbFormOnly(entry: FormEntry | null | undefined, surface: string | null | undefined): boolean
export function verbSensesFirst<T extends { pos?: string | null }>(senses: T[]): T[]
export function isVerbSense(sense: { pos?: string | null } | null | undefined): boolean
export function senseFitsForm<T extends { entry: FormEntry & { senses: { senseId: string; pos?: string }[] }; senseId: string }>(
  match: T | null | undefined, surface: string): T | null
