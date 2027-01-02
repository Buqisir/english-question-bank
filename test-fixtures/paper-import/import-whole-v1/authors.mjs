// The drafts that writers, solvers and reviewers hand in while a real paper is imported. Here they are fixed: each
// one answers the request file the import wrote, copies its digest and says something plain about every item.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { loadNck1ReviewSource } from '../../../server/import-review/revisionProjection.mjs'
import { WALK_PARTS } from '../../../shared/paper-qa/walkFindings.mjs'
import { paragraphAliases } from '../../../scripts/import-pipeline/lib-lecture-short.mjs'
import { SCRIPTS } from '../repair-whole-v1/spoken.mjs'

process.env.EQB_ANALYZED_PACKAGE_FIXTURE_ONLY ??= '1'
const { objectiveFixtureGroup, publicMetadataFixture, writeStagedAnalyses } = await import('../../../scripts/verify-universal-nck1-publish.mjs')

const json = value => `${JSON.stringify(value, null, 2)}\n`
const read = file => JSON.parse(readFileSync(file, 'utf8'))
// The text as the import has corrected it, which is what its requests show.
const material = shop => loadNck1ReviewSource(shop.paperDir).materialization
const hand = (shop, file, value) => { mkdirSync(path.dirname(path.join(shop.fast, file)), { recursive: true }); writeFileSync(path.join(shop.fast, file), json(value)) }

// The shared fixture marks only the blank itself; a writer marks the words the lecture quotes.
function markTheQuote(drafts, materialization) {
  const quote = /\S+ source text/u
  for (const group of materialization.groups) {
    const draft = Object.values(drafts).find(({ groups }) => groups?.[group.groupId])
    const paragraphs = new Map(objectiveFixtureGroup(group, new Map()).paragraphs.map(({ id, text }) => [id, text]))
    for (const { kind, sourceRanges } of draft?.groups[group.groupId].teachingContent.annotations ?? []) {
      if (kind !== 'answer-evidence') continue
      for (const range of sourceRanges) {
        const found = /^__\d+__$/u.test(range.quote) && quote.exec(paragraphs.get(range.paragraphId))
        if (found) Object.assign(range, { start: found.index, end: found.index + found[0].length, quote: found[0] })
      }
    }
  }
  return drafts
}

/** Every lecture draft of the shared teaching fixture, by group. */
export function lectures(shop) {
  const folder = mkdtempSync(path.join(shop.base, 'lectures-'))
  try {
    writeStagedAnalyses(folder, material(shop))
    return markTheQuote(Object.fromEntries(readdirSync(folder).map(name => [name.slice('analysis-'.length, -'.json'.length), JSON.parse(readFileSync(path.join(folder, name), 'utf8').replaceAll('A option', 'An option')
      // A lecture quotes only what the paper prints.
      .replace(/"topic"(?!\s*:)/gu, '"learners"'))])), material(shop))
  } finally { rmSync(folder, { recursive: true, force: true }) }
}

/** @param text the wording that is to be printed for a material, where the draft from the recording is not kept */
export function confirmTranscript(shop, text = {}) {
  const { requestDigest, groups } = read(path.join(shop.fast, 'recording-transcript-request.json'))
  hand(shop, 'recording-transcript-decisions.json', { requestDigest, groups: groups.map(({ segmentId }) => ({ segmentId, decision: 'confirmed', reason: '两种识别一致，和题目选项相符。',
    ...(text[segmentId] ? { text: text[segmentId] } : {}) })) })
}

