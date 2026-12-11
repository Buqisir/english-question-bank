// 听写单的输入材料：把一份卷已发布的听力讲评（listening-analysis-v1）、题目选项、生效答案和连读标注
// 拼成 buildDictationSheet 认的形状。服务器和样张脚本共用，纯函数。

/**
 * @param {object} input
 * @param {string} input.paperId
 * @param {string} [input.paperTitle]
 * @param {object} input.analysis listening-analysis-v1（materials[segmentId].sentences 带 passes）
 * @param {Record<string, { questionNo: number, options: Array<{ label: string, text: string }> }>} input.questions 按 questionId
 * @param {Record<string, string|null>} input.answers 按 questionId 的生效答案字母
 * @param {Record<string, { sentences: Record<string, any[]> }>} [input.marks] 连读标注（bindToAnalysis 的 segments）
 * @param {string[]} input.segmentIds 要哪几段（按这个顺序）
 * @param {string[]} [input.segmentOrder] 整份卷听力各段的顺序（算「第几段」）；不给就按段名里的数字排
 */
export function dictationMaterials({ paperId, paperTitle = '', analysis, questions, answers, marks = {}, segmentIds, segmentOrder: order = null }) {
  const materials = []
  const segmentOrder = order ?? Object.keys(analysis?.materials ?? {})
    .sort((a, b) => segmentNumber(a) - segmentNumber(b) || a.localeCompare(b))
  for (const segmentId of segmentIds) {
    const material = analysis?.materials?.[segmentId]
    if (!material || material.segmentId !== segmentId || !Array.isArray(material.sentences) || !material.sentences.length) continue
    const segmentQuestions = (material.questionIds ?? []).map(questionId => {
      const question = questions[questionId]
      const answer = answers[questionId] ?? null
      const option = question?.options?.find(entry => entry.label === answer)
      return question ? {
        questionNo: question.questionNo,
        ...(option ? { correctOptionText: option.text } : {}),
        evidenceQuote: analysis.questions?.[questionId]?.evidence?.quote ?? '',
      } : null
    }).filter(Boolean)
    materials.push({
      paperId,
      paperTitle,
      segmentId,
      segmentNo: segmentOrder.indexOf(segmentId) + 1 || null,
      questionNumbers: segmentQuestions.map(question => question.questionNo),
      sentences: material.sentences,
      questions: segmentQuestions,
      marks: marks?.[segmentId]?.sentences ?? {},
    })
  }
  return materials
}

function segmentNumber(segmentId) {
  const match = String(segmentId).match(/(\d+)$/)
  return match ? Number(match[1]) : Number.MAX_SAFE_INTEGER
}
