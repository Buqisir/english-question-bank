import test from 'node:test'
import { deepStrictEqual, equal, match } from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'
import { cutSplicedTexts } from './repair-from-walk.mjs'
import { SPLICED_TEXT_RULE, cutAsCorrection, planSplicedCut } from './lib-spliced-text.mjs'

const essayPointer = '/groups/0/writingTask/officialModelAnswer'
const spokenPointer = '/listening/transcript/0/text'
const rubric = ['一、评分原则', '（1）词数少于60的，酌情扣分。', 'One possible version:']
const essay = ['Dear Alan,', 'Our club spent a whole day helping the nurses last week—a gift.', 'Yours,', 'Li Hua']
const script = ['W: The museum opens at nine every single morning of the week.', 'M: Sure.']
const key = ['听力原文', ...script, '21.D细节理解题。根据文中“The river has been getting warmer every year since then”可知。',
  '41.A考查动词。“When the storm hit the small town, everybody ran inside”，故选A。', '65. an']
const head = ['第一节 听下面5段录音，回答问题。', '(Text 1)']
const talk = ['Good morning, everyone, and welcome to the show—again.', 'Today we will visit the old mill by the river.', 'See you there.']
const gloss = ['◆ mill 磨坊', '◆ give sb. a hand with sth. 帮助某人做某事']

function fixture(text, pointer) {
  const lines = text.split('\n')
  const isEssay = pointer === essayPointer
  const cut = Math.ceil(lines.length / 2)
  return {
    materialization: {
      listening: { transcript: [{ segmentId: 't1', text: isEssay ? script.join('\n') : text }] },
      groups: [{ writingTask: { prompt: '写一封信', officialModelAnswer: isEssay ? text : null } },
        { blocks: [{ text: 'The river has been getting warmer every year since then.' }, { text: 'When the storm 41 the small town, everybody ran inside.' }] }],
    },
    // The run is printed across two pages.
    confirmation: { documents: [{ pages: [{ orderedItems: [{ text: '参考答案' }, ...lines.slice(0, cut).map(line => ({ text: line }))] }, { orderedItems: lines.slice(cut).map(line => ({ text: line })) }] }] },
    review: { targets: [{ jsonPointer: pointer, before: text, corrections: [...text.matchAll(/—/gu)].map(found => ({ start: found.index, before: '—', after: ' – ' })) }], listeningEdits: [] },
    analysis: null,
  }
}
const plan = (input, detail) => planSplicedCut(input, { key: 'k', ruleId: SPLICED_TEXT_RULE, detail: { reason: '后面接错了别的内容', ...detail } })
const valueAt = ({ materialization }, pointer) => (pointer === essayPointer ? materialization.groups[0].writingTask.officialModelAnswer : materialization.listening.transcript[0].text)

// One spoken text with strays on both sides, its lecture and a listening edit placed after the spelling corrections.
const heard = value => value.replaceAll('—', ' – ').replace('old mill', 'mill')
function lectured() {
  const text = [...head, ...talk, ...gloss].join('\n')
  const input = fixture(text, spokenPointer)
  const transcript = heard(text)
  input.review.listeningEdits = [{ segmentId: 't1', start: text.replaceAll('—', ' – ').indexOf('old mill'), before: 'old ', after: '' }]
  const sentence = (en, id) => ({ id, en, utf16Start: transcript.indexOf(en), utf16End: transcript.indexOf(en) + en.length })
  input.analysis = { questions: { q: { evidence: { quote: 'visit the mill' } } }, materials: { t1: { transcript, translationZh: '第一节。大家好。那里见。词注：磨坊。',
    sentences: [sentence(head[0], 's0'), sentence(heard(talk[0]), 's1'), sentence('See you there.', 's2'), sentence(gloss[0], 's3')] } } }
  return input
}
const spoken = detail => ({ jsonPointer: spokenPointer, ...detail })
const atStart = { edge: 'start', keep: 'Good morning, everyone', translationKeep: '大家好。' }
const atEnd = { edge: 'end', keep: 'See you there.', translationKeep: '那里见。' }

