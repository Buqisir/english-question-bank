// BUB-554: papers published with reviewed source answers, for checks of the 答案 booklet.
// Each paper goes through the real review, approval and publication. `sourceMegabytes`
// pads its question PDF with a trailing comment: real papers store 1 to 29 MB of source
// documents, and a booklet re-checks all of them before it prints one answer.
import './reviewTestLockRoot.mjs'
import path from 'node:path'
import { mkdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createImportReviewStore } from '../../server/import-review/importReviewStore.mjs'
import { createSinglePaperPromotionService } from '../../server/import-review/singlePaperPromotion.mjs'
import { createBlobStore } from '../../server/paper-import/blobStore.mjs'
import { rebuildGroupOwnershipFixture } from './groupOwnershipFixture.mjs'
import { finalizeReviewFixture, freezeReviewFixture } from './reviewPublicationFixture.mjs'

// `bankDbPath` must already hold a seeded bank (seedConfirmedCanonicalDraftFixture).
export async function publishAnswerBookletPapers({ directory, bankDbPath, paperAssetsDir, paperIds, sourceMegabytes = 0 }) {
  const before = process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY = '1'
  const { makeReviewRoot } = await import('../verify-universal-nck1-publish.mjs')
  if (before === undefined) delete process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY
  const papers = []
  for (const [index, paperId] of paperIds.entries()) {
    const work = path.join(directory, `answer-paper-${index}`)
    mkdirSync(work, { recursive: true })
    // The label lands in the PDF as hex after its end mark: two bytes a character.
    const label = `${paperId} ${'s'.repeat(sourceMegabytes * 1024 * 1024 / 2)}`
    const { reviewRoot } = makeReviewRoot(work, paperId, label, { ownIds: true })
    const projection = freezeReviewFixture(reviewRoot)
    const output = path.join(work, 'ops')
    const store = createImportReviewStore({ dbPath: path.join(output, 'review.sqlite'), filesRoot: path.join(output, 'files'), rendererBuildId: 'fixture' })
    await store.ready()
    const { revision } = finalizeReviewFixture({ directory: reviewRoot, output, projection, store })
    const promotion = createSinglePaperPromotionService({
      getStore: () => store, openDatabase: () => new DatabaseSync(bankDbPath),
      paperAssetsDir, blobStore: createBlobStore({ rootDir: path.join(output, 'blobs') }),
    })
    const result = await promotion.promoteOwner(paperId, revision.id, { intent: 'publish',
      bundleDigest: revision.bundleDigest, rendererBuildId: revision.rendererBuildId, targetVisibility: 'public' }, 'synthetic-owner')
    if (result.status !== 'published') throw new Error(`publishing ${paperId} failed: ${JSON.stringify(result.failure ?? result)}`)
    const groups = Object.values(projection.paperAsset.content.groups)
    papers.push({ paperId, groupIds: groups.map(group => group.groupId), groupTypes: groups.map(group => group.groupType) })
  }
  const db = new DatabaseSync(bankDbPath)
  try {
    if (!rebuildGroupOwnershipFixture(db, paperAssetsDir).ready) throw new Error('group ownership fixture is not ready')
  } finally {
    db.close()
  }
  return papers
}
