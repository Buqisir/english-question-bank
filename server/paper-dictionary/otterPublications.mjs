import { mergeLineWrappedAnalysis } from '../../shared/listening-sentences/lineWraps.mjs'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { withJoinedPassage } from '../../shared/analysis/passageParagraphs.mjs'
import { inlineText } from '../agent-api/agentPassage.mjs'
import { agentPaperDetail } from '../agent-api/agentCatalog.mjs'
import { publishedAgentSource } from '../agent-api/agentSources.mjs'
import { withPublicationReader } from '../paper-canonical/visibility.mjs'
import { resolvePaperAssetReadPaths } from '../paper-import/assetPaths.mjs'
import { listCanonicalPaperCatalog } from '../search/canonicalPaperCatalog.mjs'

// What the otter writer reads from the bank: current publications and each paper's dictionary projection.
// Read-only (openDatabase({ readOnly: true })): in the server it runs in the writer worker on its own connection.
const STAFF_ACTOR = Object.freeze({ session: Object.freeze({ role: 'owner', accountKind: 'human' }) })
const SOURCE_TYPES = { '真题': 'gaokao', '高考真题': 'gaokao', real: 'gaokao', real_exam: 'gaokao',
  '模拟题': 'mock', '模拟': 'mock', mock: 'mock', mock_exam: 'mock' }

function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null }
}

export function readScopeExclusions(rootDir) {
  const scope = readJson(path.join(rootDir, 'scripts', 'paper-dictionary', 'dict-update', 'scope.json'))
  const include = new Set(scope?.include ?? [])
  return new Set((scope?.exclude ?? []).filter(id => !include.has(id)))
}

export function listCurrentPublications(openDatabase) {
  const db = openDatabase({ readOnly: true })
  try {
    if (!db.prepare("SELECT name FROM sqlite_master WHERE name = 'canonical_paper_publications'").get()) return []
    const columns = new Set(db.prepare('PRAGMA table_info(canonical_paper_publications)').all().map(column => column.name))
    const visibility = columns.has('visibility') ? 'visibility' : "'public' AS visibility"
    return db.prepare(`SELECT paper_id, version_name, publication_digest, ${visibility}
      FROM canonical_paper_publications WHERE is_current = 1`).all()
      .filter(row => row.visibility === 'public' || row.visibility === 'staff')
  } finally { db.close() }
}

function tierFor(paperId, sourceType) {
  if (SOURCE_TYPES[sourceType]) return SOURCE_TYPES[sourceType]
  if (/^paper-(gaokao-)?\d{4}-/u.test(paperId)) return 'gaokao'
  return 'mock'
}

// The same projection the dictionary tool read through the Agent API (view=dictionary), so the
// locators of the occurrence rows and the sense annotations kept from git agree.
// 印刷折行、跨页拆开的一段，卷面合成了一段，导题原文里还是几截：按已发布的合段结果接起来，段落编号用第一截的，
// 各截的编号和区间留在 parts 里（BUB-603）。没合段的题组原样返回。
export function joinPrintedParagraphs(groups, canonicalGroups) {
  const blocksById = new Map((canonicalGroups ?? []).map(group => [group.identity.groupId, group.content?.blocks]))
  return groups.map(group => {
    const paragraphs = group.passage?.paragraphs
    const blocks = blocksById.get(group.groupId)
    if (!paragraphs || !blocks) return group
    const worded = paragraphs.map(paragraph => ({ ...paragraph, text: paragraph.text ?? inlineText(paragraph.nodes) }))
    const joined = withJoinedPassage({ ...group, passage: { ...group.passage, paragraphs: worded } }, blocks)
    return joined.passage.paragraphs === worded ? group : joined
  })
}

/** 建索引用的题组：和 Agent 接口同一份投影，再按已发布的合段结果接好。scan-library 也用它读卷。 */
export function publishedGroups({ paperId, title, asset, groupIds, baseDir, publicationDigest }) {
  const detail = agentPaperDetail({ paperId, title, asset, groupIds, readSource: () => publishedAgentSource(baseDir, publicationDigest) })
  return joinPrintedParagraphs(detail.groups, readJson(path.join(baseDir, 'canonical', 'canonical-question-groups-v1.json'))?.groups)
}

export async function loadPaperForIndex({ openDatabase, paperAssetsDir }, ref) {
  return withPublicationReader(STAFF_ACTOR, () => openDatabase({ readOnly: true }), { setHeader() {} }, () => {
    const db = openDatabase({ readOnly: true })
    try {
      const [entry] = listCanonicalPaperCatalog({ db, rootDir: paperAssetsDir, paperId: ref.paper_id })
      if (!entry || entry.versionName !== ref.version_name || entry.publicationDigest !== ref.publication_digest) return null
      const { baseDir } = resolvePaperAssetReadPaths(paperAssetsDir, ref.paper_id, entry.versionName)
      const meta = readJson(path.join(baseDir, 'import-meta.json'))?.paper ?? null
      let sourceType = meta?.sourceType
      if (!sourceType && db.prepare("SELECT name FROM sqlite_master WHERE name = 'sources'").get()) {
        const rows = db.prepare('SELECT DISTINCT source_type FROM sources WHERE file_ref = ?')
          .all(`paper-assets/${ref.paper_id}/latest/paper-asset.json`)
        if (rows.length === 1) sourceType = rows[0].source_type
      }
      const title = meta?.paperName || entry.asset.paper?.title || ref.paper_id
      const groups = publishedGroups({ paperId: ref.paper_id, title, asset: entry.asset, groupIds: entry.groupIds, baseDir, publicationDigest: entry.publicationDigest })
      const analysis = readJson(path.join(baseDir, 'analyses', 'listening-analysis-v1.json'))
      return {
        paperId: ref.paper_id, title, groups, versionName: entry.versionName,
        publicationDigest: entry.publicationDigest, visibility: ref.visibility, tier: tierFor(ref.paper_id, sourceType),
        // 逐句和题本、整卷页读到的一样：印刷折行拆开的句子合回一句（BUB-478）。
        year: meta?.year ?? null, listeningAnalysis: analysis?.paperId === ref.paper_id ? mergeLineWrappedAnalysis(analysis) : null,
      }
    } finally { db.close() }
  })
}
