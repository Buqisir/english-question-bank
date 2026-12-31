// 獭獭短语（过生词第六套词，BUB-793）：和獭獭 3000 词同一把尺子，按考过的卷数从多到少排，50 条一组，一条最多三个常考意思。
// 名次、意思、例句在 data/vocabulary/otter-phrases/otter-phrases-v1.json。编号跟着短语走、不带名次，每年重排以后学生背过的记录还对得上。
// 一个意思一个例句：生成词组时按词组换着用（selectVocabularyExampleCandidate），例句填空就能练到不同的意思。
// 用法：QUESTION_BANK_DB=<库> node scripts/vocabulary/import-otter-phrases-program.mjs [--publish]（不带 --publish 只检查）
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { replaceVocabularyProgram } from '../../server/vocabulary/vocabularyStore.mjs'
import { ownAudio } from './import-junior-program.mjs'

const rootDir = path.resolve(import.meta.dirname, '../..')
const PROGRAM_ID = 'otter-phrases-v1'
const GROUP_SIZE = 50
const STAGE_SIZE = 200

/** 读名单。带 captionOf 的例句是考题原句，名单里只记义项编号，句子到词典的配图表里取（同一义项里图路径相同的那条图注）。 */
export function loadOtterPhrases() {
  const read = (file) => JSON.parse(readFileSync(path.join(rootDir, file), 'utf8'))
  const { phrases } = read('data/vocabulary/otter-phrases/otter-phrases-v1.json')
  const assets = read('server/paper-dictionary/otter-data/sense-assets-v2.json')
  const rows = new Map(assets.rows.map((row) => [row.senseId, row]))
  return phrases.map((item) => ({ ...item, examples: item.examples.map(({ captionOf, ...example }) => {
    if (!captionOf) return example
    const row = rows.get(captionOf)
    const slot = [row, ...(row?.rotation ?? [])].find((one) => {
      const image = one?.image ?? one
      return one?.caption && `${assets.imageBasePath}/${image.set}/${image.file}` === example.picture.path
    })
    if (!slot) throw new Error(`${item.phrase}：配图表里找不到 ${captionOf} 的这张图`)
    const { english, chinese, highlight } = slot.caption
    return { ...example, english, chinese, highlight, picture: { ...example.picture, alt: (slot.image ?? slot).alt } }
  }) }))
}

/** 有图的那句绑图；几个意思都有图时用最常考的那个。 */
function visualOf(id, examples) {
  const index = examples.findIndex((example) => example.picture)
  if (index < 0) return { key: id, version: 'none', path: '/vocabulary-assets/no-picture', alt: '没有配图', binding: { mode: 'no-picture' } }
  const { picture, english } = examples[index]
  return { key: id, version: picture.version, path: picture.path, alt: picture.alt, binding: picture.mode === 'direct-sense'
    ? { mode: 'direct-sense', displayContract: 'image_may_appear_with_headword_only' }
    : { mode: 'sentence-scene', sentenceId: `candidate-${'abc'[index]}`, sentenceTextSha256: createHash('sha256').update(english).digest('hex'),
      displayContract: 'image_and_exact_sentence_with_target_highlight' } }
}

export function buildOtterPhrasesProgram(phrases) {
  const groupCount = Math.floor(phrases.length / GROUP_SIZE) // 最后零头并进前一组、前一段
  const stageCount = Math.floor(phrases.length / STAGE_SIZE)
  const groups = Array.from({ length: groupCount }, (_, index) => {
    const startOrder = index * GROUP_SIZE + 1
    const endOrder = index + 1 === groupCount ? phrases.length : startOrder + GROUP_SIZE - 1
    const week = Math.min(Math.ceil(startOrder / STAGE_SIZE), stageCount)
    const stage = `第 ${(week - 1) * STAGE_SIZE + 1}–${week === stageCount ? phrases.length : week * STAGE_SIZE} 名`
    return { id: `otter-phrases-group-${String(index + 1).padStart(2, '0')}`, stage, week,
      group: index + 1, sourceLabel: `第 ${index + 1} 组`, startOrder, endOrder }
  })
  const entries = phrases.map((item, index) => {
    const id = `otter-phrase-${item.id}`
    const group = groups[Math.min(Math.floor(index / GROUP_SIZE), groupCount - 1)]
    const [example] = item.examples
    return { id, groupId: group.id, headword: item.phrase, phonetic: '', partOfSpeech: '短语',
      sourceMeanings: item.senses, teachingSense: item.senses.join('；'), teachingSenses: item.senses, examFrequency: 0,
      pronunciationMode: 'forms', syllables: [item.phrase], ...ownAudio(id, item.audio),
      example: { english: example.english, chinese: example.chinese, highlight: example.highlight, reviewStatus: 'approved' },
      exampleCandidates: item.examples.map(({ sense, english, chinese, highlight }, order) => ({ candidateId: 'abc'[order],
        version: 'otter-phrases-examples-v1', teachingSense: item.senses[sense], english, chinese, highlight, reviewStatus: 'approved' })),
      visual: visualOf(id, item.examples),
      source: { stage: group.stage, day: group.group, sourceOrder: index + 1, printedPage: null, verification: 'index-and-heading-reviewed', metadata: {} } }
  })
  const stages = [...new Set(groups.map((group) => group.stage))].map((stage) => {
    const own = groups.filter((group) => group.stage === stage)
    return { key: stage, label: stage, entryCount: own.at(-1).endOrder - own[0].startOrder + 1, dayStart: own[0].group, dayEnd: own.at(-1).group }
  })
  return {
    id: PROGRAM_ID, version: '2026-12-31-v1', title: '獭獭短语',
    subtitle: `考得多的排前面，不分初高中 · ${entries.length} 条`,
    sourceTitle: '37 份高考真题和 236 份模拟卷里每条短语考过的卷数',
    sourceEdition: '2026 年 12 月排，每年高考后重排',
    totalPlannedEntries: entries.length,
    structure: { dayCount: groups.length, weekCount: groups.at(-1).week, stages },
    groups, entries,
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const publish = process.argv.includes('--publish')
  const program = buildOtterPhrasesProgram(loadOtterPhrases())
  console.log(JSON.stringify({ entries: program.entries.length, groups: program.groups.length, lastGroup: program.groups.at(-1),
    withoutPicture: program.entries.filter((entry) => entry.visual.binding.mode === 'no-picture').length, stages: program.structure.stages }, null, 1))
  if (publish) {
    const db = new DatabaseSync(process.env.QUESTION_BANK_DB || path.join(rootDir, 'data/question-bank.sqlite'))
    try {
      console.log(replaceVocabularyProgram(db, program))
    } finally {
      db.close()
    }
  }
}
