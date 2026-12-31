import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'

export const PAPER_NORMALIZED_GROUPS_FILE_NAME = 'paper-normalized-groups-v1.json'
export const importOwnershipJournal = '.latest-swap.json'
export const readingChoiceAnalysisFileName = 'reading-choice-analysis-v1.json'

export function resolvePaperAssetReadPaths(paperAssetsDir, paperId, version = null, { scanVersions = true, assetExists = existsSync } = {}) {
  const paperDir = path.join(paperAssetsDir, paperId)
  if (version === 'latest') return {
    baseDir: path.join(paperDir, 'latest'),
    assetPath: path.join(paperDir, 'latest', 'paper-asset.json'),
    analysisPath: path.join(paperDir, 'latest', 'analyses', readingChoiceAnalysisFileName),
    normalizedGroupsPath: path.join(paperDir, 'latest', PAPER_NORMALIZED_GROUPS_FILE_NAME),
  }
  if (version) {
    return {
      baseDir: path.join(paperDir, 'versions', version),
      assetPath: path.join(paperDir, 'versions', version, 'paper-asset.json'),
      analysisPath: path.join(paperDir, 'versions', version, 'analyses', readingChoiceAnalysisFileName),
      normalizedGroupsPath: path.join(
        paperDir,
        'versions',
        version,
        PAPER_NORMALIZED_GROUPS_FILE_NAME,
      ),
    }
  }
  const latestBaseDir = path.join(paperDir, 'latest')
  if (assetExists(path.join(latestBaseDir, 'paper-asset.json'))) {
    return resolvePaperAssetReadPaths(paperAssetsDir, paperId, 'latest')
  }
  const versions = scanVersions ? listPaperAssetVersions(paperAssetsDir, paperId) : []
  if (versions.length > 0) {
    const latestVersion = `v${versions[versions.length - 1]}`
    return {
      baseDir: path.join(paperDir, 'versions', latestVersion),
      assetPath: path.join(paperDir, 'versions', latestVersion, 'paper-asset.json'),
      analysisPath: path.join(paperDir, 'versions', latestVersion, 'analyses', readingChoiceAnalysisFileName),
      normalizedGroupsPath: path.join(
        paperDir,
        'versions',
        latestVersion,
        PAPER_NORMALIZED_GROUPS_FILE_NAME,
      ),
    }
  }
  return {
    baseDir: paperDir,
    assetPath: path.join(paperDir, 'paper-asset.json'),
    analysisPath: path.join(paperDir, 'analyses', readingChoiceAnalysisFileName),
    normalizedGroupsPath: path.join(
      paperDir,
      PAPER_NORMALIZED_GROUPS_FILE_NAME,
    ),
  }
}

export function listPaperAssetVersions(paperAssetsDir, paperId) {
  const versionsDir = path.join(paperAssetsDir, paperId, 'versions')
  if (!existsSync(versionsDir)) return []
  return readdirSync(versionsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^v\d+$/.test(entry.name))
    .map((entry) => Number(entry.name.slice(1)))
    .filter((value) => Number.isInteger(value) && value > 0)
    .sort((a, b) => a - b)
}

export function parseCanonicalVersionOrdinal(name) {
  const match = typeof name === 'string' && /^v([1-9]\d*)$/u.exec(name)
  return match ? BigInt(match[1]) : null
}

export function nextPublicationOrdinal(occupied) {
  let maximum = 0n
  for (const ordinal of occupied) if (ordinal > maximum) maximum = ordinal
  if (maximum >= BigInt(Number.MAX_SAFE_INTEGER)) {
    throw Object.assign(new Error('Publication version ordinal is exhausted'), { code: 'CANONICAL_PUBLICATION_VERSION_CONFLICT' })
  }
  return Number(maximum + 1n)
}

export function publicationDiskOrdinals(versionsDir) {
  if (!existsSync(versionsDir)) return []
  return readdirSync(versionsDir, { withFileTypes: true }).filter(entry => entry.isDirectory())
    .map(entry => parseCanonicalVersionOrdinal(entry.name)).filter(ordinal => ordinal !== null)
}

export function computeNextPaperAssetVersion(paperAssetsDir, paperId) {
  return nextPublicationOrdinal(publicationDiskOrdinals(path.join(paperAssetsDir, paperId, 'versions')))
}
