// 听句填词听写单的前端接口（BUB-483）。播放接口只给句号、时间和音频地址，没有原文和答案；
// 课堂「显示答案」才取老师自己的整份（含原文和答案）。
import { apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'

export type DictationPlayItem = { no: number; available: boolean; start?: number; end?: number }
export type DictationPlay = {
  title: string
  mode: string
  count: number
  audio: { url: string; codec: string; duration: number }
  items: DictationPlayItem[]
}

export type DictationBlank = { from: number; to: number; answer: string; alternative?: string; reason?: string; notes?: { name: string; heard?: string }[] }
export type DictationSheetItem = {
  no: number
  text: string
  speaker?: string
  questionNumbers?: number[]
  source?: { paperTitle: string; segmentNo: number }
  blanks: DictationBlank[]
}
export type DictationDetail = {
  id: string
  code: string
  title: string
  mode: string
  publicReady: boolean
  sheet: { mode: string; items: DictationSheetItem[] }
}

export class DictationError extends Error {
  readonly status: number
  constructor(status: number) {
    super(`listening dictation ${status}`)
    this.status = status
  }
}

async function readResponse<T>(response: Response): Promise<T> {
  const result = await response.json().catch(() => null)
  if (!response.ok || !result) throw new DictationError(response.status)
  return result as T
}

const teacherPath = (id: string) => `/api/listening-dictations/${encodeURIComponent(id)}`

export async function readDictationPlay(id: string, signal: AbortSignal) {
  return readResponse<DictationPlay>(await apiFetchKeepingNetworkErrors(`${teacherPath(id)}/play`, { cache: 'no-store', signal }))
}

export async function readDictationDetail(id: string) {
  const { dictation } = await readResponse<{ dictation: DictationDetail }>(
    await apiFetchKeepingNetworkErrors(teacherPath(id), { cache: 'no-store' }),
  )
  return dictation
}

/** 学生扫码：不带登录信息，只读得到来源已公开的听写单。 */
export async function readPublicDictation(code: string, signal: AbortSignal) {
  return readResponse<DictationPlay>(
    await apiFetchKeepingNetworkErrors(`/api/public/listening-dictations/${encodeURIComponent(code)}`, { cache: 'no-store', credentials: 'omit', signal }),
  )
}

export function dictationPlayHref(id: string) {
  return `/?${new URLSearchParams({ view: 'listening-dictation-play', id })}`
}

/** 学生扫码地址（纸面二维码用）。 */
export function dictationStudentUrl(code: string) {
  return new URL(`/?${new URLSearchParams({ view: 'listening-dictation', code })}`, window.location.origin).href
}