test('a model essay loses the rubric above it or the answer key below it and nothing else', () => {
  const above = plan(fixture([...rubric, ...essay].join('\n'), essayPointer), { jsonPointer: essayPointer, edge: 'start', keep: 'Dear Alan,', ownerRef: 'card' })
  const below = plan(fixture([...essay, ...key].join('\n'), essayPointer), { jsonPointer: essayPointer, edge: 'end', keep: 'Li Hua', ownerRef: 'card' })
  for (const planned of [above, below]) {
    equal(planned.reason, undefined)
    equal(valueAt(planned, essayPointer), essay.join('\n'))
    const [target] = planned.review.targets
    deepStrictEqual([target.before, target.corrections.map(({ start, before }) => target.before.slice(start, start + before.length))], [essay.join('\n'), ['—']])
  }
  deepStrictEqual([above.removed, below.removed], [rubric, key])
})

test('a review whose corrections all stood in the part that went reads as unchanged', () => {
  const input = fixture([...essay.map(line => line.replace('—', ' ')), ...key, '范文（略）—完'].join('\n'), essayPointer)
  Object.assign(input.review.targets[0], { decision: 'correct', note: '统一破折号' })
  const planned = plan(input, { jsonPointer: essayPointer, edge: 'end', keep: 'Li Hua', ownerRef: 'card' })
  const { decision, note, corrections } = planned.review.targets[0]
  deepStrictEqual([decision, note, corrections], ['unchanged', '', []])
})

test('a cut placed on any other line of an essay is refused', () => {
  for (const [lines, edge] of [[[...rubric, ...essay], 'start'], [[...essay, ...key], 'end']]) {
    const right = edge === 'start' ? rubric.length : essay.length - 1
    lines.forEach((keep, at) => {
      if (at === right) return
      match(plan(fixture(lines.join('\n'), essayPointer), { jsonPointer: essayPointer, edge, keep, ownerRef: 'card' }).reason ?? `第 ${at} 行没有拒收`, /范文|没截干净|没有要删的/u)
    })
  }
})

test('words of an essay among the notes, or an essay without approval, stay', () => {
  const cut = (lines, edge, keep) => plan(fixture(lines.join('\n'), essayPointer), { jsonPointer: essayPointer, edge, keep, ownerRef: 'card' }).reason ?? '没有拒收'
  const own = 'We also planted forty little trees behind the hospital.'
  for (const notes of [['注：本句可替换', own, '评分标准'], [`注：${own}（可替换）`], ['（注：结尾）', 'Yours,', 'Li Hua', '评分标准'],
    ['I hope to see you (期待).', '评分标准'], ['（注：结尾）', 'Best wishes! 祝好'], ['参考答案', own], ['听力原文', 'Yours,'], ['解析', `又见 ${own}`], ['参考答案', `1. ${own}（种树）`],
    ['（落款）Li Hua', '评分标准'], ['Li Hua【署名】', '评分标准'], ['（结尾）Thank you!（致谢）'], ['（升华）With courage, hard work, and hope, we won（点题）'], [`（注）(${own})`], [`注：“${own}”`]]) match(cut([...essay, ...notes], 'end', 'Li Hua'), /可能是范文正文|唯一一处/u)
  for (const lines of [['（开头说明写信目的）', 'Dear Peter,'], ['评分标准', '（称呼）Dear Peter,'], ['Dear Peter,', '（开头说明写信目的）'], ['Dear Peter,', 'I would like to invite you to take part in the (参加) English club.']]) {
    match(cut([...lines, 'It will be fun for everyone.', 'Yours,'], 'start', 'It will be'), /可能是范文正文/u)
  }
  const text = [...essay, ...key].join('\n')
  match(plan(fixture(text, essayPointer), { jsonPointer: essayPointer, edge: 'end', keep: 'Li Hua' }).reason, /谁批准/u)
})

test('an essay with notes on both sides takes two cuts', () => {
  const input = fixture([...rubric, ...essay, ...key].join('\n'), essayPointer)
  const detail = { jsonPointer: essayPointer, ownerRef: 'card' }
  const first = plan(input, { ...detail, edge: 'end', keep: 'Li Hua' })
  equal(valueAt(plan({ ...input, ...first }, { ...detail, edge: 'start', keep: 'Dear Alan,' }), essayPointer), essay.join('\n'))
})

