// A source asset number can be shared by independent Canonical publications.
// The successful ordinary run commits to one exact immutable registration.
export function readPublishedImportReport(db, consumption, reject) {
  const { paperId, sourceAssetVersion, publicationDigest } = consumption
  if (!/^[a-z0-9][a-z0-9._-]{0,127}$/u.test(paperId || '') || !Number.isSafeInteger(sourceAssetVersion)
    || sourceAssetVersion < 1 || !/^sha256:[a-f0-9]{64}$/u.test(publicationDigest || '')) reject('精确版本身份缺失')
  const canonical = db.prepare(`SELECT version_name AS versionName FROM canonical_paper_publications
    WHERE paper_id = ? AND source_asset_version = ? AND publication_digest = ?`).all(paperId, sourceAssetVersion, publicationDigest)
  if (canonical.length !== 1) reject('发布身份与 Canonical 登记不一致')
  const { versionName } = canonical[0]
  const hasRuns = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'paper_import_runs'").get()
  const runs = hasRuns ? db.prepare(`SELECT publish_report_json FROM paper_import_runs
    WHERE paper_id = ? AND asset_version = ? AND status = 'published'`).all(paperId, sourceAssetVersion) : []
  let report = null
  for (const run of runs) {
    let candidate
    try { candidate = JSON.parse(run.publish_report_json) }
    catch { reject('发布记录无效') }
    if (candidate?.paperId !== paperId || candidate.assetVersion !== sourceAssetVersion) reject('发布记录身份不同')
    const nameMatches = candidate.versionName === versionName
    const digestMatches = candidate.canonicalPublicationDigest === publicationDigest
    if (nameMatches !== digestMatches) reject('发布记录与 Canonical 版本不一致')
    const registered = db.prepare(`SELECT 1 FROM canonical_paper_publications AS canonical
      JOIN paper_asset_versions AS asset ON asset.paper_id = canonical.paper_id
        AND asset.version_name = canonical.version_name AND asset.asset_version = canonical.source_asset_version
      WHERE canonical.paper_id = ? AND canonical.version_name = ? AND canonical.source_asset_version = ?
        AND canonical.publication_digest = ? AND asset.status = 'published'`)
      .get(paperId, candidate.versionName, sourceAssetVersion, candidate.canonicalPublicationDigest)
    if (!registered) reject('发布记录没有精确的普通资产登记')
    if (nameMatches) {
      if (report) reject('同一版本存在多条成功发布记录')
      report = candidate
    }
  }
  return { versionName, report }
}
