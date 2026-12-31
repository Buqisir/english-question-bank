import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

function digestBytes(bytes) {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`
}

function parseJson(bytes, reject, label) {
  try {
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    reject(`${label} is invalid`)
  }
}

const docxMediaType =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

function safeEvidencePath(relativePath, reject, label) {
  if (
    typeof relativePath !== 'string'
    || !relativePath.startsWith('source-evidence/')
    || relativePath.includes('..')
    || path.isAbsolute(relativePath)
  ) reject(`${label} path is invalid`)
}

// A Ticket 26 source-capture wrapper is itself the sealed Publication source;
// its asset-projection evidence is the one complete Paper Asset representation
// that Screen and Print consumers may derive. No caller-owned asset mirror is
// accepted here.
export function loadCanonicalSourceAssetRepresentation({
  sourceAsset,
  versionDir,
  reject,
  label,
  allowMaterialization = false,
  readEvidence = (file) => existsSync(file) ? readFileSync(file) : null,
}) {
  // These consumers already have a validated Canonical projection. Materialized
  // sources have no legacy Paper Asset chrome or page-break hints to supplement it.
  if (allowMaterialization && (sourceAsset?.schemaVersion?.startsWith('nck1-source-materialization-v')
    || sourceAsset?.schemaVersion === 'nck1-analyzed-package-content-v1')) {
    return { asset: sourceAsset, digest: null, kind: 'source_materialization' }
  }
  if (Array.isArray(sourceAsset?.content?.blocks)) {
    return { asset: sourceAsset, digest: null, kind: 'source_asset' }
  }
  if (sourceAsset?.schemaVersion !== 'source-capture-v1') {
    reject(`${label} blocks are invalid`)
  }
  const documents = Array.isArray(sourceAsset.documents) && sourceAsset.documents.filter(
    (document) => Array.isArray(document?.roles) && document.roles.includes('asset-projection'),
  )
  if (documents?.length !== 1) reject(`${label} identity is ambiguous`)
  const document = documents[0]
  const ref = document.immutableArtifactRef
  safeEvidencePath(ref?.relativePath, reject, label)
  const sourcePath = path.join(versionDir, ref.relativePath)
  const sourceBytes = readEvidence(sourcePath)
  if (!sourceBytes) reject(`${label} is unavailable`)
  const sourceDigest = digestBytes(sourceBytes)
  if (
    sourceDigest !== document.sha256
    || sourceDigest !== ref.sha256
    || sourceBytes.byteLength !== ref.byteLength
  ) reject(`${label} digest disagrees`)
  const asset = parseJson(sourceBytes, reject, label)
  if (!Array.isArray(asset?.content?.blocks)) reject(`${label} blocks are invalid`)
  return { asset, digest: sourceDigest, kind: 'legacy_source_capture' }
}

// Canonical publications and production backfills store the sealed bytes in
// canonical/source-asset.bin. Original archives keep them in paper-asset.json.
export function readSealedPublicationSource(versionDir) {
  for (const relative of ['canonical/source-asset.bin', 'paper-asset.json']) {
    const file = path.join(versionDir, relative)
    if (existsSync(file)) return readFileSync(file)
  }
  return null
}

export function loadPublicationBoundSourceAssetRepresentation({
  versionDir,
  publicationSource,
  reject,
  label,
  allowMaterialization = false,
  sealedDocxOnly = false,
  validatedScreenSource,
}) {
  if (!publicationSource) reject(`${label} publication binding is unavailable`)
  const isDocx = publicationSource.mediaType === docxMediaType
  const sealedBytes = validatedScreenSource?.sourceAsset ?? readSealedPublicationSource(versionDir)
  if (!sealedBytes) reject(`${label} asset is unavailable`)
  if (
    sealedBytes.byteLength !== publicationSource.byteLength
    || (!validatedScreenSource && digestBytes(sealedBytes) !== publicationSource.sha256)
  ) {
    reject(`${label} digest disagrees`)
  }
  let sourceAsset
  if (isDocx && sealedDocxOnly) return { kind: 'docx_source', asset: sealedBytes }
  if (isDocx) {
    if (validatedScreenSource) {
      sourceAsset = validatedScreenSource.compatibilityAsset
      if (!sourceAsset) return { kind: 'docx_source', asset: sealedBytes }
    } else {
      const assetPath = path.join(versionDir, 'paper-asset.json')
      const projection = existsSync(assetPath) && readFileSync(assetPath)
      if (!projection || projection.equals(sealedBytes)) return { kind: 'docx_source', asset: sealedBytes }
      sourceAsset = parseJson(projection, reject, label)
    }
  } else {
    sourceAsset = validatedScreenSource?.compatibilityIsSealed
      ? validatedScreenSource.compatibilityAsset : parseJson(sealedBytes, reject, label)
  }
  return loadCanonicalSourceAssetRepresentation({
    sourceAsset,
    versionDir,
    reject,
    label,
    allowMaterialization,
  })
}
