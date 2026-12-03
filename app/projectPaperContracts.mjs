import {
  canonicalAuthorityRef, paper2026ISuccessorCandidateAuthorityRef,
  canonicalAuthorityReferences, resolveCanonicalAuthority,
  authorityArtifactDigest,
  closureAdmitsApplicationDrawingArea, closureAdmitsApplicationPromptFigures,
  closureAdmitsInImageOptionLabelMeasurements, closureAdmitsMultipleWritingNotices,
  closureAdmitsReadingStemFigures,
} from '../shared/paper-canonical/authority.mjs'
import {
  consumerContractRefs, consumerContractReferences, resolveConsumerContract,
  resolveConsumerPresentation, consumerRendersApplicationDrawingArea,
  consumerRendersApplicationPromptFigures, consumerRendersReadingStemFigures,
} from '../shared/paper-canonical/consumers.mjs'
// Runs the Node-only cross-check binding the standalone renderer typography
// import to the canonical descriptor and digest.
import '../shared/paper-canonical/sectionHeadingContract.mjs'
import { projectVisibleStructureProfiles } from '../shared/paper-canonical/visibleStructureProfiles.mjs'

function projectAuthority(ref) {
  const { closure } = resolveCanonicalAuthority(ref)
  const typography = closure.artifacts['renderer-typography']
  const rhythm = closure.artifacts['renderer-cloze-rhythm']
  const isCurrent = ref === canonicalAuthorityRef
  return {
    authorityRef: ref,
    artifactDigests: {
      'renderer-grammar-fill-rhythm': authorityArtifactDigest(closure, 'renderer-grammar-fill-rhythm'),
    },
    ...(isCurrent ? {
      manifest: { artifacts: closure.manifest.artifacts.filter(artifact => artifact.id === 'renderer-typography') },
    } : {}),
    artifacts: {
      ...(typography ? { 'renderer-typography': isCurrent ? typography : { schemaVersion: typography.schemaVersion } } : {}),
      ...(rhythm ? { 'renderer-cloze-rhythm': {
        horizontalChoiceGeometry: { rendererMapping: rhythm.horizontalChoiceGeometry.rendererMapping },
      } } : {}),
    },
    applicationDrawingArea: closureAdmitsApplicationDrawingArea(closure),
    applicationPromptFigures: closureAdmitsApplicationPromptFigures(closure),
    inImageOptionLabelMeasurements: closureAdmitsInImageOptionLabelMeasurements(closure),
    multipleWritingNotices: closureAdmitsMultipleWritingNotices(closure),
    readingStemFigures: closureAdmitsReadingStemFigures(closure),
  }
}

function projectConsumer(ref) {
  const { contract } = resolveConsumerContract(ref)
  return {
    ref,
    contract: {
      consumerId: contract.consumerId,
      version: contract.version,
      contractDigest: contract.contractDigest,
      authorityManifestDigest: contract.authorityManifestDigest,
    },
    presentation: resolveConsumerPresentation(ref),
    applicationDrawingArea: consumerRendersApplicationDrawingArea(ref),
    applicationPromptFigures: consumerRendersApplicationPromptFigures(ref),
    readingStemFigures: consumerRendersReadingStemFigures(ref),
  }
}

process.stdout.write(JSON.stringify({
  canonicalAuthorityRef, paper2026ISuccessorCandidateAuthorityRef, consumerContractRefs,
  authorities: canonicalAuthorityReferences.map(projectAuthority),
  consumers: consumerContractReferences.map(projectConsumer),
  visibleStructure: projectVisibleStructureProfiles(resolveCanonicalAuthority),
}))
