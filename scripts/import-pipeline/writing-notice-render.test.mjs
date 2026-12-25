import assert from 'node:assert/strict'
import { before, after, test } from 'node:test'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { createServer } from '../../app/node_modules/vite/dist/node/index.js'
import { buildPrintHtml } from '../../server/print-renderer.mjs'
import { writingNoticeFixture } from '../../test-fixtures/paper-canonical/writingNoticeFixture.mjs'
import { writingNoticeGroup } from '../../shared/paper-canonical/applicationWritingDisplay.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'

const require = createRequire(new URL('../../app/package.json', import.meta.url))
const { createElement } = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
let vite, PaperSurface
before(async () => {
  vite = await createServer({ root: new URL('../../app', import.meta.url).pathname,
    logLevel: 'error', server: { middlewareMode: true, hmr: false }, appType: 'custom',
    cacheDir: new URL('../../.scratch/tmp/vite-notice-test', import.meta.url).pathname })
  ;({ PaperSurface } = await vite.ssrLoadModule('/src/shared-ui/papersurface/PaperSurface.tsx'))
})
after(async () => { await vite?.close() })

for (const family of ['application', 'continuation']) {
  for (const combinedCount of [1, 2]) {
    for (const marked of [false, true]) {
      test(`${family}: ${combinedCount} combined instructions plus split tail, marks=${marked}, actual Print and Screen`, () => {
        const count = family === 'application' ? '80' : '150'
        const instructions = [`（1）词数${count}左右；`, '（2）可适当增加细节，使内容充实，行文连贯。',
          '（3）请按如下格式作答。']
        const texts = ['注意：\n' + instructions.slice(0, combinedCount).join('\n'),
          instructions[combinedCount]]
        const fixture = writingNoticeFixture({ family, texts, marked })
        const notice = writingNoticeGroup(texts)
        for (const html of [buildPrintHtml(fixture.printInput),
          renderToStaticMarkup(createElement(PaperSurface, fixture.screenProps))]) {
          const plain = html.replace(/<[^>]*>/gu, '')
          for (const text of instructions.slice(0, combinedCount + 1)) assert(plain.includes(text), text)
          if (marked) {
            assert(html.includes('data-source-marks="underline"'))
            assert(html.includes(`>${count}</span>`), 'word count mark stays on its exact source text')
            assert(html.includes('>增加细节</span>'), 'tail mark stays on its exact source text')
          }
          const tail = fixture.sourceBlocks.find(block => block.inlines?.map(node => node.text).join('') === texts[1])
          assert(html.includes(`data-canonical-block-id="${tail.nodeId}"`))
        }
        assert.deepEqual(notice.lines.map(({ blockOffset, lineIndex }) => [blockOffset, lineIndex]),
          [...Array.from({ length: combinedCount + 1 }, (_, index) => [0, index]), [1, 0]])
      })
    }
  }
}

for (const family of ['application', 'continuation']) {
  for (const marker of ['(2)', '2.']) {
    for (const marked of [false, true]) {
      test(`${family}: mixed notice preserves source tail ${marker}, marks=${marked}`, () => {
        const tail = `  ${marker} 可适当增加细节，以使行文连贯。  `
        const texts = [`注意：(1)词数${family === 'application' ? '80' : '150'}左右；`, tail]
        const fixture = writingNoticeFixture({ family, texts, marked })
        assert.equal(writingNoticeGroup(texts).lines.at(-1).text, tail.trim())
        const sourceTail = fixture.sourceBlocks.find(block =>
          block.inlines?.map(node => node.text).join('').trim() === tail.trim())
        assert(sourceTail)
        for (const html of [buildPrintHtml(fixture.printInput),
          renderToStaticMarkup(createElement(PaperSurface, fixture.screenProps))]) {
          assert(html.replace(/<[^>]*>/gu, '').includes(
            sourceTail.inlines.map(node => node.text).join('').trim(),
          ), 'mixed tail display equals trimmed source, including its numeric marker')
          if (marked) assert(html.includes('>增加细节</span>'))
        }
      })
    }
  }
}

// Frozen before the mapping change from each published paper's exact notice
// block, compiled into the same structured fixture used by the real consumers.
// Print hashes re-frozen for BUB-524: the only byte change is the cover-name rules
// appended to the inlined paperLayout.css; the notice markup is identical.
// Re-frozen again for BUB-372: the embedded paper font block gained the four
// superscript/subscript faces. With the six-face block in its place the Print
// HTML hashes to the BUB-524 values (cf149c1d…, a24dd9b8…).
// Re-frozen for BUB-615: the only byte change is the lone-closing-line rule in the inlined
// paperLayout.css. Without that rule the Print HTML hashes to efb207f3…, d174e083….
// Re-frozen for BUB-697: the only byte change is the table word-wrap rules in the inlined
// readingLayout.css. With the earlier file the Print HTML hashes to 47b9f46e…, 1ee5ee29….
const historicalBytes = {
  application: [
    'sha256:1cad90d8efedd19aa3ee4d261e0607e4deac3ab9be1156dff6a3d9303f5f1b61',
    'sha256:c827915df351bb080345067928ff441c15026820bcd6fce45fe6731936adbaf2',
  ],
  continuation: [
    'sha256:3033156d6f97796c05f204d754d179fa577601449511f5b67c8e67fd60bd2c4a',
    'sha256:c43d753fc6ea66db129ff714b35cc33c27fc6c63d3ac9381c09ef3df68c2f79a',
  ],
}
for (const paperId of ['paper-zj-2021-jun', 'paper-zj-2022-jun']) {
  for (const [index, family] of ['application', 'continuation'].entries()) {
    test(`${paperId} ${family}: published notice Print and Screen bytes stay unchanged`, () => {
      const asset = JSON.parse(readFileSync(new URL(
        `../../test-fixtures/retired-paper-assets/${paperId}/latest/paper-asset.json`, import.meta.url)))
      const notices = asset.content.blocks.filter(block => block.type === 'instruction' && block.text.startsWith('注意'))
      assert.equal(notices.length, 2)
      const fixture = writingNoticeFixture({ family, texts: [notices[index].text] })
      const output = [buildPrintHtml(fixture.printInput),
        renderToStaticMarkup(createElement(PaperSurface, fixture.screenProps))]
      assert.deepEqual(output.map(html => sha256(Buffer.from(html))), historicalBytes[family])
    })
  }
}

for (const marked of [false, true]) {
  test(`multiple application notices retain independent numbering and identities, marks=${marked}`, () => {
    const texts = ['注意：', '（1）词数80左右；', '（2）可适当增加细节。',
      '注意：（1）词数80左右；', '（2）请按如下格式作答。', '参考词汇：World Youth Skills Day']
    const fixture = writingNoticeFixture({ texts, marked, multiple: true })
    assert.equal(fixture.screenProps.multipleApplicationNotices, true)
    for (const html of [buildPrintHtml(fixture.printInput), renderToStaticMarkup(createElement(PaperSurface, fixture.screenProps))]) {
      assert.equal((html.match(/data-canonical-application-notice=""/gu) || []).length, 2)
      const plain = html.replace(/<[^>]*>/gu, '')
      assert.equal((plain.match(/词数80左右/gu) || []).length, 2)
      assert(plain.includes('参考词汇：World Youth Skills Day'))
      for (const block of fixture.sourceBlocks) assert(html.includes(`data-canonical-block-id="${block.nodeId}"`))
    }
  })
}
