// 「想看某句的分析」（BUB-739）用到的接口。服务器在 server/community/wishRoutes.mjs。
import { requestJson } from '../../../services/httpClient.ts'

const PATH = '/api/community/sentence-wishes'
const send = (method: 'POST' | 'DELETE', body: unknown) =>
  ({ method, cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) as const

/** 我提过的句子，不分卷：同一句换一份卷再碰到也算提过。 */
export const readMyWishes = (signal: AbortSignal) => requestJson<{ keys: string[] }>(PATH, { cache: 'no-store', signal })

export const addWish = (wish: { paperId: string; groupId: string; key: string; label: string }) =>
  requestJson<{ added: boolean }>(PATH, send('POST', wish))

/** 写好的那句看过了：个人空间不再提。 */
export const markWishSeen = (key: string) => requestJson<{ changed: number }>(`${PATH}/echoes/seen`, send('POST', { keys: [key] }))

export const removeWish = (key: string) => requestJson<{ removed: boolean }>(PATH, send('DELETE', { key }))
