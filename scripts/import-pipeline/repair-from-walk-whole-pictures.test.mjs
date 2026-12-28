// Pictures in the whole repair (repair-from-walk-whole.test.mjs). A paper with pictures is slow to read, so its rounds
// also carry the given lines of the writing task, whose record has to follow a later change of the source.
import { deepStrictEqual, equal, match, ok } from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test, { after as afterAll } from 'node:test'
import { capturePaper, questionPages } from '../../test-fixtures/paper-import/repair-whole-v1/fixture.mjs'
import { KINDS, workshop } from '../../test-fixtures/paper-import/repair-whole-v1/run.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'

const shop = workshop()
const reason = '对照原卷改', GIVENS = 'writing-givens-review-v1.json'
afterAll(() => shop.close())

test('pictures: a table that was cut out as one and a drawn figure, with given lines moved; then a wider cut in the next round', async () => {
  const pictured = await shop.seal('pictured', capturePaper({ questions: questionPages({ pictures: true }) }))
  const [table, cut, drawn] = ['reading.a', 'reading.b', 'reading.c'].map(pictured.media)
  const { result, after, bundle } = await shop.repair(pictured, [
    { ruleId: 'G2.application-given-misplaced', detail: { roles: ['opening', 'closing', 'signature'], reason } },
    { ruleId: 'V1.table-image', detail: { mediaId: table.mediaId, reason, rows: [{ header: true, cells: ['Day', 'Room'] }, { cells: ['Monday', 'Hall'] }, { cells: ['Friday', 'Garden'] }] } },
    { ruleId: 'V3.figure-block', detail: { mediaId: drawn.mediaId, reason, textChecked: true, block: { schemaVersion: 'figure-block-v1', canvas: { width: drawn.pixelWidth, height: drawn.pixelHeight }, fontSize: 28,
      stack: ['shape'], parts: [{ id: 'shape', kind: 'path', rect: { x: 0, y: 0, w: 100, h: 50 }, viewBox: { width: 100, height: 50 }, label: 'Lake', layers: [{ d: 'M0 0L100 0L100 50L0 50Z', fill: '#474747' }] }] } } }])
  equal(result.fixed.length, 3, JSON.stringify(result.skipped))
  match(JSON.stringify(after.materialization.groups[0].blocks), /"Monday".*"Hall"/u)
  ok(!after.materialization.media.some(({ mediaId }) => mediaId === table.mediaId))
  match(JSON.stringify(after.materialization), /"figure-block-v1"/u)

  const [{ placed }] = after.read(GIVENS).groups
  deepStrictEqual(placed.map(({ blockId, role }) => [role, after.textOf(after.blocks.find(block => block.blockId === blockId))]), [['opening', 'Dear Chris,'], ['closing', 'Yours,'], ['signature', 'Li Hua']])

  // A wider cut in the next round changes the source again: the record of the given lines names the new source.
  const again = await shop.seal('again', bundle)
  const { region } = cut.extraction
  const second = await shop.repair(again, [{ ruleId: 'V2.clean-picture', detail: { mediaId: cut.mediaId, reason, region: { ...region, width: region.width + 0.1 } } }])
  equal(second.result.fixed.length, 1, JSON.stringify(second.result.skipped))
  const { displayVariant } = second.after.media('reading.b')
  deepStrictEqual([cut.displayVariant, displayVariant.generator], [undefined, 'page-crop'])
  ok(readFileSync(path.join(second.after.directory, displayVariant.path)).readUInt32BE(16) > cut.pixelWidth, '重截的图应当比原来宽')
  const given = second.after.read(GIVENS)
  deepStrictEqual(given, { ...again.read(GIVENS), materializationSha256: sha256(readFileSync(path.join(second.after.directory, 'materialization/nck1-source-materialization-v1.json'))) })
  ok(given.materializationSha256 !== again.read(GIVENS).materializationSha256)
  deepStrictEqual([...shop.seen].sort(), KINDS.pictures)
})
