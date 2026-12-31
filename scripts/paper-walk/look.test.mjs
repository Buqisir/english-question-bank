import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { WALK_PARTS } from '../../shared/paper-qa/walkFindings.mjs'
import { LOOK_REQUEST_FILE, LOOK_RESULT_FILE, applyLook, lookRequest, walkLookItem } from './look.mjs'
import { writeWalkReport } from './walk-report.mjs'

const shots = [{ file: 'a.png', kind: 'figure', what: '题图 1，电脑' }, { file: 'b.png', kind: 'sheet', what: '四款 PDF 总览' }]
const request = lookRequest({ paperId: 'p', revisionId: 'rev-1', shots, read: (file) => Buffer.from(file) })
const good = { requestDigest: request.requestDigest, items: { s1: { seen: '一张图表', problems: [] }, s2: { seen: '四行缩略图', problems: [] } } }
const look = (result) => applyLook({ request, result: () => result })

test('nobody looked, looked at other pictures, or skipped one: the part has not run', () => {
  assert.match(look(null).parts[0].reason, /还没看/u)
  const other = lookRequest({ paperId: 'p', revisionId: 'rev-1', shots, read: () => Buffer.from('repaired') })
  assert.match(applyLook({ request: other, result: () => good }).parts[0].reason, /上一次的截图/u)
  assert.equal(look({ ...good, items: { s1: good.items.s1 } }).parts[0].status, 'failed')
  assert.equal(look({ ...good, items: { ...good.items, s2: { seen: ' ', problems: [] } } }).parts[0].status, 'failed')
  assert.equal(look({ ...good, items: { ...good.items, s2: { seen: 'x', problems: [{ what: '糊', scope: '?', level: 'fail' }] } } }).parts[0].status, 'failed')
  assert.equal(applyLook({ request, result: () => { throw new SyntaxError('bad') } }).parts[0].status, 'failed')
  assert.equal(applyLook({ request: null, result: () => null }).parts[0].status, 'failed')
})

test('a look written later changes the report without another walk', () => {
  const out = mkdtempSync(path.join(tmpdir(), 'walk-look-'))
  try {
    const parts = WALK_PARTS.filter(([part]) => part !== 'look').map(([part]) => ({ part, status: 'ran' }))
    writeFileSync(path.join(out, LOOK_REQUEST_FILE), JSON.stringify(request))
    const before = writeWalkReport(out, { paperId: 'p', version: 'v1', revisionId: 'rev-1', rows: [], parts })
    assert.deepEqual([before.clean, before.counts.notRun], [false, 1])
    const items = { ...good.items, s1: { seen: '图被裁掉右边', problems: [{ what: '右边一列看不到', scope: 'paper', level: 'fail' }] },
      s2: { seen: '页脚压线', problems: [{ what: '页脚压线', scope: 'site', level: 'fail' }] } }
    writeFileSync(path.join(out, LOOK_RESULT_FILE), JSON.stringify({ ...good, items }))
    const after = writeWalkReport(out)
    assert.deepEqual([after.clean, after.counts.notRun, after.blockers, after.counts.sourceCheck, after.counts.codeTicket], [false, 0, 1, 1, 1])
    assert.match(readFileSync(path.join(out, 'summary.md'), 'utf8'), /题图 1，电脑：右边一列看不到/u)
    writeFileSync(path.join(out, LOOK_RESULT_FILE), JSON.stringify(good))
    assert.equal(writeWalkReport(out).clean, true)
    // A page of another version: every part already failed, and pictures cannot repair that.
    const wrong = WALK_PARTS.map(([part]) => ({ part, status: 'failed' }))
    assert.equal(writeWalkReport(out, { paperId: 'p', revisionId: 'rev-2', rows: [], parts: wrong }).counts.notRun, WALK_PARTS.length)
  } finally { rmSync(out, { recursive: true }) }
})

test('the work item names every picture and where the answer goes', () => {
  const item = walkLookItem({ request, dir: 'imports/x/walk/rev-1' })
  assert.deepEqual(item.files, ['imports/x/walk/rev-1/a.png', 'imports/x/walk/rev-1/b.png'])
  assert.equal(item.output, 'imports/x/walk/rev-1/look-result.json')
})
