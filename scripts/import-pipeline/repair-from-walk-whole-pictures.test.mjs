// Pictures in the whole repair (repair-from-walk-whole.test.mjs). A paper with pictures is slow to read, so all three go in one round.
import { deepStrictEqual, equal, match, ok } from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test, { after as afterAll } from 'node:test'
import { capturePaper, questionPages } from '../../test-fixtures/paper-import/repair-whole-v1/fixture.mjs'
import { KINDS, workshop } from '../../test-fixtures/paper-import/repair-whole-v1/run.mjs'

const shop = workshop()
const reason = '对照原卷改'
afterAll(() => shop.close())

test('pictures: a table that was cut out as one, a wider cut and a drawn figure', async () => {
  const pictured = await shop.seal('pictured', capturePaper({ questions: questionPages({ pictures: true }) }))
  const [table, cut, drawn] = ['reading.a', 'reading.b', 'reading.c'].map(pictured.media)
  const { region } = cut.extraction
  const { result, after } = await shop.repair(pictured, [
    { ruleId: 'V1.table-image', detail: { mediaId: table.mediaId, reason, rows: [{ header: true, cells: ['Day', 'Room'] }, { cells: ['Monday', 'Hall'] }, { cells: ['Friday', 'Garden'] }] } },
    { ruleId: 'V2.clean-picture', detail: { mediaId: cut.mediaId, reason, region: { ...region, width: region.width + 0.1 } } },
    { ruleId: 'V3.figure-block', detail: { mediaId: drawn.mediaId, reason, textChecked: true, block: { schemaVersion: 'figure-block-v1', canvas: { width: drawn.pixelWidth, height: drawn.pixelHeight }, fontSize: 28,
      stack: ['shape'], parts: [{ id: 'shape', kind: 'path', rect: { x: 0, y: 0, w: 100, h: 50 }, viewBox: { width: 100, height: 50 }, label: 'Lake', layers: [{ d: 'M0 0L100 0L100 50L0 50Z', fill: '#474747' }] }] } } }])
  equal(result.fixed.length, 3, JSON.stringify(result.skipped))
  match(JSON.stringify(after.materialization.groups[0].blocks), /"Monday".*"Hall"/u)
  ok(!after.materialization.media.some(({ mediaId }) => mediaId === table.mediaId))
  const shown = after.media('reading.b')
  deepStrictEqual([cut.displayVariant, shown.displayVariant.generator], [undefined, 'page-crop'])
  ok(readFileSync(path.join(after.directory, shown.displayVariant.path)).readUInt32BE(16) > cut.pixelWidth, '重截的图应当比原来宽')
  match(JSON.stringify(after.materialization), /"figure-block-v1"/u)
  deepStrictEqual([...shop.seen].sort(), KINDS.pictures)
})