const KEYWORDS = ['图书馆', '花园', '候鸟', '净水工具', '学习技巧', '拾物归还']
/** Round two: summaries with keywords (nobody finds a print error), search metadata and the listening lecture. */
export function writeRoundTwo(shop) {
  for (let part = 1; existsSync(path.join(shop.fast, `summaries-parts/request-${part}.json`)); part++) {
    const { groups, gistGroups } = read(path.join(shop.fast, `summaries-parts/request-${part}.json`))
    hand(shop, `summaries-parts/part-${part}.json`, { unreadable: [], groups: groups.map(({ groupId, targets }) => ({ groupId, paragraphs: targets.map(({ paragraphId }, index) => ({ paragraphId, summary: `第${index + 1}段讲了一件具体的事。` })) })),
      groupNotes: [...groups.map(({ groupId }) => ({ groupId, keywords: KEYWORDS })), ...gistGroups.map(({ groupId }) => ({ groupId, keywords: KEYWORDS, gist: '李华给朋友写邮件，告知聚会时间并邀请新成员参加。' }))] })
  }
  const { binding } = read(path.join(shop.fast, 'search-metadata-request.json'))
  hand(shop, 'search-metadata-authored.json', { groups: publicMetadataFixture(material(shop), binding.sourceDigest, binding.candidateDigest).groups
    // The import adds the blank, its hint and what follows from them.
    .map(({ groupId, family, topicLabels, genre, metadata }) => ({ groupId, family, topicLabels, genre, metadata: { ...metadata,
      ...(metadata.questions ? { questions: metadata.questions.map(({ blankId: _, blankType: __, hint: ___, derived: ____, ...question }) => question) } : {}) } })) })
  const { requestDigest, sourceGroup } = read(path.join(shop.fast, 'listening-analysis-request.json'))
  const analysis = lectures(shop).listening
  for (const [index, { segmentId, sentenceTargets, questions }] of sourceGroup.material.materials.entries()) {
    const { zh } = SCRIPTS[index]
    analysis.materials[segmentId].sentences = sentenceTargets.map(({ id }, i) => ({ id, zh: zh[i].replace(/（[^）]*）/u, '') }))
    analysis.materials[segmentId].translationZh = zh.join('')
    for (const { questionId } of questions) analysis.questions[questionId].evidence.quote = sentenceTargets[0].en
  }
  hand(shop, 'listening-analysis-authored.json', { requestDigest, analysis,
    recLabels: Object.fromEntries(sourceGroup.material.materials.flatMap(({ questions }) => questions).map(({ questionId, wrongOptions }) => [questionId, { traps: Object.fromEntries(Object.keys(wrongOptions).map(label => [label, 'other'])), evidence: [] }])) })
}

/** Two writers give each group eight ways a teacher might look for it. */
export function writeSearchPhrases(shop) {
  const { groups } = read(path.join(shop.fast, 'search-phrases-request.json'))
  for (const run of [1, 2]) hand(shop, `search-phrases-authored-${run}.json`, { promptVersion: 'group-search-phrases-v1', groups: groups.map(({ groupId, profileHash }) => ({ groupId, profileHash,
    phrases: ['小镇图书馆的承诺', '学校后面的花园', '春天归来的候鸟', '不用电的净水工具', '邻居一起种菜', '失物归还的故事', '帮助村民的发明', '湖边的鸟类'].map(phrase => (run === 1 ? phrase : `${phrase}文章`)), phrasesEn: ['small town library'] })) })
}

/** Every reviewer `next.json` asks for reads all groups and has nothing to report, unless `findings` says so. */
export function writeReviews(shop, findings = []) {
  const queue = shop.next().queue.map(entry => entry.worker ?? entry).filter(({ kind }) => kind === 'lecture-review')
  for (const { outputs: [file], prompt } of queue) {
    writeFileSync(path.join(shop.root, file), json({ groups: [...prompt.matchAll(/^   - ([\w-]+)：/gmu)].map(([, group]) => group), findings }))
  }
  return queue.length
}

/** Someone who never saw the answers works the paper. @param wrong questions (`L6`, `Q21`) answered with another letter */
export function solve(shop, attempt = 'a', wrong = []) {
  const { answers, listening } = material(shop)
  const official = new Map([...answers.map(({ canonicalNumber, value }) => [`Q${canonicalNumber}`, value]), ...(listening.answers ?? []).map(({ canonicalNumber, value }) => [`L${canonicalNumber}`, value])])
  const { groups } = read(path.join(shop.fast, `blind-solve/${attempt}/questions.json`))
  hand(shop, `blind-solve/${attempt}/answers.json`, { unreadable: [], answers: groups.flatMap(({ text, questions }) => questions.map(({ id }) => ({ id, answer: wrong.includes(id) ? 'ABC'.replace(official.get(id), '')[0] : official.get(id),
    quote: text.slice(0, 20), confidence: 'high', why: '原文写明了这一点。' }))) })
}

