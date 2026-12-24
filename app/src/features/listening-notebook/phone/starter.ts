import { findListeningMaterials, foundKey, readMaterialEntries, type SimilarCard } from '../api'

type Entries = Awaited<ReturnType<typeof readMaterialEntries>>
/** 正在听的一段，后面还排着哪几段。entries 没有就由做题页自己取。 */
export type Lesson = { card: SimilarCard; entries?: Entries; rest: SimilarCard[] }
export type Starter = Lesson & { entries: Entries; seconds: number }

/** 新学生先听的那一段：没做过的短对话里排第一的，后面几段接着听。取不到就是 null，首页不出这张卡。 */
export async function readStarter(signal: AbortSignal): Promise<Starter | null> {
  const { materials: [card, ...rest] } = await findListeningMaterials({ stemType: 'detail', length: 'short', theme: null, seen: false }, null, signal)
  if (!card) return null
  const entries = await readMaterialEntries(card.paperId, card.segmentId, signal)
  const audio = entries[0]?.audio
  return audio ? { card, entries, rest, seconds: audio.endSeconds - audio.startSeconds } : null
}

/** 接着听的下一段，跳过这次已经做过的；没有了是 null。 */
export function nextLesson({ rest }: Lesson, practised: ReadonlySet<string>): Lesson | null {
  const [card, ...after] = rest.filter(item => !practised.has(foundKey(item)))
  return card ? { card, rest: after } : null
}
