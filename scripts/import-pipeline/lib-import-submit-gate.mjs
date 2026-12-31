import { chineseContextNumbering } from '../../shared/chineseContextNumbering.mjs'
import { paperCoverName } from '../../shared/paper-canonical/paperCoverName.mjs'
import { paperSeriesLabel } from '../../shared/paper-series/paperSeries.mjs'
import { suggestPaperSeries } from '../../shared/paper-series/suggestPaperSeries.mjs'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

// Groups awaiting Owner listening: decision stays non-usable in the sealed
// sidecar, but playback.mp3 exists so they are submitted with a pending mark
// instead of blocking the whole paper. Audio presence is the hard gate.
export function pendingOwnerListeningGroups({ materialization, listeningReview, paperDir }) {
  const transcript = materialization.listening?.transcript || []
  if (!transcript.length || !existsSync(path.join(paperDir, 'materialization/listening-audio/playback.mp3'))) return []
  const groups = listeningReview?.groups || []
  return transcript.filter(source => {
    const matches = groups.filter(group => group.segmentId === source.segmentId)
    return matches.length === 1 && matches[0].decision !== 'usable'
      && JSON.stringify(matches[0].questionNumbers) === JSON.stringify(source.questionNumbers)
  }).map(source => {
    const review = groups.find(group => group.segmentId === source.segmentId)
    return { segmentId: source.segmentId, questionNumbers: source.questionNumbers, reason: review.reason || review.decision }
  })
}

export function importSubmissionIssues({ materialization, listeningReview, analyzedPackage = null, paperDir = null }) {
  const issues = []
  const transcript = materialization.listening?.transcript || []
  // External packages use Owner Screen/PDF review and cannot author this raw-source sidecar.
  if (!analyzedPackage && (materialization.listening?.state === 'captured' || transcript.length)) {
    const groups = listeningReview?.groups || []
    const pending = paperDir ? new Set(pendingOwnerListeningGroups({ materialization, listeningReview, paperDir })
      .map(group => group.segmentId)) : new Set()
    const unresolved = transcript.filter(source => {
      const matches = groups.filter(group => group.segmentId === source.segmentId)
      return (matches.length !== 1 || matches[0].decision !== 'usable'
        || JSON.stringify(matches[0].questionNumbers) !== JSON.stringify(source.questionNumbers))
        && !pending.has(source.segmentId)
    }).map(group => group.segmentId)
    if (!transcript.length) unresolved.push('<missing listening transcript>')
    if (unresolved.length) issues.push({ code: 'IMPORT_SUBMIT_LISTENING_NOT_USABLE', groups: unresolved })
  }
  // Materialization is the student-visible source of truth. Scan text fields,
  // including nested writing points, but not provenance, IDs, URLs or machine notes.
  const skip = new Set(['source', 'sources', 'documents', 'media', 'sourceCoverage', 'issues',
    'answers', 'sourceDigest', 'candidateDigest', 'provenance', 'timing'])
  function visit(node, field = '$') {
    if (typeof node === 'string') {
      // A Chinese instruction may continue on a new line with numbered points.
      // Do not flag a wholly English passage's ordinary parenthesized numbers.
      const matches = chineseContextNumbering(node).map(match => match[0])
      if (matches.length) issues.push({ code: 'IMPORT_SUBMIT_CHINESE_HALF_WIDTH_NUMBERING', field, matches })
    } else if (Array.isArray(node)) {
      const inline = /\.(?:runs|children|content|points|requirements)$/u.test(field)
      const chunks = inline ? node.map(value => typeof value === 'string' ? value : value?.text || '') : []
      const combined = chunks.join('')
      if (inline) {
        for (const match of chineseContextNumbering(combined, chunks)) {
          let offset = 0
          const touched = []
          chunks.forEach((chunk, index) => {
            if (offset < match.index + match[0].length && offset + chunk.length > match.index) touched.push(index)
            offset += chunk.length
          })
          if (touched.length) issues.push({ code: 'IMPORT_SUBMIT_CHINESE_HALF_WIDTH_NUMBERING',
            field: `${field}[${touched[0]}]${typeof node[touched[0]] === 'string' ? '' : '.text'}`,
            matches: [match[0]] })
        }
      }
      node.forEach((value, index) => {
        if (!inline) visit(value, `${field}[${index}]`)
        else if (value && typeof value === 'object') {
          for (const [key, child] of Object.entries(value)) if (key !== 'text' && !skip.has(key)) visit(child, `${field}[${index}].${key}`)
        }
      })
    }
    else if (node && typeof node === 'object') {
      for (const [key, value] of Object.entries(node)) if (!skip.has(key)) visit(value, `${field}.${key}`)
    }
  }
  visit(materialization)
  return issues
}