test('a Chinese label or a wrapped year at the edge of an essay is never taken for the end of the notes', () => {
  for (const [lines, edge, keep, why] of [
    [['评分标准', '（评分标准）', 'Dear Al,', 'We are glad.'], 'start', '（评分标准）', /没截干净/u],
    [['评分标准', '（支持的观点）', ...essay, '（反对的观点）', 'Dear Alan,'], 'start', 'We planted', /中文行|定不下|正文/u],
    [[...essay, '（答案解析）', 'The river is warm.', '评分标准'], 'end', 'The river is warm.', /中文行/u],
    [['评分标准', '2026', 'was a good year.'], 'start', 'was a good year.', /「2026」/u],
  ]) match(plan(fixture(lines.join('\n'), essayPointer), { jsonPointer: essayPointer, edge, keep, ownerRef: 'card' }).reason ?? '没有拒收', why)
})

test('recorded words beside a note stay in the transcript', () => {
  for (const [lines, edge, keep] of [
    [['【原文】W: Hello there, Jane. (laughs) How are you today?', 'M: Fine.'], 'start', 'How are you'],
    [['【原文】Good morning, Tom, and welcome', 'to the show of the week.'], 'start', 'to the show'],
    [['（第2题）In 1998, my father, aged 20, left', 'the old town.'], 'start', 'the old town'],
    [['（第2题）Good morning, everyone. (applause) Today we visit a mill.'], 'start', 'Today we visit'],
    [['W: The bus is late.', '(5) 好的 See you tomorrow then.'], 'end', 'is late.'],
    [['W: The bus is late.', '好的 Bye.'], 'end', 'is late.'],
    [['W: The bus is late.', '◆ Now everyone please follow me to the old mill by the river. 走'], 'end', 'is late.'],
    [['W: The bus is late.', '◆ late 迟到 M: Oh no.'], 'end', 'is late.'],
  ]) match(plan(fixture(lines.join('\n'), spokenPointer), spoken({ edge, keep })).reason ?? '没有拒收', /录音|一行中间/u)
})

test('exam instructions, initials, names and tables around the notes do not stop a cut', () => {
  const lines = ['第一节', '听下面5段录音，从题中所给的A、B、C三个选项中选出最佳选项。', '(Text 1)', ...script]
  equal(valueAt(plan(fixture(lines.join('\n'), spokenPointer), spoken({ edge: 'start', keep: 'W: The museum' })), spokenPointer), script.join('\n'))
  const named = [...script, '★ 剑桥大学（University of Cambridge），是一所大学。']
  equal(valueAt(plan(fixture(named.join('\n'), spokenPointer), spoken({ edge: 'end', keep: 'M: Sure.' })), spokenPointer), script.join('\n'))
  const tools = [...essay, '（1）AI学习工具简介：介绍你使用的AI学习工具。']
  equal(valueAt(plan(fixture(tools.join('\n'), essayPointer), { jsonPointer: essayPointer, edge: 'end', keep: 'Li Hua', ownerRef: 'card' }), essayPointer), essay.join('\n'))

  const input = fixture([...script, '多维细目表', '续表'].join('\n'), spokenPointer)
  const page = input.confirmation.documents[0].pages[0]
  const item = text => ({ itemId: text, text })
  page.orderedItems = [...script, '多维细目表', '题型 | 题号\n听力\n一 | 1', '续表'].map(item)
  equal(valueAt(plan(input, spoken({ edge: 'end', keep: 'M: Sure.' })), spokenPointer), script.join('\n'))
  for (const between of ['W: One more thing.', '题型 | 题号', 'W: See you then. | M: Bye.\n对话 | 1', 'I love the club | and\nthe nurses | too', '对话\nThe river has been getting warmer | 1\n一 | 2']) {
    page.orderedItems = [...script, '多维细目表', between, '续表'].map(item)
    match(plan(input, spoken({ edge: 'end', keep: 'M: Sure.' })).reason ?? '没有拒收', /对不上/u)
  }

  for (const line of ['★ 剑桥（Now we all go to Cambridge）吧', '★ 好的（See you there）', '★ 再见（See You Tomorrow Tom）', '★ 去吧（see you tomorrow），是的', '好的I will go',
    '剑桥大学（University of Cambridge），是一所大学。', '参加AI、VR club 活动 now', '他说OKAY、YES好吗 you know']) {
    match(plan(fixture([...script, line].join('\n'), spokenPointer), spoken({ edge: 'end', keep: 'M: Sure.' })).reason ?? '没有拒收', /录音/u, line)
  }
  for (const line of ['（落款）TOM、李华', '（落款）AMY和TOM', '（升华）I中 love it', '（称呼）I、你 am happy', '在A班See you', '（1）TOM、李华', '我在A班 love you all', '（1）TOMMY、李华']) {
    match(plan(fixture([...essay, line].join('\n'), essayPointer), { jsonPointer: essayPointer, edge: 'end', keep: 'Li Hua', ownerRef: 'card' }).reason ?? '没有拒收', /正文/u, line)
  }
})

