import { apiFetchKeepingNetworkErrors } from '../../services/httpClient.ts'
export { analysisCoversGroup } from '../../../../shared/analysis/analysisCoversGroup.mjs'

/** 解析文件在、但这一组显示不出来时的说法。「解析未发布」只留给真的没有解析的组（BUB-629）。 */
export const LECTURE_UNRENDERABLE_TEXT = '这组解析暂时显示不了'

/** 「有解析却显示不出来」的组在控制台错误里都以这个开头，走查（BUB-627）按它找；没拿到文件的另用 [lecture-load-failed]。 */
export function reportUnrenderableLecture(subject: string, error: unknown): void {
  console.error(`[lecture-unrenderable] ${subject}: ${error instanceof Error ? error.message : String(error)}`)
}

/** 读一份解析文件：没有这份文件是 null；文件在但读不出来（服务出错、断网、内容坏了）是 failed，不当成没发布。 */
export async function fetchLectureFile<T>(url: string): Promise<{ analysis: T | null; failed: boolean }> {
  try {
    const response = await apiFetchKeepingNetworkErrors(url)
    if (response.status === 404) return { analysis: null, failed: false }
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return { analysis: await response.json() as T, failed: false }
  } catch (error) {
    console.error(`[lecture-load-failed] ${url}: ${error instanceof Error ? error.message : String(error)}`)
    return { analysis: null, failed: true }
  }
}
