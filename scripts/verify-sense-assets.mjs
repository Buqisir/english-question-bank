#!/usr/bin/env node
// 义项资产表（BUB-519）：生成的表、下一批排队和重新生成的一致，校验无问题（词书卡片的 --check 要 50 秒，不放这里，
// 改了资产表后本地跑 node scripts/word-books/build-word-books.mjs --check）；
// 词条接口只给能显示的图，表没读好之前不带图、不阻塞。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { compactSenseAssets, createSenseAssets } from '../server/paper-dictionary/senseAssets.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
for (const script of ['scripts/sense-assets/build-sense-assets.mjs', 'scripts/sense-assets/build-next-queue.mjs']) {
  execFileSync(process.execPath, [script, '--check'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] })
}

const table = {
  imageBasePath: '/v',
  rows: [
    { senseId: 'w:a#s1', image: { display: true, set: 's', file: 'a.svg', width: 1024, height: 768, mode: 'sentence-scene', alt: '甲' },
      caption: { english: 'An a.', chinese: '一个甲。', highlight: 'a', source: 'owner-approved-new' } },
    { senseId: 'w:b#s1', image: { display: false, set: 's', file: 'b.svg', mode: 'direct-sense' }, caption: null },
    { senseId: 'w:c#s1', image: { display: true, set: null, file: 'c.svg', mode: 'direct-sense' }, caption: null },
    { senseId: 'w:d#s1', image: null, caption: { english: 'D.', chinese: '丁。' }, noImage: { by: 'owner' } },
  ],
}
const compact = compactSenseAssets(table)
assert.deepEqual([...compact.keys()], ['w:a#s1'], '只给能显示、有文件的图')
assert.deepEqual(compact.get('w:a#s1'), {
  image: { src: '/v/s/a.svg', width: 1024, height: 768, mode: 'sentence-scene', alt: '甲' },
  caption: { english: 'An a.', chinese: '一个甲。', highlight: 'a' },
})

let release
const pending = new Promise(resolve => { release = resolve })
const assets = createSenseAssets({ file: 'x', read: () => pending.then(() => JSON.stringify(table)), logger: { warn() { throw new Error('no warn') } } })
assert.equal(assets.of('w:a#s1'), null, '没读好之前不带图')
release()
await assets.load()
assert.equal(assets.of('w:a#s1').image.src, '/v/s/a.svg')
assert.equal(assets.of('w:b#s1'), null)

const missing = createSenseAssets({ file: 'x', read: async () => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }) }, logger: { warn() { throw new Error('ENOENT 不该告警') } } })
await missing.load()
assert.equal(missing.of('w:a#s1'), null)
console.log('sense assets ok')