test('a cut at the head of a transcript moves corrections, listening edits, sentences and quotes with it', () => {
  const first = plan(lectured(), spoken(atStart))
  equal(first.reason, undefined)
  const both = plan({ ...lectured(), ...first }, spoken(atEnd))
  equal(both.reason, undefined)
  const kept = talk.join('\n')
  equal(valueAt(both, spokenPointer), kept)
  const [{ start }] = both.review.targets[0].corrections
  equal(kept[start], '—')
  const [edit] = both.review.listeningEdits
  equal(kept.replaceAll('—', ' – ').slice(edit.start, edit.start + edit.before.length), 'old ')
  const { transcript, translationZh, sentences } = both.analysis.materials.t1
  deepStrictEqual([transcript, translationZh, sentences.map(entry => entry.id)], [heard(kept), '大家好。那里见。', ['s1', 's2']])
  for (const { en, utf16Start, utf16End } of sentences) equal(transcript.slice(utf16Start, utf16End), en)
})

test('a mark or a note inside a line goes without the words around it', () => {
  const marked = `【原文】${talk.join('\n')}`
  equal(valueAt(plan(fixture(marked, spokenPointer), spoken(atStart)), spokenPointer), talk.join('\n'))
  const noted = talk.join('\n').replace('the old mill', 'the old mill (同义替换，mill = factory)')
  const detail = spoken({ edge: 'inside', note: '(同义替换，mill = factory)' })
  equal(valueAt(plan(fixture(noted, spokenPointer), detail), spokenPointer), talk.join('\n'))
  match(plan(fixture(noted.replace('同义替换，', ''), spokenPointer), { ...detail, note: '(mill = factory)' }).reason, /带中文的整个括注/u)
})

test('a page mark read as a line of the talk goes only when it opens page after page', () => {
  const mark = 'Lee ee ee'
  // The talk runs over a page break: its second line stands under the mark at the top of a page.
  const marked = (pages, text = [talk[0], mark, ...talk.slice(1)].join('\n')) => {
    const input = fixture(text, spokenPointer)
    const top = lines => ({ orderedItems: lines.map(line => ({ text: line })) })
    input.confirmation = { documents: [{ pages: [top([mark, '参考答案', talk[0]]), top([mark, ...talk.slice(1)]), ...Array.from({ length: pages - 2 }, () => top([mark, '别的']))] }] }
    return input
  }
  const detail = spoken({ edge: 'inside', note: mark })
  const planned = plan(marked(3), detail)
  deepStrictEqual([valueAt(planned, spokenPointer), planned.removed], [talk.join('\n'), [mark]])
  match(plan(marked(2), detail).reason, /好几页页首/u)
  match(plan(marked(3, talk.join('\n').replace('the old mill', `the ${mark} old mill`)), detail).reason, /独占一行/u)
  // The same words between other lines are not that mark, nor are they when the page tops are in another document.
  match(plan(marked(3, [...talk.slice(0, 2), mark, talk[2]].join('\n')), detail).reason, /好几页页首/u)
  const elsewhere = marked(3)
  const [own] = elsewhere.confirmation.documents
  elsewhere.confirmation.documents = [{ pages: own.pages.splice(1, 1) }, { pages: [...own.pages, own.pages[1], own.pages[1]] }]
  match(plan(elsewhere, detail).reason, /好几页页首/u)
})

test('a listening deletion that already covered the gloss keeps its share of the transcript', () => {
  const input = fixture([...talk.slice(0, 2), 'See you there. (5)', ...gloss].join('\n'), spokenPointer)
  const reviewed = input.review.targets[0].before.replaceAll('—', ' – ')
  input.review.listeningEdits = [{ segmentId: 't1', start: reviewed.indexOf(' (5)'), before: reviewed.slice(reviewed.indexOf(' (5)')), after: '' }]
  const planned = plan(input, spoken({ edge: 'end', keep: 'See you there. (5)' }))
  deepStrictEqual(planned.review.listeningEdits.map(edit => edit.before), [' (5)'])
})

