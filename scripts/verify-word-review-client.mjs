// 背词页的次序（BUB-405，app/src/features/word-review/studyPlan.ts）：先复习再一组一组学，答错的在自己那段末尾换问法再出，
// 早就认识的不教不考，结果和首页减掉的数对得上。待传的作答见 verify-study-outbox.mjs，页面见 verify-word-study-pages.mjs。
import assert from 'node:assert/strict'
import { createServer } from '../app/node_modules/vite/dist/node/index.js'

const vite = await createServer({
  root: new URL('../app', import.meta.url).pathname,
  logLevel: 'error',
  server: { middlewareMode: true },
  appType: 'custom',
})
const card = (word, extra = {}) => ({
  cardId: null, senseKey: `sense:${word}`, headword: word, gloss: `${word} 义`, ask: 'choice',
  audio: { uk: `/${word}.mp3`, us: null }, choices: [{ text: '甲', right: true, fromHeadword: null }, { text: '乙', right: false, fromHeadword: 'x' }, { text: '丙', right: false, fromHeadword: 'y' }],
  image: null, altImage: { src: `/${word}.svg`, en: `A ${word}.`, highlight: word, target: { start: 2, end: 2 + word.length } }, example: { en: `One ${word}.`, zh: null, target: { start: 4, end: 4 + word.length }, from: null }, ...extra,
})
const plain = word => card(word, { choices: null, audio: null, altImage: null, ask: 'self' })
const steps = run => run.tasks.map(task => `${task.stage}:${task.card.headword}:${task.ask}`)

try {
  const { planRun, advance, mark, skipKnown, currentTask, progressOf, resultOf, quizOrder, fillOptions, groupOf, daysUntil, comeBackText } = await vite.ssrLoadModule('/src/features/word-review/studyPlan.ts')
  const { withoutAnswered } = await vite.ssrLoadModule('/src/features/word-review/studyText.ts')

  // 小测和教的次序错开。
  assert.deepEqual(quizOrder(5), [2, 4, 0, 3, 1])
  for (let size = 1; size <= 10; size += 1) assert.deepEqual([...quizOrder(size)].sort((a, b) => a - b), Array.from({ length: size }, (_, i) => i))

  const reviews = [card('r1'), card('r2', { ask: 'self' }), plain('r3')]
  const words = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(word => card(word))
  const run = planRun({ reviews, newWords: words })
  assert.deepEqual(steps(run).slice(0, 5), ['review:r1:choice', 'review:r2:self', 'review:r3:self', 'guess:a:choice', 'teach:a:self'])
  assert.deepEqual(steps(run).slice(13, 18), ['quiz:c:fill', 'quiz:e:listen', 'quiz:a:fill', 'quiz:d:listen', 'quiz:b:fill'])
  // 第二组只有两个词：凑不出三个选项，不填词。
  assert.ok(run.tasks.slice(-2).every(task => task.stage === 'quiz' && task.ask === 'listen'))

  // 复习答错：排到复习那段末尾，换一种问法，直到答对；选的换成翻，翻的换成选，没有选项的还是翻。
  let now = advance(mark(run, 'wrong'))
  assert.equal(progressOf(now).label, '2/4')
  assert.deepEqual(progressOf(now).marks, ['wrong', 'new', 'new', 'new'])
  now = advance(mark(now, 'wrong'))
  now = advance(mark(now, 'wrong'))
  assert.deepEqual(now.tasks.slice(3, 6).map(task => [task.card.headword, task.ask, task.again]), [['r1', 'self', true], ['r2', 'choice', true], ['r3', 'self', true]])
  now = advance(mark(now, 'wrong'))
  assert.equal(now.tasks[6].card.headword, 'r1', '又错了就再排一次')
  for (let i = 0; i < 3; i += 1) now = advance(mark(now, 'right'))
  assert.equal(currentTask(now).stage, 'guess')
  assert.deepEqual({ ...resultOf(now), missed: resultOf(now).missed.map(item => item.headword) }, { reviewed: 3, firstTry: 0, learned: 0, missed: ['r1', 'r2', 'r3'] })

  // 早就认识：不教也不考，第几个词的数不变。
  assert.equal(progressOf(now).label, '新词 1/5')
  now = skipKnown(now)
  assert.equal(currentTask(now).card.headword, 'b')
  assert.equal(progressOf(now).label, '新词 2/5')
  assert.ok(!now.tasks.some(task => task.stage === 'quiz' && task.card.headword === 'a'))
  while (currentTask(now).stage !== 'quiz') now = advance(now)
  assert.equal(progressOf(now).label, '小测 1/4')
  const asked = currentTask(now)
  now = advance(mark(now, 'wrong'))
  const again = now.tasks.findLast(task => task.part === asked.part)
  assert.equal(again.card, asked.card)
  assert.notEqual(again.ask, asked.ask, '小测再问换一种问法')
  while (currentTask(now)?.part === asked.part) now = advance(mark(now, 'right'))
  assert.equal(currentTask(now).card.headword, 'f', '再问完才到下一组')

  // 全组都早就认识：没有小测，直接下一组。
  let known = planRun({ reviews: [], newWords: words })
  for (let i = 0; i < 5; i += 1) known = skipKnown(known)
  assert.equal(currentTask(known).card.headword, 'f')

  // 生词本新词没有选项：够三个就看原句填词，不够就自己想再翻。
  assert.deepEqual(steps(planRun({ reviews: [], newWords: ['p', 'q', 'r'].map(plain) })).filter(step => step.startsWith('quiz')), ['quiz:r:cloze', 'quiz:p:cloze', 'quiz:q:cloze'])
  assert.ok(planRun({ reviews: [], newWords: [plain('p'), plain('q')] }).tasks.every(task => task.ask === 'self'))

  // 填词的选项：它自己加同组另外两个，不重样，每次一样。
  for (const item of words.slice(0, 5)) {
    const options = fillOptions(item, groupOf(run, run.tasks.find(task => task.card === item)))
    assert.equal(new Set(options).size, 3)
    assert.ok(options.includes(item.headword))
    assert.deepEqual(options, fillOptions(item, words.slice(0, 5)))
  }

  // 首页先照手上这一轮减：答对的去掉，答错的留着。
  const session = { reviews, newWords: words, estimateMinutes: 10, doneToday: { reviewed: 1, learned: 0 } }
  let part = planRun({ reviews, newWords: [] })
  part = advance(mark(advance(mark(part, 'right')), 'wrong'))
  const left = withoutAnswered(session, part)
  assert.deepEqual(left.reviews.map(item => item.headword), ['r2', 'r3'])
  assert.equal(left.newWords.length, 7)
  assert.deepEqual(left.doneToday, { reviewed: 3, learned: 0 })

  // 差几天按本地零点算。
  const noon = new Date(2026, 11, 24, 23, 50)
  assert.equal(daysUntil(new Date(2026, 11, 25, 0, 0).toISOString(), noon), 1)
  assert.equal(daysUntil(new Date(2026, 11, 27, 23, 0).toISOString(), noon), 3)
  assert.equal(comeBackText(1), '明天再来')
  assert.equal(comeBackText(3), '3 天后再来')
  console.log('word review client checks passed')
} finally {
  await vite.close()
}
