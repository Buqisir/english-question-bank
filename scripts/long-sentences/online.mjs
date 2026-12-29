// 线上长难句对不对得上（BUB-723）。句子按文字认，返修改了用词就对不上，页面上那一句不出标记，分析要照新句子重写。
// 软发布以后和阅读小卡一起自动查（scripts/reading-cards/check-online.mjs），不另开一趟。
import { buildSelectionSourceFromConsumption } from '../../shared/paper-selection/sourceProjection.mjs'
import { locateLongSentences, sentenceKey, shownText } from '../../shared/sentence-analysis/premade.mjs'

/** 录音稿里的句子，和页面一样按整句认（usePaperSelectionTranslation.tsx 的 findTranscriptSentence）。地址和页面读讲评用的同一个。 */
async function transcriptKeys(id, get) {
  const open = await get(`/api/paper-browse/open?paperId=${id}`)
  if (open.status !== 200 || !open.body?.assetBase) throw new Error(`/api/paper-browse/open：HTTP ${open.status}`)
  const { status, body } = await get(`${open.body.assetBase}/analyses/listening-analysis-v1.json?sentences=5`)
  if (status === 404) return new Set()
  if (status !== 200 || !body) throw new Error(`listening-analysis-v1.json：HTTP ${status}`)
  return new Set(Object.values(body.materials ?? {}).flatMap(({ sentences }) => sentences ?? []).map(({ en }) => sentenceKey(en)))
}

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
  const { placed, missing: offPaper } = locateLongSentences(buildSelectionSourceFromConsumption(body), sentences)
  // 听力原文不在卷面上，在讲评栏的录音稿里。
  const spoken = offPaper.length ? await transcriptKeys(id, get) : new Set()
  const missing = offPaper.filter(sentence => sentence.shown !== undefined || !spoken.has(sentenceKey(sentence.text)))
  return { paperId, sentences: sentences.length, placed: placed.length + offPaper.length - missing.length, missing: missing.map(sentence => ({ id: sentence.id, text: shownText(sentence) })) }
}

export function longSentenceReport({ paperId, sentences, placed, missing }) {
  return [`${missing.length ? '⚠ ' : ''}${paperId}：长难句 ${placed}/${sentences} 对得上${missing.length ? '，下面几句原文改了用词，页面不出标记，分析要照新句子重写' : ''}`,
    ...missing.map(({ id, text }) => `  ✗ ${id}：${text.length > 60 ? `${text.slice(0, 60)}…` : text}`)].join('\n')
}
