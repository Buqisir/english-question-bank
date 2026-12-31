// 两维评价（社区共建 C2，T2）：页面用到的接口。服务器在 server/community/ratingRoutes.mjs。
import { requestJson } from '../../services/httpClient.ts'
import { timeZoneHeaders } from '../cove/coveApi.ts'

export type RatingQuality = 0 | 1 | 2
export type RatingDifficulty = -2 | -1 | 0 | 1 | 2
export type RatingReason = 'like_gaokao' | 'thinking' | 'fresh_topic' | 'off_syllabus' | 'disputed_answer' | 'unclear_audio' | 'layout_error'

/** 质量三档：面板上一句「考思维、像高考的值得做」。key 和服务器分布里的键一致。 */
export const RATING_QUALITY_OPTIONS = [
  { value: 2, key: 'worth', label: '值得做' },
  { value: 1, key: 'usable', label: '可以用' },
  { value: 0, key: 'notRecommended', label: '不推荐' },
] as const satisfies readonly { value: RatingQuality; key: string; label: string }[]

/** 难度五档，以近三年全国卷为参照。 */
export const RATING_DIFFICULTY_OPTIONS = [
  { value: -2, key: 'muchEasier', label: '容易很多' },
  { value: -1, key: 'easier', label: '略易' },
  { value: 0, key: 'same', label: '和高考相当' },
  { value: 1, key: 'harder', label: '略难' },
  { value: 2, key: 'muchHarder', label: '难很多' },
] as const satisfies readonly { value: RatingDifficulty; key: string; label: string }[]

export const RATING_REASON_LABEL: Record<RatingReason, string> = {
  like_gaokao: '像高考',
  thinking: '思维量足',
  fresh_topic: '题材新',
  off_syllabus: '超纲词多',
  disputed_answer: '答案有争议',
  unclear_audio: '录音不清',
  layout_error: '排版有误',
}

export type RatingView = {
  kind: 'paper' | 'group'
  id: string
  threshold: number
  eligible: boolean
  mine: { quality: RatingQuality; difficulty: RatingDifficulty; reasons: RatingReason[]; updatedAt: string } | null
  ratedBy: number
  distribution: {
    quality: Record<string, number>
    difficulty: Record<string, number>
    reasons: { key: RatingReason; count: number }[]
  } | null
  keepsake?: { kind: 'flower' } | null
}

type Target = { kind: 'paper' | 'group'; id: string; paperId: string; paperTitle?: string; label?: string }

export function readRating(target: Target, signal?: AbortSignal) {
  const params = new URLSearchParams({ kind: target.kind, id: target.id, ...(target.kind === 'group' && { paperId: target.paperId }) })
  return requestJson<RatingView>(`/api/community/ratings?${params}`, { cache: 'no-store', signal })
}

export function submitRating(target: Target, vote: { quality: RatingQuality; difficulty: RatingDifficulty; reasons: RatingReason[] }) {
  return requestJson<RatingView & { created: boolean; changed: boolean }>('/api/community/ratings', {
    method: 'PUT',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json', ...timeZoneHeaders() },
    body: JSON.stringify({
      kind: target.kind, id: target.id, paperId: target.paperId, ...vote,
      paperTitle: target.paperTitle ?? '', label: target.label ?? '',
    }),
  })
}