test('a transcript cut one line off, unproved or out of step with its records is refused', () => {
  const lines = [...head, ...talk, ...gloss]
  for (const [edge, right] of [['start', head.length], ['end', head.length + talk.length - 1]]) {
    lines.forEach((keep, at) => {
      if (at !== right) match(plan(lectured(), spoken({ edge, keep, translationKeep: '大家好。' })).reason ?? `第 ${at} 行没有拒收`, /录音|没截干净|没有要删的/u)
    })
  }
  const cases = [
    [input => { input.confirmation.documents[0].pages[0].orderedItems[2].text = '别的行' }, atStart, /对不上/u],
    [input => { input.confirmation.documents[0].pages[0].orderedItems.splice(3, 0, { text: '页眉' }) }, atStart, /对不上/u],
    [input => { input.review.targets[0].before += 'x' }, atStart, /复核记录不同/u],
    [input => { input.review.targets[0].corrections.push({ start: head.join('\n').length - 1, before: ')\nG', after: ') G' }) }, atStart, /更正跨过/u],
    [input => { input.review.listeningEdits.push({ segmentId: 't1', start: head.join('\n').length - 1, before: ')\nGood', after: 'Good' }) }, atStart, /听力更正跨过/u],
    [input => { input.review.listeningEdits[0].scope = 'turn' }, atStart, /说话人或整句/u],
    [input => { input.review.listeningInsertions = [{ segmentId: 't1' }] }, atStart, /补听/u],
    [input => { input.analysis.materials.t1.transcript += '.' }, atStart, /和源稿不同/u],
    [input => { input.analysis.materials.t1.sentences[1].utf16Start = 3 }, atStart, /跨过了/u],
    [input => { input.analysis.questions.q.evidence.quote = gloss[1] }, atEnd, /还引着/u],
    [() => {}, { ...atStart, translationKeep: undefined }, /译文/u],
    [input => { input.analysis.materials.t1.sentences[1].zh = '大家好。' }, { ...atStart, translationKeep: '那里见。' }, /一起删掉/u],
    [() => {}, { ...atStart, keep: 'morning, everyone' }, /一行中间/u],
    [() => {}, { ...atStart, reason: 'head' }, /中文理由/u],
    [() => {}, { ...atStart, jsonPointer: '/groups/0/blocks/0/content/0/text' }, /只截/u],
  ]
  for (const [change, detail, reason] of cases) {
    const input = lectured()
    change(input)
    match(plan(input, spoken(detail)).reason ?? '没有拒收', reason)
  }
  const speaker = fixture([...talk, 'M: 你好你好，再见'].join('\n'), spokenPointer)
  match(plan(speaker, spoken(atEnd)).reason, /录音/u)
})

test('the repair cuts an essay that ran on into the script its listening lecture quotes', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'spliced-text-'))
  try {
    const { materialization, confirmation, review } = fixture([...essay, ...key].join('\n'), essayPointer)
    const at = file => path.join(directory, file)
    const source = 'materialization/nck1-source-materialization-v1.json'
    mkdirSync(at('materialization'))
    for (const [file, value] of [[source, { ...materialization, listeningSourceDecision: { heading: '听力原文' } }],
      ['materialization/nck1-ocr-source-confirmation-v1.json', confirmation], ['spelling-review-v1.json', review]]) writeFileSync(at(file), JSON.stringify(value))
    const documents = { 'analysis-listening.json': { materials: { t1: { transcript: script.join('\n') } } }, 'analysis-writing.json': { taskType: 'application', officialModelAnswer: [...essay, ...key].join('\n') } }
    const cut = { key: 'essay', detail: { jsonPointer: essayPointer, edge: 'end', keep: 'Li Hua', ownerRef: 'card', reason: '误接了听力原文' } }
    const run = (findings, texts) => { const fixed = [], skipped = []; const cuts = cutSplicedTexts({ bundle: directory, plan: { spliced: findings }, documents: texts, fixed, skipped }); return { cuts, fixed, skipped } }
    match(run([cut], { ...documents, 'analysis-writing.json': { note: `见「${key[3]}」` } }).skipped[0].reason, /还引着/u)
    const { cuts: [entry], fixed, skipped } = run([cut], documents)
    deepStrictEqual([fixed, skipped, entry.targets, entry.ownerRef], [['essay'], [], [essayPointer], 'card'])
    equal(valueAt({ materialization: JSON.parse(readFileSync(at(source), 'utf8')) }, essayPointer), essay.join('\n'))
  } finally { rmSync(directory, { recursive: true }) }
})

