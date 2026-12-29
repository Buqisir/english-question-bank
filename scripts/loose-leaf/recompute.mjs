// The recipes of the ownership table: every value that follows the whole paper or the rules, worked out
// from the files in a directory. It calls the same code the import and publication use.
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  buildNck1ReviewProjection, loadNck1ReviewSource, reviewBundleFilePathsForProjection,
} from '../../server/import-review/revisionProjection.mjs'
import { reviewBundleDigest } from '../../server/import-review/importReviewStore.mjs'
import { nck1OcrEvidenceDigest, nck1OcrSourceSetDigest } from '../../server/paper-import/nck1OcrSourceEvidence.mjs'
import { productInputDigest } from '../../server/paper-import/frozenProducts.mjs'
import { canonicalAuthorityReferences } from '../../shared/paper-canonical/authority.mjs'
import { importCanonicalCandidate } from '../../shared/paper-canonical/compiler.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { CONFIRMATION, MATERIALIZATION, OCR_EVIDENCE, OCR_REPORT, PRODUCTS, REFERENCES, refuse } from './pages.mjs'

// What the Candidate is compiled from; the rest of the bundle only follows it.
export const CANDIDATE_INPUTS = Object.freeze([
  'config.json', 'materialization/listening-audio/segments-v1.json', 'universal-source-manifest.json', MATERIALIZATION,
  'spelling-review-v1.json', 'listening-instruction-correction-v1.json', 'paragraph-join-review-v1.json', 'answer-corrections.json',
])

export const authorityName = ref => `${ref.manifestId} ${ref.manifestVersion}`

export function findAuthority(wanted) {
  return canonicalAuthorityReferences.find(ref => ref.manifestId === wanted?.manifestId && ref.manifestVersion === wanted.manifestVersion
    && ref.manifestDigest === wanted.manifestDigest) ?? refuse(`目录写的规则版本 ${wanted?.manifestVersion} 不存在或校验值不符`)
}

export class Recompute {
  #cache = new Map()

  /** `ensure(file)` writes a file first when binding; when splitting the files are already there. */
  constructor({ dir, paperId, files, authority = null, ensure = () => {} }) {
    Object.assign(this, { dir, paperId, files, authority, ensure })
  }

