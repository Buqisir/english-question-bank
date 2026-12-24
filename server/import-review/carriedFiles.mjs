// Reviewed files a bundle may leave out without failing any other check. Once a paper has one, the next
// Candidate must carry it or say why it goes: 安徽六校 2025-02 lost its search metadata for 12 days because
// an older tool judged it invalid, printed a warning and left it out of the bundle (BUB-663).
// Not listed: figures, audio and evidence named by hash, and products (analysis.pdf goes on purpose when
// listening is the only lecture left).
export const CARRIED_FILE_ROLES = Object.freeze(new Set([
  'paragraph_summaries', 'public_search_metadata', 'source_references', 'pagination_plan',
  'analysis_reading_a', 'analysis_reading_b', 'analysis_reading_c', 'analysis_reading_d', 'analysis_seven_choices',
  'analysis_cloze', 'analysis_grammar_fill', 'analysis_application', 'analysis_continuation', 'analysis_listening',
  'listening_review', 'listening_recording_check', 'listening_instruction_correction', 'spelling_review', 'agent_ocr_correction_report',
  'paragraph_join_review', 'writing_givens_review', 'answer_corrections', 'practice_question_corrections',
]))

export function validateRemovedFiles(value) {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new TypeError('removedFiles must be an array')
  const items = value.map(item => {
    const file = typeof item?.path === 'string' ? item.path.trim() : ''
    const reason = typeof item?.reason === 'string' ? item.reason.trim() : ''
    if (!file || !reason || reason.length > 300 || Object.keys(item).length !== 2) throw new TypeError('removedFiles entries are { path, reason }')
    return { path: file, reason }
  }).sort((a, b) => a.path.localeCompare(b.path))
  if (new Set(items.map(item => item.path)).size !== items.length) throw new TypeError('removedFiles paths must be unique')
  return items
}

// Null when the new bundle keeps every carried file of its base, or names exactly the ones it drops.
export function carriedFilesIssue(baseFiles, manifest) {
  const kept = new Set(manifest.files.map(file => file.path))
  const dropped = baseFiles.filter(file => CARRIED_FILE_ROLES.has(file.role) && !kept.has(file.path)).map(file => file.path)
  const declared = (manifest.removedFiles ?? []).map(item => item.path)
  const silent = dropped.filter(file => !declared.includes(file))
  if (silent.length) return `上一版有、这一版没有：${silent.join('、')}。确实要去掉，用 push --removed-files 写明文件和理由`
  const idle = declared.filter(file => !dropped.includes(file))
  return idle.length ? `removedFiles 里这些文件这一版没有去掉，或上一版已经没有，请删掉这几条：${idle.join('、')}` : null
}