// BUB-675: the server replays this transcript from the confirmed page, so the source stays as printed and the review takes the notes out.
test('a replayed transcript keeps its source and loses the notes through the review, the lecture following', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'spliced-text-'))
  try {
    const lines = ['W: The bus is late—again.', 'M: It needs help. ①All of them do.（停10秒）', '①本句中 of them 存在“连读”现象。', '◆ late 迟到']
    const text = lines.join('\n')
    const { materialization, confirmation, review } = fixture(text, spokenPointer)
    const at = file => path.join(directory, file)
    const source = 'materialization/nck1-source-materialization-v1.json'
    mkdirSync(at('materialization'))
    const stored = JSON.stringify({ ...materialization, listeningSourceDecision: { heading: '听力原文' } })
    writeFileSync(at(source), stored)
    writeFileSync(at('materialization/nck1-ocr-source-confirmation-v1.json'), JSON.stringify(confirmation))
    const listeningEdits = [{ segmentId: 't1', start: heard(text).indexOf('late'), before: 'late', after: 'slow' }]
    writeFileSync(at('spelling-review-v1.json'), JSON.stringify({ ...review, schemaVersion: 'source-text-review-v3', listeningEdits }))
    writeFileSync(at('config.json'), JSON.stringify({ spellingReview: 'source-text-review-v3' }))
    const transcript = heard(text).replace('late', 'slow')
    const sentence = (en, zh, id) => ({ id, en, zh, utf16Start: transcript.indexOf(en), utf16End: transcript.indexOf(en) + en.length })
    const documents = { 'analysis-listening.json': { questions: {}, materials: { t1: { transcript, translationZh: '车又晚了。它需要帮助。①它们都是。词注：迟到',
      sentences: [sentence('It needs help.', '它需要帮助。', 's1'), sentence('①All of them do.', '①它们都是。', 's2')] } } } }
    const run = detail => {
      const fixed = [], skipped = []
      cutSplicedTexts({ bundle: directory, plan: { spliced: [{ key: 'k', detail: { jsonPointer: spokenPointer, reason: '原卷印的词注，不是录音', ...detail } }] }, documents, fixed, skipped })
      return skipped[0]?.reason
    }
    const read = file => JSON.parse(readFileSync(at(file), 'utf8'))
    match(run({ edge: 'end', keep: '（停10秒）', translationKeep: '①它们都是。' }), /没截干净/u)
    equal(run({ edge: 'inside', note: '（停10秒）', translationNote: null }), undefined)
    equal(run({ edge: 'end', keep: 'All of them do.', translationKeep: '①它们都是。' }), undefined)
    match(run({ edge: 'inside', note: '①' }), /translationNote/u)
    match(run({ edge: 'inside', note: '①', translationNote: null }), /译文里也有/u)
    equal(run({ edge: 'inside', note: '①', translationNote: '①' }), undefined) // the note line below no longer counts as a second ①
    equal(readFileSync(at(source), 'utf8'), stored)
    const next = read('spelling-review-v1.json')
    equal(next.schemaVersion, 'source-text-review-v5')
    equal(read('config.json').spellingReview, next.schemaVersion)
    const [target] = next.targets
    equal(target.before, text)
    deepStrictEqual(target.corrections.map(({ before, category }) => [before, category]), [['—', undefined], ['①', 'not_recorded'], ['（停10秒）', 'not_recorded'], [`\n${lines[2]}\n${lines[3]}`, 'not_recorded']])
    deepStrictEqual(next.listeningEdits, listeningEdits)
    const material = documents['analysis-listening.json'].materials.t1
    equal(material.transcript, 'W: The bus is slow – again.\nM: It needs help. All of them do.')
    equal(material.translationZh, '车又晚了。它需要帮助。它们都是。')
    deepStrictEqual(material.sentences.map(({ en, zh, utf16Start, utf16End }) => [en, zh, material.transcript.slice(utf16Start, utf16End)]),
      [['It needs help.', '它需要帮助。', 'It needs help.'], ['All of them do.', '它们都是。', 'All of them do.']])
    // The server would refuse a gloss inside the speech, so it is not cut either.
    const gloss = { targets: [{ jsonPointer: spokenPointer, before: 'W: A flyer（传单） for you.', corrections: [] }] }
    match(cutAsCorrection(gloss, { review: gloss, pointer: spokenPointer, cut: [10, 14] }, { reason: '词注' }).reason, /重放/u)
    const own = { targets: [{ jsonPointer: spokenPointer, before: '1. W: Hi.', corrections: [] }] }
    const number = cutAsCorrection(own, { review: structuredClone(own), pointer: spokenPointer, cut: [0, 3] }, { reason: '小题号' })
    deepStrictEqual(number.review.targets[0].corrections.map(({ before, category }) => [before, category]), [['1. ', 'not_recorded']])
  } finally { rmSync(directory, { recursive: true }) }
})