  once(name, make) {
    if (!this.#cache.has(name)) this.#cache.set(name, make())
    return this.#cache.get(name)
  }

  bytes(file) {
    if (!this.files.includes(file)) refuse(`整包里没有 ${file}`)
    this.ensure(file)
    return readFileSync(path.join(this.dir, file))
  }

  json(file) { return JSON.parse(this.bytes(file)) }
  sha(file) { return this.once(`sha ${file}`, () => { const bytes = this.bytes(file); return { sha256: sha256(bytes), byteLength: bytes.length } }) }

  loaded() {
    return this.once('loaded', () => {
      for (const file of CANDIDATE_INPUTS) if (this.files.includes(file)) this.ensure(file)
      return loadNck1ReviewSource(this.dir)
    })
  }

  compile(authority) {
    const { candidate, issues } = importCanonicalCandidate(this.loaded().sourceInput, undefined, authority ? { materializationAuthorityRef: authority } : {})
    if (!candidate || issues.length) refuse(`按这版规则编不出候选：${issues[0]?.message ?? '无候选'}`)
    return candidate
  }

  candidate() { return this.once('candidate', () => this.compile(this.authority)) }

  /** The authority that gives `candidateDigest`: today's choice first, then every retained one. */
  adoptAuthority(candidateDigest) {
    const attempt = authority => {
      const { candidate } = importCanonicalCandidate(this.loaded().sourceInput, undefined, authority ? { materializationAuthorityRef: authority } : {})
      return candidate?.candidateDigest === candidateDigest ? candidate : null
    }
    let found = attempt(null)
    for (const ref of found ? [] : canonicalAuthorityReferences.toReversed()) if ((found = attempt(ref))) break
    if (!found) refuse('没有一版规则能算出这份卷的 candidateDigest')
    this.authority = findAuthority(found.authority)
    this.#cache.set('candidate', found)
    return this.authority
  }

  /** The whole-paper projection, worked out before the PDF list exists. `replayAs` stands in for a producer version the file never had. */
  projection(replayAs) {
    return this.once('projection', () => {
      for (const file of this.files) if (file !== PRODUCTS) this.ensure(file)
      const references = path.join(this.dir, REFERENCES)
      const original = replayAs ? readFileSync(references) : null
      if (replayAs) writeFileSync(references, JSON.stringify({ ...JSON.parse(original), producerVersion: replayAs }))
      try {
        const projection = buildNck1ReviewProjection(this.dir)
        if (projection.candidateDigest !== this.candidate().candidateDigest) refuse('整卷投影用的规则版本和目录写的不同')
        this.ensure(PRODUCTS)
        const files = reviewBundleFilePathsForProjection(this.dir, projection)
        if (original) writeFileSync(references, original)
        return { projection, files, listening: projection.reviewedListening }
      } finally { if (original) writeFileSync(references, original) }
    })
  }

  printInputDigest() {
    const { files, listening } = this.projection()
    return productInputDigest(this.dir, files, listening)
  }

  /** The sealed manifest: computed fields around the few the catalog keeps. */
  manifest(kept) {
    const { projection, files } = this.projection()
    const report = this.json(OCR_REPORT)
    const manifest = {
      schemaVersion: kept.schemaVersion, paperId: this.paperId, paperName: this.value('paperName'),
      ...(kept.expectedBaseRevisionId ? { expectedBaseRevisionId: kept.expectedBaseRevisionId } : {}),
      sourceDigest: this.value('sourceDigest'), candidateDigest: this.value('candidateDigest'), visibleStructureDigest: projection.visibleStructureDigest,
      importProfile: this.json('config.json').importProfile,
      paragraphSummariesDigest: this.sha('paragraph-summaries-v1.json').sha256, publicSearchMetadataDigest: this.sha('public-search-metadata-v1.json').sha256,
      ...(projection.analysisDigest ? { analysisDigest: projection.analysisDigest } : {}),
      ocrCorrectionReportVersion: report.schemaVersion, ocrCorrectionReportDigest: digestJson(report),
      producerBuildId: kept.producerBuildId,
      files: files.map(({ path: file, mediaType, role }) => ({ path: file, mediaType, role, ...this.sha(file) })),
      resolvesIssueIds: kept.resolvesIssueIds,
    }
    return { ...manifest, bundleDigest: reviewBundleDigest(manifest) }
  }

  value(recipe, sibling) {
    if (recipe === 'fileSha256') return this.sha(sibling).sha256
    if (recipe === 'fileByteLength') return this.sha(sibling).byteLength
    return this.once(recipe, () => {
      switch (recipe) {
        case 'paperId': return this.paperId
        case 'provenance': return this.json('config.json').provenance
        case 'paperName': return this.value('provenance').paperName
        case 'examDate': return (({ year, month }) => ({ year, month }))(this.value('provenance'))
        case 'documents': return this.json('universal-source-manifest.json').documents.map(({ path: _path, ...document }) => document)
        case 'sourceDigest': return this.candidate().source.sha256
        case 'candidateDigest': return this.candidate().candidateDigest
        case 'materializationDigest': return digestJson(this.loaded().materialization)
        case 'materializationSha256': return this.sha(MATERIALIZATION).sha256
        case 'transcriptDigest': return digestJson(this.loaded().materialization.listening.transcript)
        case 'rawTranscriptDigest': return digestJson(this.json(MATERIALIZATION).listening.transcript)
        case 'ocrEvidenceDigest': return nck1OcrEvidenceDigest(this.json(OCR_EVIDENCE))
        case 'confirmationSha256': return this.sha(CONFIRMATION).sha256
        case 'sourceSetDigest': return nck1OcrSourceSetDigest(this.value('documents'))
        default: return refuse(`归属表写了 ${recipe}，但没有对应的算法`)
      }
    })
  }
}
