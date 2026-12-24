import assert from 'node:assert/strict'
import test from 'node:test'
import { checkListeningAnalysis } from './listeningAnalysis.mjs'

const analysis = ({ transcript, translationZh, summaryZh = '两人聊天。', reasonZh = '选 A。', distractors = [] }) => ({
  materials: { m1: { segmentId: 'listening-text-1', questionIds: ['question:listening:1'], transcript, translationZh, summaryZh } },
  questions: { 'question:listening:1': { questionId: 'question:listening:1', reasonZh, distractors } },
})
const rules = given => checkListeningAnalysis(analysis(given)).map(({ ruleId }) => ruleId.split('.')[0])

const transcript = 'M: Our team has a strong defense.\nW: We will win by two goals.\nM: I hope so.'
const translationZh = '男：我们队防守很强。\n女：我们会赢两球。\n男：但愿如此。'

test('a complete translation and a right explanation pass', () => {
  assert.deepEqual(rules({ transcript, translationZh, reasonZh: '男士说防守很强（a strong defense），女士认为会赢（win by two goals）。' }), [])
  assert.deepEqual(checkListeningAnalysis(null), [])
})

test('LA1: a lost turn, or a translation far too short', () => {
  assert.deepEqual(rules({ transcript, translationZh: '男：我们队防守很强……但愿如此。\n女：我们会赢两球。' }), ['LA1'])
  assert.deepEqual(rules({ transcript: `${'one two three four five '.repeat(10)}.`, translationZh: '一段缩写。' }), ['LA1'])
})

test('LA1: a wrapped line, two turns on one line and printed word lists are no lost turns', () => {
  assert.deepEqual(rules({ transcript: 'M: Our team has\na strong defense. W: We will win by two goals.\nM: I hope so.\n★ 德比战（derby），同城球队的比赛。', translationZh: `${translationZh}\n附注：德比战是同城球队的比赛。` }), [])
})

test('LA2: words given to the wrong speaker', () => {
  assert.deepEqual(rules({ transcript, translationZh, distractors: [{ label: 'B', explanationZh: '女士认为防守很强（a strong defense）。' }] }), ['LA2'])
  assert.deepEqual(rules({ transcript, translationZh, reasonZh: '赢两球（two goals）是男士说的。' }), ['LA2'])
})

test('LA2: Man and Woman are the same two speakers', () => {
  assert.deepEqual(rules({ transcript: transcript.replaceAll('M:', 'Man:').replaceAll('W:', 'Woman:'), translationZh, reasonZh: '赢两球（two goals）是男士说的。' }), ['LA2'])
})

test('LA2: a name, a request to the other speaker and a phrase both say are no swap', () => {
  const named = { transcript: 'M: It was Mr. Cranston. I will win. Tell me why.\nW: Because I will win and I share your vision.', translationZh: '男：是克兰斯顿先生。我会赢。说说为什么。\n女：因为我会赢，我认同你们的愿景。' }
  assert.deepEqual(rules({ ...named, reasonZh: '女士提到克兰斯顿先生（Mr. Cranston）。女士说会赢（will win）。男士让女士说明愿景（share your vision）。' }), [])
})

test('LA2: a denied claim is no swap, and a sign in capitals does not stall the check', () => {
  assert.deepEqual(rules({ transcript, translationZh, reasonZh: '不是女士说防守很强（a strong defense）。' }), [])
  const started = performance.now()
  rules({ transcript, translationZh, reasonZh: `男士提到牌子上写着（${'NO PHOTOGRAPHY OR SMOKING IN THIS BUILDING '.repeat(20)}, please）。` })
  assert.ok(performance.now() - started < 500)
  assert.deepEqual(checkListeningAnalysis({ materials: { m1: null }, questions: {} }), [])
})

test('LA3: a note on our own transcript, in the translation, the summary or the explanation', () => {
  assert.deepEqual(rules({ transcript, translationZh: `${translationZh}\n注：人名沿用封存转写。` }), ['LA3'])
  assert.deepEqual(rules({ transcript, translationZh, summaryZh: '两人聊天。原转写保留原有用词。', reasonZh: '选 A。转写中的 320 表示 3:20。' }), ['LA3', 'LA3'])
  assert.deepEqual(rules({ transcript, translationZh, reasonZh: '选 A。刊名沿用封存原文。' }), ['LA3'])
  assert.deepEqual(rules({ transcript, translationZh, reasonZh: '他们把时间胶囊封存在地下，选 A。' }), [])
  assert.deepEqual(rules({ transcript, translationZh, reasonZh: '当前原稿标为女士所说，保留请求指定的官方答案 A。' }), ['LA3'])
  for (const reasonZh of ['选 C。源解析第3页把17题列作B，送审键已据既有裁决采用C。', '题干 Thomson 与转写 Thompson 读音相近，选 A。', '原稿强调的是比较心理，选 A。', '原文写 Kathy，题面选项为 Cathy，选 A。']) {
    assert.deepEqual(rules({ transcript, translationZh, reasonZh }), ['LA3'], reasonZh)
  }
  for (const reasonZh of ['编辑请他明天交原稿，他答应了，选 A。', '对照题面选项，选 A。', '他把论文送审，选 A。', '讲座谈能源解析，选 A。']) {
    assert.deepEqual(rules({ transcript, translationZh, reasonZh }), [], reasonZh)
  }
})

test('LA4: a sentence without Chinese is named, line wraps counted as the page shows them', () => {
  const passes = [{ start: 1, end: 2 }]
  const text = 'I left it\nat home. Oh! ★'
  const sentence = (id, from, to, zh) => ({ id, en: text.slice(from, to), utf16Start: from, utf16End: to, passes, ...(zh === undefined ? {} : { zh }) })
  const missing = (...sentences) => checkListeningAnalysis({ materials: { m1: { segmentId: 's', transcript: text, translationZh: '忘在家里了。哦！', sentences } }, questions: {} })
    .filter(({ ruleId }) => ruleId.startsWith('LA4')).map(({ excerpt, level }) => [excerpt, level])
  assert.deepEqual(missing(sentence('s:1', 0, 9, '忘在家里了。'), sentence('s:2', 10, 18), sentence('s:3', 19, 22, ' '), sentence('s:4', 23, 24)), [['s:3：Oh!', 'fail']])
  assert.deepEqual(missing(sentence('s:1', 0, 9), sentence('s:3', 19, 22)), [], 'an old paper with no Chinese by sentence')
})