test('a mark with blanks around it moves the sentences of its lecture, and never glues two words', () => {
  for (const [before, after] of [['W: Nature. ① I just finished it.', 'W: Nature. I just finished it.'], ['W: ② I just finished it.', 'W: I just finished it.'], ['W: I just① finished it.', 'W: I just finished it.']]) {
    const input = fixture(before, spokenPointer)
    const note = /[①②]/u.exec(before)[0]
    const start = before.indexOf('I just')
    input.analysis = { questions: {}, materials: { t1: { transcript: before, sentences: [{ id: 's', en: before.slice(start), utf16Start: start, utf16End: before.length }] } } }
    const planned = plan(input, spoken({ edge: 'inside', note }))
    equal(planned.reason, undefined, before)
    equal(valueAt(planned, spokenPointer), after)
    const [{ en, utf16Start, utf16End }] = planned.analysis.materials.t1.sentences
    deepStrictEqual([en, after.slice(utf16Start, utf16End)], ['I just finished it.', 'I just finished it.'])
  }
  const twice = fixture('M: ⑦Last month he forgot.\nW: ⑦Hmm, right.', spokenPointer)
  match(plan(twice, spoken({ edge: 'inside', note: '⑦' })).reason, /唯一/u)
  equal(valueAt(plan(twice, spoken({ edge: 'inside', note: '⑦', near: 'W: ⑦Hmm' })), spokenPointer), 'M: ⑦Last month he forgot.\nW: Hmm, right.')
  match(plan(fixture('W: kind①ness matters.', spokenPointer), spoken({ edge: 'inside', note: '①' })).reason, /连在一起/u)
})

test('the cues and marks of one line come off one after another when the source itself is cut', () => {
  const input = fixture('W: ②First it was pink. ③It is unique.（停5秒）\n②本句中 was pink 存在“失去爆破”现象。', spokenPointer)
  let state = input
  const cut = detail => {
    const planned = plan(state, spoken(detail))
    equal(planned.reason, undefined, JSON.stringify(detail))
    state = { ...state, materialization: planned.materialization, review: planned.review }
  }
  cut({ edge: 'inside', note: '（停5秒）' })
  cut({ edge: 'end', keep: 'It is unique.' })
  cut({ edge: 'inside', note: '②' })
  cut({ edge: 'inside', note: '③' })
  equal(valueAt(state, spokenPointer), 'W: First it was pink. It is unique.')
})

