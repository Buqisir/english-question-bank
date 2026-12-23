// server/figures/paperFigures.mjs — figure-render cut (fig-token P0).
//
// Server-side helper for print-renderer.mjs: given a question-group id,
// find the paper-asset
// that owns it and return that paper's figures/manifest.json entries plus
// the on-disk baseDir the figure PNGs live under (`<baseDir>/figures/`).
//
// Read-only (paper-asset.json / figures/** are data-side read-only per
// plan.md Forbidden — this module only reads, never writes). The paper is
// found with owningPaper.mjs.

import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { findOwningPaper } from './owningPaper.mjs'
import { publishedAssetPaths } from '../paper-canonical/visibility.mjs'

function readJsonFile(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'))
}

/**
 * @param {string | null | undefined} paperAssetsDir
 * @param {string | null | undefined} groupId
 * @returns {{ paperId: string, baseDir: string, figures: ReadonlyArray<object> } | null}
 *   null when paperAssetsDir/groupId is missing, or no paper-asset owns
 *   this groupId (the overwhelmingly common case — DB-only groups, or
 *   paper-asset groups whose paper has no figures/manifest.json still
 *   resolve with `figures: []`, never null, so callers can cache the
 *   "no figures" result without re-scanning).
 */
export function resolveGroupFigures(paperAssetsDir, groupId) {
  return findOwningPaper(paperAssetsDir, groupId, paperId => {
    let paths
    let asset
    try {
      paths = publishedAssetPaths(paperAssetsDir, paperId)
      if (!paths || !existsSync(paths.assetPath)) return null
      asset = readJsonFile(paths.assetPath)
    } catch { return null }
    if (!asset?.content?.groups?.[groupId]) return null

    const manifestPath = path.join(paths.baseDir, 'figures', 'manifest.json')
    let figures = []
    if (existsSync(manifestPath)) {
      try {
        const manifest = readJsonFile(manifestPath)
        figures = Array.isArray(manifest?.figures) ? manifest.figures : []
      } catch { figures = [] }
    }
    return { paperId, baseDir: paths.baseDir, figures }
  })
}
