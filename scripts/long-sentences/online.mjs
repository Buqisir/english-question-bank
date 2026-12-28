// 线上长难句对不对得上（BUB-723）。句子按文字认，返修改了用词就对不上，页面上那一句不出标记，分析要照新句子重写。
// 软发布以后和阅读小卡一起自动查（scripts/reading-cards/check-online.mjs），不另开一趟。
import { buildSelectionSourceFromConsumption } from '../../shared/paper-selection/sourceProjection.mjs'
import { locateLongSentences, shownText } from '../../shared/sentence-analysis/premade.mjs'

/** get(target) → { status, body }。没有长难句的卷返回 null，不去读整份卷。 */
export async function checkOnlineLongSentences(paperId, get) {
  const id = encodeURIComponent(paperId)
  const found = await get(`/api/long-sentences?paperId=${id}`)
  // 服务器还没有这个接口，和没有长难句一样。
  if (found.status === 404) return null
  if (found.status !== 200 || !found.body) throw new Error(`/api/long-sentences：HTTP ${found.status}`)
  const sentences = found.body.sentences ?? []
  if (!sentences.length) return null
  const { status, body } = await get(`/api/paper-canonical/consumption?paperId=${id}`)
  if (status !== 200 || !body) throw new Error(`/api/paper-canonical/consumption：HTTP ${status}`)
  const { placed, missing } = locateLongSentences(buildSelectionSourceFromConsumption(body), sentences)
  return { paperId, sentences: sentences.length, placed: placed.length, missing: missing.map(sentence => ({ id: sentence.id, text: shownText(sentence) })) }
}

export function longSentenceReport({ paperId, sentences, placed, missing }) {
  return [`${missing.length ? '⚠ ' : ''}${paperId}：长难句 ${placed}/${sentences} 对得上${missing.length ? '，下面几句原文改了用词，页面不出标记，分析要照新句子重写' : ''}`,
    ...missing.map(({ id, text }) => `  ✗ ${id}：${text.length > 60 ? `${text.slice(0, 60)}…` : text}`)].join('\n')
}