/** Every lecture draft as a writer would hand it in. */
export function lectureDrafts(shop) {
  const drafts = lectures(shop)
  // A model essay keeps the words the paper prints in its frame.
  Object.assign(drafts.application, { officialModelAnswer: material(shop).groups.find(({ slotId }) => slotId === 'writing.application').writingTask.officialModelAnswer,
    modelAnswer: `Dear Chris,\n${drafts.application.modelAnswer} ${'We hope to see you there. '.repeat(4).trim()}\nYours,\nLi Hua` })
  drafts.continuation.modelAnswer = `Paragraph one starter. ${drafts.continuation.modelAnswer}\nParagraph two starter. They thanked her and walked home together.`
  return drafts
}

/** The lecture drafts `next.json` asks for. */
export function writeLectures(shop) {
  const drafts = lectureDrafts(shop)
  for (const { kind, outputs: [file] } of shop.next().queue) {
    if (kind !== 'lecture') continue
    mkdirSync(path.dirname(path.join(shop.root, file)), { recursive: true })
    writeFileSync(path.join(shop.root, file), json(drafts[/.*__([\w-]+)\.json$/u.exec(file)[1]]))
  }
}

/** Hands in the grammar lecture the short way (BUB-784): the full draft is taken away and the program has to write it. */
export function writeGrammarShort(shop) {
  const work = path.join(shop.fast, 'lecture')
  const request = read(path.join(work, 'requests/grammar.request.json'))
  const { group } = request.sourceGroup.material
  const translation = '短稿里的整篇译文。'
  const [first] = group.paragraphs
  writeFileSync(path.join(work, 'short/grammar.json'), json({ overview: '短稿写的简介。', translation: { [[...paragraphAliases(group).keys()].join(' ')]: translation },
    sentences: [{ at: `@a|${first.text}`, zh: translation, analysis: '先找主干，再看修饰。', underline: [first.text.split(' ')[0]] }],
    questions: Object.fromEntries(group.questions.map(({ stem, prompt }, index) => [stem, { ...(prompt ? { facet: 'given.conversion.verb-to-noun', route: 'derived-noun' } : { facet: 'no-hint.article', route: 'indefinite-first-mention' }),
      reason: '空格由句子结构定下形式。', evidence: [['clause-frame', 'grammar-fill source text', '句子框架定下形式。']], evidenceEn: ['grammar-fill source text'], evidenceZh: [translation], insertZh: '译文' }])) }))
  rmSync(request.draftPath)
  return () => Object.values(read(request.draftPath).groups)[0].overview
}

/** One handed-in draft with something wrong in it. @returns puts it right again */
export function spoilLecture(shop, group, spoil) {
  const folder = path.join(shop.fast, 'lecture/drafts')
  const file = path.join(folder, readdirSync(folder).find(name => name.endsWith(`__${group}.json`)))
  const kept = readFileSync(file)
  const draft = JSON.parse(kept)
  spoil(draft)
  writeFileSync(file, json(draft))
  return () => writeFileSync(file, kept)
}

/** The reading cards: one on a word of the first passage, none on the others. */
export function writeCards(shop) {
  const { groups } = read(path.join(shop.fast, 'reading-cards/round-1/request.json'))
  hand(shop, 'reading-cards/round-1/draft.json', { groups: groups.map(({ group, places }, index) => (index ? { group, cards: [], none: '都是熟词' }
    : { group, cards: [{ anchor: /[a-z]{7,}/u.exec(places.find(({ kind }) => kind === 'paragraph').text)[0], category: '跨学科 · 心理学', title: '一个词的来历', concept: '讲这个词从哪里来。', here: '这里说的是一件具体的事。',
      question: null, questionLine: '', flag: '', sources: [] }] })) })
}
export function checkCards(shop) {
  const { draft, cards } = read(path.join(shop.fast, 'reading-cards/round-1/check-request.json'))
  hand(shop, 'reading-cards/round-1/check.json', { draft, cards: cards.map(({ id }) => ({ id, verdict: 'ok', sources: [{ url: 'https://example.org/a', checkedOn: '2026-12-24' }] })) })
}

/** What only people hand in after publishing: the walk of this revision, and why the paper is in no series. */
export function closePaper(shop, revisionId) {
  hand(shop, `walk/${revisionId}/walk-findings.json`, { revisionId, blockers: 0, layoutFailures: 0, siteLayoutFailures: 0, parts: WALK_PARTS.map(([part]) => ({ part, status: 'ran' })) })
  hand(shop, 'done-decisions.json', { schemaVersion: 'import-done-decisions-v1', series: { none: true, reason: '合成卷，不属于任何系列。' } })
}
