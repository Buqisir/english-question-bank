// 草稿卷的一次写入到底成没成（BUB-628）：工作台的保存模块和找题页的加入、撤回都用这一套。
//
// 没收到「成了」的回信时，先重新读卷对一遍：卷子上已经有了，就是成了；读也读不到，才是说不准。
// 服务器明确说没动的不用读；404 / 409 例外：它手上的卷子和我们的不一样了，要读一份新的
// （这次写入没照着手上的卷子来的，比如「加进当前草稿卷」，传 refusedMeansStale: false）。
import type { DraftPaper } from '../../domain/questionBank'
import { writeOutcome } from '../shared/writeOutcome.ts'

export type SettledDraftWrite<T> =
  | { status: 'sent'; value: T }
  // 没收到回信，读回来发现已经存上了。
  | { status: 'landed'; draft: DraftPaper; error: unknown }
  // draft 是重新读到的卷子；没读、没读到是 null。
  | { status: 'failed'; draft: DraftPaper | null; error: unknown }
  | { status: 'unknown'; error: unknown }

// 会话结束不是保存失败。
export const isSessionEnded = (error: unknown) => error instanceof DOMException && error.name === 'AbortError'

export async function settleDraftWrite<T>({ send, read, landed, refusedMeansStale = true }: {
  send: () => Promise<T> | T
  read: () => Promise<DraftPaper | null>
  landed: (draft: DraftPaper) => boolean
  refusedMeansStale?: boolean
}): Promise<SettledDraftWrite<T>> {
  try {
    return { status: 'sent', value: await send() }
  } catch (error) {
    if (isSessionEnded(error)) throw error
    const refused = writeOutcome(error) === 'refused'
    const status = (error as { status?: unknown } | null)?.status
    const stale = refusedMeansStale && (status === 404 || status === 409)
    const draft = refused && !stale ? null : await read().catch(() => null)
    if (draft && landed(draft)) return { status: 'landed', draft, error }
    return draft || refused ? { status: 'failed', draft, error } : { status: 'unknown', error }
  }
}
