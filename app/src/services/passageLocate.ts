import { apiErrorFromResponse, apiFetch, readJsonResponse } from './httpClient'
import { PASSAGE_LOCATE_MAX_CHARS } from '../../../shared/passage-locate/fingerprint.mjs'

// 贴一段英文找原卷（F1）：GET /api/passage-locate。服务端只返回这位读者能打开的当前发布版本。

export type PassageLocateSource = {
  paperId: string
  paperTitle: string
  year: number | null
  tier: 'gaokao' | 'mock'
  /** 'staff' = 软发布，只有 Owner 看得到。 */
  visibility: 'public' | 'staff'
  groupId: string
  groupType: string
}

export type PassageLocateResult = {
  /** passage = 正文（含七选五选项库）；stems = 题干；transcript = 听力原文（不给摘录）。 */
  kind: 'passage' | 'stems' | 'transcript'
  groupType: string
  /** 带空原文里命中的那一两句；听力原文命中时为 null。 */
  excerpt: { text: string; highlights: string[] } | null
  /** 同一段原文的全部出处，真题在前、年份新的在前。 */
  sources: PassageLocateSource[]
}

export type PassageLocateResponse = {
  state: 'ready' | 'building' | 'disabled'
  tooShort?: boolean
  results: PassageLocateResult[]
}

/** 只留英文能用到的字：中文、表情等换成空格，免得长查询把网址撑爆。 */
export function passageLocateQueryText(text: string): string {
  return text.replace(/[^\x20-\x7E\u2018\u2019\u201C\u201D\u2026\u00A0]+/g, ' ').replace(/\s+/g, ' ').trim()
    .slice(0, PASSAGE_LOCATE_MAX_CHARS)
}

export async function locatePassage(text: string, signal?: AbortSignal): Promise<PassageLocateResponse> {
  const params = new URLSearchParams({ q: passageLocateQueryText(text) })
  const response = await apiFetch(`/api/passage-locate?${params}`, { signal })
  if (!response.ok) throw await apiErrorFromResponse(response)
  return readJsonResponse<PassageLocateResponse>(response)
}
