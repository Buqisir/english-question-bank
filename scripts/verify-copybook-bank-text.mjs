// 字帖二期：题库内容变成能抄的英文（shared/copybook/copybookBankText.mjs）和整段正文指纹
// （shared/content-fingerprint passageFingerprint）。纯函数检查，不开浏览器。
// 样例是自写的短句，不是真卷原文。
import assert from 'node:assert/strict'
import { alignIndexes, fillBlankText, grammarAnswerText, transcriptText, wordCores } from '../shared/copybook/copybookBankText.mjs'
import { validateCopybookRecipe, defaultCopybookRecipe } from '../shared/copybook/copybookRecipe.mjs'
import { passageFingerprint } from '../shared/content-fingerprint/fingerprint.mjs'

// Same counting as the 挖空 thread's copybookWords: whitespace tokens that hold a letter or digit.
const words = text => text.split(/\s+/u).filter(token => /[\p{L}\p{N}]/u.test(token))
const answersOf = result => result.answerWords.map(index => words(result.text)[index].replace(/[^\p{L}\p{N}'’-]/gu, ''))

// 新卷：__41__ 记号；选项填回原文，句首大写，答案词序号对得上。
{
  const result = fillBlankText({
    kind: 'cloze',
    paragraphs: ['The old man __41__ me with a smile（微笑）. __42__, he had been waiting for hours.', 'We left at 5 pm, __43__ but happy.'],
    blanks: [{ questionNo: 42, answer: 'apparently' }, { questionNo: 41, answer: 'greeted' }, { questionNo: 43, answer: 'tired' }],
  })
  assert.equal(result.ok, true)
  assert.equal(result.text, 'The old man greeted me with a smile. Apparently, he had been waiting for hours.\nWe left at 5 pm, tired but happy.')
  assert.deepEqual(answersOf(result), ['greeted', 'Apparently', 'tired'])
}

// 语法填空：去掉空后的提示词，几种写法取第一种；多词答案每个词都算答案位。
{
  assert.equal(grammarAnswerText('which/that'), 'which')
  assert.equal(grammarAnswerText('who 或 that'), 'who')
  assert.equal(grammarAnswerText('was invented'), 'was invented')
  const result = fillBlankText({
    kind: 'grammarFill',
    paragraphs: ['The game __56__ (invent) long ago, and it is __57__（wide） played today.'],
    blanks: [{ questionNo: 56, answer: grammarAnswerText('was invented') }, { questionNo: 57, answer: 'widely' }],
  })
  assert.equal(result.ok, true)
  assert.equal(result.text, 'The game was invented long ago, and it is widely played today.')
  assert.deepEqual(answersOf(result), ['was', 'invented', 'widely'])
}

// 七选五：选项自带句号时不出两个句号；「•」这类记号不算词，序号照样对。
{
  const result = fillBlankText({
    kind: 'sevenChoices',
    paragraphs: ['• Keep a list. __36__. Then start.', '__37__'],
    blanks: [{ questionNo: 36, answer: 'It saves time.' }, { questionNo: 37, answer: 'Rest well' }],
  })
  assert.equal(result.ok, true)
  assert.equal(result.text, '• Keep a list. It saves time. Then start.\nRest well')
  assert.deepEqual(answersOf(result), ['It', 'saves', 'time', 'Rest', 'well'])
  assert.deepEqual(result.answerWords, [3, 4, 5, 8, 9])
}

// 老卷：只有裸题号（导题早期的 clozeText），按题号顺序往后找，正文里的年份、编号不误认。
{
  const result = fillBlankText({
    kind: 'cloze',
    paragraphs: ['In 1941 my phone was 41, too. Room 3.42 was 42 and cold.'],
    blanks: [{ questionNo: 41, answer: 'dead' }, { questionNo: 42, answer: 'empty' }],
  })
  assert.equal(result.ok, true)
  assert.equal(result.text, 'In 1941 my phone was dead, too. Room 3.42 was empty and cold.')
}

// 审查反例：老卷正文里有和题号相同的数字时分不清哪个是空，整段不出；答案「or」照样能填；
// 「which（或 that）」取 which；直引号里不加空格；破折号原来隔着空格的照样隔着；缩写后的空不大写。
{
  assert.equal(fillBlankText({ kind: 'cloze', paragraphs: ['She was 41 years old. Then he 41 the door and 42 out.'], blanks: [{ questionNo: 41, answer: 'opened' }, { questionNo: 42, answer: 'walked' }] }).ok, false)
  assert.equal(grammarAnswerText('or'), 'or')
  assert.equal(grammarAnswerText('which（或 that）'), 'which')
  assert.equal(grammarAnswerText('who or that'), 'who')
  const quoted = fillBlankText({ kind: 'sevenChoices', paragraphs: ['He said, "__36__" and left. I was __37__ — but fine. At 7 p.m. __38__ came.'], blanks: [{ questionNo: 36, answer: 'Go home.' }, { questionNo: 37, answer: 'tired' }, { questionNo: 38, answer: 'nobody' }] })
  assert.equal(quoted.ok, true)
  assert.equal(quoted.text, 'He said, "Go home." and left. I was tired — but fine. At 7 p.m. nobody came.')
}

// 有下划线记号的卷子不认裸数字：正文里的「32」不会被当成第 32 空。
{
  const result = fillBlankText({ kind: 'cloze', paragraphs: ['A game with 32 pieces __32__ popular.'], blanks: [{ questionNo: 32, answer: 'became' }] })
  assert.equal(result.ok, true)
  assert.equal(result.text, 'A game with 32 pieces became popular.')
}

// 宁可不给，不给错的：缺答案、找不到空、还剩没对上的空，都整段不出。
{
  const paragraphs = ['One __1__ two __2__.']
  assert.equal(fillBlankText({ kind: 'cloze', paragraphs, blanks: [{ questionNo: 1, answer: 'a' }, { questionNo: 2, answer: '' }] }).ok, false)
  assert.equal(fillBlankText({ kind: 'cloze', paragraphs, blanks: [{ questionNo: 1, answer: 'a' }, { questionNo: 3, answer: 'c' }] }).ok, false)
  assert.equal(fillBlankText({ kind: 'cloze', paragraphs, blanks: [{ questionNo: 1, answer: 'a' }] }).ok, false)
  assert.equal(fillBlankText({ kind: 'cloze', paragraphs: [], blanks: [{ questionNo: 1, answer: 'a' }] }).ok, false)
}

// 听力原文：带说话人的逐句稿同一人连着说的并一行；没有就用整段原文；中文注释照样去掉。
{
  assert.equal(transcriptText({ sentences: [{ speaker: 'W', en: 'Hi.' }, { speaker: 'W', en: 'Ready?' }, { speaker: 'M', en: 'Yes（是的）.' }] }), 'W: Hi. Ready?\nM: Yes.')
  assert.equal(transcriptText({ transcript: 'Good morning.It is late.', sentences: [{ en: 'Good morning.' }] }), 'Good morning. It is late.')
  assert.equal(transcriptText(null), '')
  // 整段稿里夹着说话人：每轮一行；没有标记的整段稿不动，原换行照留。
  assert.equal(transcriptText({ transcript: 'W: Hi, Tom. M: Hi. Woman: Late?' }), 'W: Hi, Tom.\nM: Hi.\nWoman: Late?')
  assert.equal(transcriptText({ transcript: 'Line one.\nLine two. Mr Smith: no split' }), 'Line one.\nLine two. Mr Smith: no split')
}

// 换成新版时按词对齐迁移挖空序号：对得上的换新位置，对不上的丢掉并计数。
{
  assert.deepEqual(wordCores('"Hello," she said — it\'s FINE.'), ['hello', 'she', 'said', "it's", 'fine'])
  const oldWords = wordCores('The boy went to the old park yesterday.')
  const newWords = wordCores('Yesterday the young boy went to the park.')
  // 旧 1=boy 2=went 5=old 6=park → 新 boy=3 went=4 park=7；old 对不上。
  assert.deepEqual(alignIndexes(oldWords, newWords, [1, 2, 5, 6]), { indexes: [3, 4, 7], dropped: 1 })
  assert.deepEqual(alignIndexes(oldWords, oldWords, [0, 3]), { indexes: [0, 3], dropped: 0 })
  assert.deepEqual(alignIndexes(oldWords, newWords, [99, -1]), { indexes: [], dropped: 2 })
  assert.deepEqual(alignIndexes(oldWords, newWords, []), { indexes: [], dropped: 0 })
  assert.deepEqual(alignIndexes(oldWords, oldWords, [1, 1]), { indexes: [1], dropped: 0 })
  // 句中的大写字母加冒号不是说话人。
  assert.equal(transcriptText({ transcript: 'Write the letter W: it is easy. Room M: 5.' }), 'Write the letter W: it is easy. Room M: 5.')
}

// 正文指纹：只改写法（引号、空白、大小写）不变；改了字（包括答案）就变。
{
  const base = passageFingerprint('He said, "It\'s fine."  Then left.')
  assert.match(base, /^[0-9a-f]{16}$/u)
  assert.equal(passageFingerprint('he said, “It’s fine.” then left.'), base)
  assert.notEqual(passageFingerprint('He said, "It\'s good." Then left.'), base)
  assert.equal(passageFingerprint('   '), null)
}

// 配方：题库来源的 anchor 原样留下，不合格的变 null（不报错），旧配方没有 anchor 照样通过。
{
  const block = anchor => ({ id: 'a', text: 'x', source: { kind: 'bank', paperId: 'paper-x', groupId: 'g', part: 'transcript', fingerprint: '0123456789abcdef', anchor, label: '卷' } })
  const recipe = (...blocks) => ({ ...defaultCopybookRecipe('测试'), blocks })
  const kept = validateCopybookRecipe(recipe(block('transcript:listening-text-3')))
  assert.equal(kept.ok, true)
  assert.equal(kept.recipe.blocks[0].source.anchor, 'transcript:listening-text-3')
  assert.equal(validateCopybookRecipe(recipe(block('Bad Anchor!'))).recipe.blocks[0].source.anchor, null)
  const old = validateCopybookRecipe(recipe(block(undefined)))
  assert.equal(old.ok, true)
  assert.equal(old.recipe.blocks[0].source.anchor, null)
}

console.log('verify-copybook-bank-text: ok')
