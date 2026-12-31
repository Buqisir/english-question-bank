// 个人空间首页汇总（第一期）：GET /api/my-space/overview 和草稿卷列表。字段见 server/my-space/overview.mjs。
// 某个模块没数据或还没上线，那一段的键就不出现；页面按「没有就不显示」处理。
import { apiErrorFromResponse, apiFetch, apiPath } from './httpClient.ts'
import { timeZoneHeaders, type CoveOverview } from '../features/cove/coveApi.ts'
import type { MemberReportEcho } from '../features/member-reports/memberReportsApi.ts'

// 今天：每个模块最多一行（听力、草稿卷、该复习的词；以后老师布置的），服务器按最近动过排好、最多三行。
/** 草稿卷小样：第一个读得到的题组的开头（server/my-space/draftPreview.mjs）；听力组只有题干。 */
export type DraftPreview = { groupType: string; paragraphs: string[]; stems: Array<{ no: string; stem: string }> }

type TodayBase = { module: 'listening' | 'drafts' | 'vocabulary'; at: string | null }
export type TodayRow = TodayBase & (
  | { kind: 'continue'; source: 'listening-notebook'; id: string; title: string; remaining: number }
  | { kind: 'continue'; source: 'draft-paper'; id: string; title: string; itemCount: number; preview?: DraftPreview }
  | { kind: 'due'; source: 'word-review'; count: number }
  | { kind: 'due'; source: 'listening-dictation'; count: number }
  | { kind: 'due'; source: 'listening-today'; remaining: number; total: number }
)

export type ShelfNotebooks = { count: number; mistakes: number; lastUsedAt: string | null; recent: Array<{ id: string; name: string; itemCount: number }> }
export type ShelfVocabulary = { count: number; paperCount: number; lastUsedAt: string | null; recent: Array<{ paperId: string; paperTitle: string; entryCount: number }>; latest?: { headword: string; ipa: string | null } }
/** 过生词：账号名下所有学生的生词组数和最近一组。count 是 null = 服务器这次没读出来，不是没有。 */
export type ShelfVocabularyReview = { count: number | null; lastUsedAt: string | null; latest: { id: string; title: string; createdAt: string | null; headword: string | null } | null }
export type ShelfDrafts = { count: number; lastUsedAt: string | null; recent: Array<{ id: string; title: string; itemCount: number; updatedAt: string | null; preview?: DraftPreview }> }
export type ShelfCopybooks = { count: number; lastUsedAt: string | null; recent: Array<{ id: string; title: string; updatedAt: string | null }> }
export type ShelfPdfs = { count: number; lastUsedAt: string | null; recent: Array<{ id: string; title: string; pageCount: number; generatedAt: string | null }> }

// 我的进展 · 听力：= server/listening-rec/progress.mjs listeningProgress 的返回值。
export type StemTypeProgress = { id: string; label: string; attempted: number; correct: number }
export type ListeningProgress = { attempted: number; correct: number; stemTypes: StemTypeProgress[] }

/** 「想看某句的分析」写好了、还没看过的（server/community/wishRoutes.mjs）。 */
export type WishEcho = { key: string; paperId: string; groupId: string; label: string; sentence: string; sentenceId: string }

export type MySpaceOverview = {
  schemaVersion: 1
  learner: 'self'
  generatedAt: string
  today: { rows: TodayRow[] }
  shelf: { notebooks?: ShelfNotebooks; vocabulary?: ShelfVocabulary; vocabularyReview?: ShelfVocabularyReview; drafts?: ShelfDrafts; pdfs?: ShelfPdfs; copybooks?: ShelfCopybooks }
  /** 二期「我的进展」：listening 来自 listeningProgress，vocabulary 等学生复习线程。 */
  progress: { listening?: ListeningProgress; vocabulary?: unknown }
  /** 小海湾（人文关怀 K1）：有纪念物才有这个键。freshIds 不得用来画红点或数字。 */
  cove?: CoveOverview
  /** 他提过的事有回音了：没有就没有这个键。看过的下次不再来。 */
  echoes?: { wishes?: WishEcho[]; reports?: MemberReportEcho[] }
}

export async function fetchMySpaceOverview(signal?: AbortSignal): Promise<MySpaceOverview> {
  // 今日听力按学习者当地的一天算，带上时区。
  let tz = ''
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone } catch { /* 取不到按服务器 UTC */ }
  const response = await apiFetch(apiPath(`/api/my-space/overview${tz ? `?${new URLSearchParams({ tz })}` : ''}`), { signal, headers: timeZoneHeaders() })
  if (!response.ok) throw await apiErrorFromResponse(response)
  const overview = (await response.json()) as MySpaceOverview
  // 部署换版的一小会儿可能还是旧服务器答的，cove 里没有花田：这次不画那扇窗。
  if (overview.cove && !Array.isArray(overview.cove.plants)) delete overview.cove
  return overview
}

// 低带宽 / 断网（方案「手机端、低带宽地区与残障学生」）：汇总在本机留一份，读不到时先显示上次的。
// v2（12-11）：今天不再有 weakness 行。v3（12-23）：小海湾换成花田，cove 的字段全换了。v4（12-23 晚）：架子多了过生词。旧缓存整份作废，读的时候顺手删掉。
// 改了汇总里任何一段的字段，就在这里升一版：页面会先拿缓存直接画。
const CACHE_PREFIX = 'eqb.my-space.overview.v4:'
const RETIRED_CACHE_PREFIXES = ['eqb.my-space.overview.v1:', 'eqb.my-space.overview.v2:', 'eqb.my-space.overview.v3:']

export function readCachedOverview(userId: string): MySpaceOverview | null {
  try {
    for (const prefix of RETIRED_CACHE_PREFIXES) window.localStorage.removeItem(prefix + userId)
    const raw = window.localStorage.getItem(CACHE_PREFIX + userId)
    if (!raw) return null
    const parsed = JSON.parse(raw) as MySpaceOverview
    return parsed?.schemaVersion === 1 && parsed.today && parsed.shelf ? parsed : null
  } catch {
    return null
  }
}

export function writeCachedOverview(userId: string, overview: MySpaceOverview): void {
  try {
    window.localStorage.setItem(CACHE_PREFIX + userId, JSON.stringify(overview))
  } catch {
    // 本机存不下就不存，下次照常读服务器。
  }
}

export type DraftShelfItem = { id: string; title: string; itemCount: number; updatedAt: string | null; isCurrent: boolean }

export async function fetchDraftShelf(): Promise<DraftShelfItem[]> {
  const response = await apiFetch(apiPath('/api/my-space/drafts'))
  if (!response.ok) throw await apiErrorFromResponse(response)
  return ((await response.json()) as { draftPapers: DraftShelfItem[] }).draftPapers
}

export async function deleteDraftPaper(id: string): Promise<void> {
  const response = await apiFetch(apiPath(`/api/draft-papers/${encodeURIComponent(id)}`), { method: 'DELETE' })
  if (!response.ok) throw await apiErrorFromResponse(response)
}