test('the number printed on the first line of a script and our own label above it come off its head', () => {
  const numbered = fixture(['1. W: Hey, did you go last night?', 'M: What was there?'].join('\n'), spokenPointer)
  const transcript = numbered.materialization.listening.transcript[0].text
  numbered.analysis = { questions: {}, materials: { t1: { transcript, translationZh: '女：你昨晚去了吗？男：有什么？',
    sentences: [{ id: 's1', en: 'Hey, did you go last night?', utf16Start: 6, utf16End: 33 }] } } }
  const cut = plan(numbered, spoken({ edge: 'start', keep: 'W: Hey', translationKeep: '女：你昨晚' }))
  equal(cut.reason, undefined)
  equal(valueAt(cut, spokenPointer), 'W: Hey, did you go last night?\nM: What was there?')
  const [sentence] = cut.analysis.materials.t1.sentences
  equal(cut.analysis.materials.t1.transcript.slice(sentence.utf16Start, sentence.utf16End), sentence.en)
  const whole = structuredClone(numbered.analysis)
  Object.assign(whole.materials.t1.sentences[0], { en: '1. W: Hey, did you go last night?', utf16Start: 0 })
  const shorter = plan({ ...numbered, analysis: whole }, spoken({ edge: 'start', keep: 'W: Hey', translationKeep: '女：你昨晚' })).analysis.materials.t1.sentences[0]
  deepStrictEqual([shorter.en, shorter.utf16Start, shorter.utf16End], ['W: Hey, did you go last night?', 0, 30])
  whole.materials.t1.sentences[0].zh = '1. 你昨晚去了吗？'
  match(plan({ ...numbered, analysis: whole }, spoken({ edge: 'start', keep: 'W: Hey', translationKeep: '女：你昨晚' })).reason, /数字开头/u)
  // A talk runs on over the lines the page wrapped it into.
  const wrapped = fixture('1. Hi, friends from America! Welcome aboard our bus.', spokenPointer)
  const page = first => { wrapped.confirmation.documents[0].pages[0].orderedItems = [{ text: first }, { text: 'Welcome aboard our bus.' }]; return plan(wrapped, spoken({ edge: 'start', keep: 'Hi, friends' })) }
  equal(valueAt(page('1. Hi, friends from America!'), spokenPointer), 'Hi, friends from America! Welcome aboard our bus.')
  match(page('Hi, friends from America!').reason, /对不上/u)
  match(page('1.').reason, /对不上/u)
  // Another number, and words of the talk, stay.
  match(plan(fixture('2. W: Hey, did you go?\nM: No.', spokenPointer), spoken({ edge: 'start', keep: 'W: Hey' })).reason, /一行中间/u)
  match(plan(fixture('1. W: Hey, did you go?\nM: No.', spokenPointer), spoken({ edge: 'start', keep: 'did you go' })).reason, /一行中间/u)

  const labelled = fixture(talk.join('\n'), spokenPointer)
  const label = own => {
    const text = `${own}\n${talk.join('\n')}`
    labelled.materialization.listening.transcript[0].text = text
    labelled.review.targets[0] = { jsonPointer: spokenPointer, before: text, corrections: [] }
    return plan(labelled, spoken({ edge: 'start', keep: 'Good morning, everyone' }))
  }
  equal(valueAt(label('【由录音转写，非官方；未逐词听核】'), spokenPointer), talk.join('\n'))
  match(label('【由录音转写】').reason, /对不上/u)
})

test('the record of how often each segment plays follows a transcript that lost its number', () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'spliced-text-'))
  try {
    const { materialization, confirmation, review } = fixture('1. W: Hey, did you go last night?\nM: No.', spokenPointer)
    const at = file => path.join(directory, file)
    const source = 'materialization/nck1-source-materialization-v1.json'
    mkdirSync(at('materialization'))
    for (const [file, value] of [[source, materialization], ['materialization/nck1-ocr-source-confirmation-v1.json', confirmation], ['spelling-review-v1.json', review],
      ['listening-instruction-correction-v1.json', { transcriptDigest: digestJson(materialization.listening.transcript), instructions: ['twice'] }]]) writeFileSync(at(file), JSON.stringify(value))
    const skipped = []
    cutSplicedTexts({ bundle: directory, plan: { spliced: [{ key: 'k', detail: { ...spoken({ edge: 'start', keep: 'W: Hey' }), reason: '原卷印的小题号' } }] }, documents: {}, fixed: [], skipped })
    deepStrictEqual(skipped, [])
    const { listening } = JSON.parse(readFileSync(at(source), 'utf8'))
    equal(listening.transcript[0].text, 'W: Hey, did you go last night?\nM: No.')
    const record = JSON.parse(readFileSync(at('listening-instruction-correction-v1.json'), 'utf8'))
    deepStrictEqual([record.transcriptDigest, record.instructions], [digestJson(listening.transcript), ['twice']])
  } finally { rmSync(directory, { recursive: true }) }
})
