// BUB-493: local reader for source-reference figures stored beside a sidecar
// as source-references/figures/<sha256>.png (storage rules S1/S2).
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { sha256, stableStringify } from '../../shared/paper-canonical/stable.mjs'
import { SOURCE_REFERENCE_FIGURE_DIRECTORY } from '../../server/paper-import/sourceReferenceImages.mjs'
import { detachSidecarFigures, SOURCE_REFERENCES_FILE } from '../../server/paper-import/sourceReferences.mjs'
import { hydratedEvidenceBase } from './review-target.mjs'

// {path: sha256} of the sealed base revision a repair bundle was restored from.
export function baseRevisionRetained(paperDir) {
  const files = hydratedEvidenceBase(paperDir)?.revision?.manifest?.files
  return files ? Object.fromEntries(files.map(file => [file.path, file.sha256])) : null
}

const figurePath = new RegExp(`^${SOURCE_REFERENCE_FIGURE_DIRECTORY}/[a-f0-9]{64}\\.png$`, 'u')

export function directoryFigureReader(directory) {
  return relativePath => {
    if (!figurePath.test(relativePath || '')) return null
    const file = path.join(directory, ...relativePath.split('/'))
    if (!existsSync(file) || !lstatSync(file).isFile()) return null
    return readFileSync(file)
  }
}

// Product freezing and every Review push rest embedded figure PNGs beside the
// sidecar first (rule S1), whichever tool last wrote it (finalize,
// mark/text/listening repairs). A sidecar byte-identical to the restored base
// revision's (or the caller's retained set) stays as is. Rewrites the JSON with
// stableStringify, the finalize serialization.
export function restSourceReferenceFigures(paperDir, retained = baseRevisionRetained(paperDir)) {
  const file = path.join(paperDir, SOURCE_REFERENCES_FILE)
  if (!existsSync(file)) return { changed: false, files: [] }
  const bytes = readFileSync(file)
  if (retained && retained[SOURCE_REFERENCES_FILE] === sha256(bytes)) return { changed: false, files: [] }
  const sidecar = JSON.parse(bytes.toString('utf8'))
  const reader = directoryFigureReader(paperDir)
  const { sidecar: detached, files } = detachSidecarFigures(sidecar, reader)
  for (const [relative, figure] of Object.entries(files)) {
    const target = path.join(paperDir, ...relative.split('/'))
    if (existsSync(target)) {
      if (!readFileSync(target).equals(figure)) throw new Error(`Figure file ${relative} exists with other bytes`)
      continue
    }
    mkdirSync(path.dirname(target), { recursive: true })
    const temporary = `${target}.${randomUUID()}.tmp`
    writeFileSync(temporary, figure, { flag: 'wx' })
    renameSync(temporary, target)
  }
  if (stableStringify(detached) === stableStringify(sidecar)) return { changed: false, files: Object.keys(files) }
  const temporary = `${file}.${randomUUID()}.tmp`
  writeFileSync(temporary, `${stableStringify(detached)}\n`, { flag: 'wx' })
  renameSync(temporary, file)
  return { changed: true, files: Object.keys(files) }
}
