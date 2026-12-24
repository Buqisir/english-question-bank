// A listening transcript that ran on into the answer notes printed under it (黄冈 2026-03 text 10,
// BUB-635): the tail is our transcription error, so the source text itself ends where the recording does.
export const TRANSCRIPT_TAIL_RULE = 'O2.transcript-tail'

const given = value => typeof value === 'string' && value.trim() === value && value !== ''
const cutAfter = (text, end) => {
  const at = text.indexOf(end)
  return at < 0 || text.indexOf(end, at + 1) >= 0 || !text.slice(at + end.length).startsWith('\n') ? -1 : at + end.length
}

/**
 * Plans one finding (detail.segmentId, keepEnd: last words of the transcript, translationKeepEnd, reason).
 * What goes must be, line for line, the confirmed lines that follow the kept words on the page.
 * Returns { reason } when that cannot be proved, else new copies of the three documents.
 */
export function planTranscriptTail({ materialization, confirmation, review, analysis }, finding) {
  const { segmentId, keepEnd, translationKeepEnd, reason } = finding.detail ?? {}
  if (![segmentId, keepEnd].every(given)) return { reason: '没给出段号或保留到哪里（segmentId、keepEnd）' }
  if (typeof reason !== 'string' || !/\p{Script=Han}/u.test(reason)) return { reason: '改动要写中文理由' }
  const next = structuredClone({ materialization, review, analysis })
  const index = (materialization.listening?.transcript ?? []).findIndex(entry => entry.segmentId === segmentId)
  if (index < 0) return { reason: `没有 ${segmentId}` }
  const segment = next.materialization.listening.transcript[index]
  const cut = cutAfter(segment.text, keepEnd)
  if (cut < 0) return { reason: `${segmentId} 里找不到唯一一处「${keepEnd}」结尾的行` }

  const removed = segment.text.slice(cut).split('\n').filter(line => line.trim())
  const lines = (confirmation.documents.find(entry => entry.documentId === segment.source.documentId)?.pages ?? [])
    .flatMap(page => page.orderedItems.map(item => ({ page: page.page, text: item.text })))
  const ends = lines.flatMap((line, at) => (line.page === segment.source.page && line.text.endsWith(keepEnd) ? [at] : []))
  if (ends.length !== 1) return { reason: '原卷确认稿里定不下听力原文结束的那一行' }
  if (!removed.length || removed.some((line, at) => lines[ends[0] + 1 + at]?.text !== line)) {
    return { reason: '要删的字和确认稿里紧接着的各行对不上' }
  }
  // A monologue names no speaker: before the first line of Chinese prose only a passage letter may stand.
  const notes = removed.findIndex(line => /\p{Script=Han}{4}/u.test(line))
  if (notes < 0 || removed.slice(0, notes).some(line => !/^[A-G]\.?$/u.test(line.trim())) || removed.some(line => /^[MW]\s*[:：]/u.test(line))) return { reason: '要删的字像是录音内容，交人工' }

  const pointer = `/listening/transcript/${index}/text`
  const target = next.review.targets.find(entry => entry.jsonPointer === pointer)
  if (target?.before !== segment.text) return { reason: `${pointer} 的原文和复核记录不同` }
  if (target.corrections.some(edit => edit.start < cut && edit.start + edit.before.length > cut)) return { reason: '有一处更正跨过了要截断的地方' }
  if ((review.listeningEdits ?? []).some(edit => edit.segmentId === segmentId)) return { reason: '这一段另有听力更正，交人工' }
  segment.text = segment.text.slice(0, cut)
  target.before = segment.text
  target.corrections = target.corrections.filter(edit => edit.start < cut)
  // Every correction was in the part that went.
  if (!target.corrections.length && target.decision === 'correct') Object.assign(target, { decision: 'unchanged', note: '' })

  const material = next.analysis?.materials?.[segmentId]
  if (material) {
    const at = cutAfter(material.transcript, keepEnd)
    if (at < 0) return { reason: '听力讲评里的原文定不下同一处结尾' }
    material.transcript = material.transcript.slice(0, at)
    if (typeof material.translationZh === 'string') {
      const end = given(translationKeepEnd) ? cutAfter(material.translationZh, translationKeepEnd) : -1
      if (end < 0) return { reason: '译文也要写明保留到哪里（translationKeepEnd）' }
      material.translationZh = material.translationZh.slice(0, end)
    }
    if (Array.isArray(material.sentences)) {
      if (material.sentences.some(entry => entry.utf16Start < at && entry.utf16End > at)) return { reason: '有一句跨过了要截断的地方' }
      material.sentences = material.sentences.filter(entry => entry.utf16Start < at)
    }
    // Whatever else the lecture says about this text must stand in what is kept.
    const rest = JSON.stringify([next.analysis.questions, material])
    if (removed.some(line => line.length > 8 && rest.includes(JSON.stringify(line).slice(1, -1)))) return { reason: '讲评还引着要删的字，交人工' }
  }
  return { materialization: next.materialization, review: next.review, analysis: next.analysis, pointer, removed }
}
