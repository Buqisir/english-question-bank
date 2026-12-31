// 新建防重（BUB-630）：回信丢了也不会多建一份。服务器那一半在 server/user-data/createRequests.mjs。
//
// 同一次「想建」用同一个 intentKey，由调用的地方定（比如「这个对话框 + 这个名字」）。每个 intentKey 配一个编号：
// - 说不准（没收到回信、5xx）：用原编号自动再发一次。还是说不准就抛出，编号留着；用户再点，接着用它。
// - 建成了：编号作废，下次同样的 intentKey 是新的一份。
// - 被明确退回：从没说不准过，编号作废；之前有过说不准的，编号留着，因为这次退回（登录过期、内容太长）
//   证明不了上一次没建成。只有服务器说这个编号本身不能再用（CREATE_REQUEST_…）才换新的。
import { writeOutcome } from '../features/shared/writeOutcome.ts'

type Held = { id: string; uncertain: boolean }

const held = new Map<string, Held>()
const RESEND_DELAY_MS = 500

export function createRequestHeaders(requestId: string): Record<string, string> {
  return { 'idempotency-key': requestId }
}

/** 一次「想建」的场合（打开一次对话框、一次编辑）的标记，拼进 intentKey。 */
export function newIntent(): string {
  return crypto.randomUUID()
}

/** 这次「想建」现在用的编号；还没有就先定下来。关网页时记在本机，下次打开接着用。 */
export function requestIdFor(intentKey: string): string {
  const request = held.get(intentKey) ?? { id: crypto.randomUUID(), uncertain: false }
  held.set(intentKey, request)
  return request.id
}

/** 接着用上次记下的编号；上次到没到服务器说不准。 */
export function adoptRequestId(intentKey: string, id: string) {
  held.set(intentKey, { id, uncertain: true })
}

export async function createOnce<T>(intentKey: string, send: (requestId: string) => Promise<T>,
  { notDone }: { notDone?: readonly string[] } = {}): Promise<T> {
  const request = held.get(intentKey) ?? { id: crypto.randomUUID(), uncertain: false }
  held.set(intentKey, request)
  const release = () => { if (held.get(intentKey) === request) held.delete(intentKey) }

  for (let attempt = 1; ; attempt += 1) {
    try {
      const created = await send(request.id)
      release()
      return created
    } catch (error) {
      if (writeOutcome(error, { notDone }) === 'refused') {
        const code = (error as { code?: unknown }).code
        if (!request.uncertain || (typeof code === 'string' && code.startsWith('CREATE_REQUEST_'))) release()
        throw error
      }
      request.uncertain = true
      if (attempt === 2) throw error
      await new Promise(resolve => setTimeout(resolve, RESEND_DELAY_MS))
    }
  }
}
