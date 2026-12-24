// 单词复习前端检查：填空卡空格长度和词一致。待传队列并进了学习记录待发箱，见 verify-study-outbox.mjs。
import assert from 'node:assert/strict'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'

const vite = await createServer({
  root: new URL('../app', import.meta.url).pathname,
  logLevel: 'error',
  server: { middlewareMode: true },
  appType: 'custom',
})
try {
  const { clozeBlank } = await vite.ssrLoadModule('/src/shared-ui/reviewCardBlank.ts')

  const nine = clozeBlank('observing')
  assert.equal(nine.first, 'o')
  assert.equal(nine.dashes.split('_').length - 1, 8, 'blank has one dash per remaining letter')
  assert.equal(nine.letters, null)
  const long = clozeBlank('responsibilities')
  assert.equal(long.letters, 16, 'a long word shows its letter count instead of a wrong-length blank')
  console.log('word review client checks passed')
} finally {
  await vite.close()
}