export function assertImportSubmissionReady(paperDir, materialization = null, { analyzedPackage = null } = {}) {
  if (!materialization) {
    const manifest = JSON.parse(readFileSync(path.join(paperDir, 'universal-source-manifest.json'), 'utf8'))
    materialization = JSON.parse(readFileSync(path.resolve(paperDir, manifest.materializationPath), 'utf8'))
  }
  const reviewFile = path.join(paperDir, 'listening-review-v1.json')
  const listeningReview = !analyzedPackage && existsSync(reviewFile) ? JSON.parse(readFileSync(reviewFile, 'utf8')) : null
  const issues = importSubmissionIssues({ materialization, listeningReview, analyzedPackage, paperDir })
  const blockers = issues.filter(issue => issue.code !== 'IMPORT_SUBMIT_CHINESE_HALF_WIDTH_NUMBERING')
  for (const issue of issues.filter(issue => issue.code === 'IMPORT_SUBMIT_CHINESE_HALF_WIDTH_NUMBERING')) {
    console.warn(`送审提示（不阻塞）：${issue.code}: ${issue.field}: ${issue.matches.join(', ')}`)
  }
  const coverIssue = coverNameIssue(paperDir)
  if (coverIssue) console.warn(`送审提示（不阻塞）：${coverIssue.code}: ${coverIssue.message}`)
  const seriesIssue = paperSeriesIssue(paperDir)
  if (seriesIssue) console.warn(`送审提示（不阻塞）：${seriesIssue.code}: ${seriesIssue.message}`)
  if (blockers.length) throw Object.assign(new Error(`送审门禁拒绝：\n${blockers.map(issue =>
    `${issue.code}: ${issue.groups?.join(', ') || `${issue.field}: ${issue.matches.join(', ')}`}`).join('\n')}`),
  { code: blockers[0].code, issues: blockers })
  const pendingOwnerListening = !analyzedPackage
    ? pendingOwnerListeningGroups({ materialization, listeningReview, paperDir }) : []
  return { status: 'PASS', ...(pendingOwnerListening.length ? { pendingOwnerListening } : {}) }
}

// 卷头卷名（BUB-524）：非真题卷名 15pt 一行放不下（轻删后也不行），又不在
// shared/paper-canonical/paper-cover-names-v1.json 里时提示。卷照常送审（卷头按 15pt 折行印），
// 由 Agent 拟短名或方阵、给 Owner 过目后加进对照表。
export function coverNameIssue(paperDir) {
  const configFile = path.join(paperDir, 'config.json')
  if (!existsSync(configFile)) return null
  const config = JSON.parse(readFileSync(configFile, 'utf8'))
  const paperId = config.paperId
  const sourceType = config.provenance?.sourceType
    || (typeof paperId === 'string' && paperId.startsWith('paper-mock-') ? '模拟题' : '真题')
  try {
    const cover = paperCoverName({ sourceType, paperId, paperName: config.provenance?.paperName, strict: true })
    return cover && !cover.fits ? { code: 'IMPORT_SUBMIT_COVER_NAME_TOO_LONG',
      message: `卷名 15pt 一行放不下（轻删后：「${cover.text}」），请拟短卷头名给 Owner 过目后加进 paper-cover-names-v1.json` } : null
  } catch (error) {
    if (error.code !== 'PAPER_COVER_NAME_STALE') throw error
    return { code: error.code, message: error.message }
  }
}

// 找题页特色分类（BUB-570）：模拟卷该进哪个系列。只给建议，不写对照表；认不准的不许猜，列给 Owner。
/** Only mock papers belong to a series; 真题 do not. */
export function hasPaperSeries({ paperId, provenance }) {
  return typeof paperId === 'string' && (provenance?.sourceType === '模拟题' || paperId.startsWith('paper-mock-'))
}

export function paperSeriesIssue(paperDir) {
  const configFile = path.join(paperDir, 'config.json')
  if (!existsSync(configFile)) return null
  const { paperId, provenance } = JSON.parse(readFileSync(configFile, 'utf8'))
  if (!hasPaperSeries({ paperId, provenance })) return null
  const { status, keys } = suggestPaperSeries({ paperId, paperName: provenance?.paperName })
  if (status !== 'sure' && status !== 'ask') return null
  const names = keys.map(key => `${paperSeriesLabel(key)}（${key}）`).join('、')
  const table = 'shared/paper-series/paper-series-v1.json'
  return status === 'sure'
    ? { code: 'IMPORT_PAPER_SERIES_SUGGESTED', keys, message: `卷名写明属于「${names}」，把 ${paperId} 加进 ${table} 的这一项` }
    : { code: 'IMPORT_PAPER_SERIES_CONFIRM', keys, message: `可能属于「${names}」，卷名没写明。对照原卷的学校、出卷方：能确定就把 ${paperId} 加进 ${table}；不能确定不要猜，先不加，整批一次列给 Owner` }
}
