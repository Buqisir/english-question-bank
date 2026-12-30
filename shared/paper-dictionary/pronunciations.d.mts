export function pronunciationsFor<P extends { pronunciationId: string; ipa: { uk: string | null; us: string | null }; label?: string; surfaces?: string[] }>(
  entry: { pronunciations: P[]; senses: { senseId: string; pos: string | null; pronunciationId?: string }[] },
  senseIds?: string[], surfaces?: string[]): P[]
