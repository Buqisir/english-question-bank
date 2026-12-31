// 獭獭 3000 词（过生词第五套词，BUB-793）：不分初高中，按考过的卷数从多到少排，50 个一组。
// 名次在 data/vocabulary/otter-3000/otter-3000-v1.json。带 base 的词从库里前几套词借意思、读音、录音、图和例句，所以要先有中考、高中、初中三套。
// 编号跟着单词走、不带名次，这样每年重排名次以后，学生背过的记录还对得上。
// 用法：QUESTION_BANK_DB=<库> node scripts/vocabulary/import-otter-3000-program.mjs [--publish]（不带 --publish 只检查）
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { getVocabularyProgram, replaceVocabularyProgram } from '../../server/vocabulary/vocabularyStore.mjs'
import { ownAudio } from './import-junior-program.mjs'

const rootDir = path.resolve(import.meta.dirname, '../..')
const PROGRAM_ID = 'otter-3000-v1'
const BASE_PROGRAMS = ['gaokao-curriculum-3000-frequency-v1', 'wanwei-round-one-v1', 'junior-pep-2024-v1']
/** 一套课和另一套不一样的地方：编号、分组、标题。 */
const COURSE = {
  key: 'otter-3000', programId: PROGRAM_ID, groupSize: 50, stageSize: 500,
  title: '獭獭 3000 词', subtitle: '考得多的排前面，不分初高中',
  sourceTitle: '37 份高考真题和 236 份模拟卷里每个词考过的卷数',
  sourceEdition: '2026 年 12 月排，每年高考后重排',
}

/** 图离开它画的那句看不懂的词，把图和那句一起搬过来，重新编号绑好。 */
function borrowExamples(base) {
  const bound = base.visual.binding?.mode === 'sentence-scene' ? base.visualExample ?? base.example : null
  const exampleCandidates = [base.example, ...(base.visualExample ? [base.visualExample] : [])].map((example, index) => ({
    candidateId: 'ab'[index], version: 'otter-3000-examples-v1', teachingSense: base.teachingSenses[0],
    english: example.english, chinese: example.chinese, highlight: example.highlight, reviewStatus: 'approved' }))
  return { exampleCandidates, visual: bound
    ? { ...base.visual, binding: { ...base.visual.binding, sentenceId: `candidate-${base.visualExample ? 'b' : 'a'}`, sentenceTextSha256: createHash('sha256').update(bound.english).digest('hex') } }
    : base.visual }
}

export function buildOtter3000Program(db, words, course = COURSE) {
  const { groupSize: GROUP_SIZE, stageSize: STAGE_SIZE } = course
  const bases = new Map()
  for (const programId of BASE_PROGRAMS) {
    const program = getVocabularyProgram(db, programId) // 读出来的已经换成新配图和新录音
    if (!program) throw new Error(`库里没有 ${programId}，先导入。`)
    for (const entry of program.entries) bases.set(entry.id, entry)
  }
  const stageCount = course.stageCount ?? Math.floor(words.length / STAGE_SIZE) // 最后零头并进前一段
  const stageOf = (order) => {
    const index = Math.min(Math.ceil(order / STAGE_SIZE), stageCount)
    return { index, label: `第 ${(index - 1) * STAGE_SIZE + 1}–${index === stageCount ? words.length : index * STAGE_SIZE} 名` }
  }
  const groupCount = Math.floor(words.length / GROUP_SIZE)
  const groups = Array.from({ length: groupCount }, (_, index) => {
    const startOrder = index * GROUP_SIZE + 1
    const endOrder = index + 1 === groupCount ? words.length : startOrder + GROUP_SIZE - 1
    const stage = stageOf(startOrder)
    return { id: `${course.key}-group-${String(index + 1).padStart(2, '0')}`, stage: stage.label, week: stage.index,
      group: index + 1, sourceLabel: `第 ${index + 1} 组`, startOrder, endOrder }
  })
  const usedBases = new Set()
  const entries = words.map((word, index) => {
    const sourceOrder = index + 1
    const group = groups[Math.min(Math.floor(index / GROUP_SIZE), groupCount - 1)]
    const id = `${course.key}-${word.word.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '')}`
    const base = word.base ? bases.get(word.base) : null
    if (word.base && !base) throw new Error(`前几套词里没有 ${word.base}`)
    const source = { stage: group.stage, day: group.group, sourceOrder, printedPage: null, verification: 'index-and-heading-reviewed',
      metadata: base ? { basedOn: base.id } : {} }
    if (!base) {
      const parts = (accent) => [{ spelling: word.word, phonetic: word.phonetics[accent] }]
      return { id, groupId: group.id, headword: word.word, phonetic: word.phonetics.british, phonetics: word.phonetics, partOfSpeech: word.partOfSpeech,
        sourceMeanings: word.senses, teachingSense: word.senses.join('；'), teachingSenses: [word.senses.join('；')], examFrequency: 0,
        pronunciationMode: 'syllables', syllables: parts('british'), pronunciationParts: { american: parts('american'), british: parts('british') },
        ...ownAudio(id, word.audio), example: { ...word.example, reviewStatus: 'approved' },
        visual: word.pictureOf // 和 father 一张图的 dad 这类
          ? (({ version, path: file, alt }) => ({ key: id, version, path: file, alt }))(bases.get(word.pictureOf).visual)
          : { key: id, version: 'none', path: '/vocabulary-assets/no-picture', alt: '没有配图', binding: { mode: 'no-picture' } }, source }
    }
    // disc、disk 借的是同一条：一套词里录音编号不能重复，后一个换成自己的编号
    const again = usedBases.has(base.id)
    usedBases.add(base.id)
    const audioOf = (asset, accent) => (asset && again ? { ...asset, key: `${id}:${accent}` } : asset)
    const { exampleCandidates, visual } = borrowExamples(base)
    return { ...base, id, groupId: group.id, headword: word.word, examFrequency: 0,
      audio: audioOf(base.audio, 'american'),
      ...(base.audioVariants ? { audioVariants: { american: audioOf(base.audioVariants.american, 'american'), british: audioOf(base.audioVariants.british, 'british') } } : {}),
      example: { ...base.example, reviewStatus: 'approved' },
      exampleCandidates, visual: { ...visual, key: id }, source }
  })
  const stages = [...new Set(groups.map((group) => group.stage))].map((stage) => {
    const own = groups.filter((group) => group.stage === stage)
    return { key: stage, label: stage, entryCount: own.at(-1).endOrder - own[0].startOrder + 1, dayStart: own[0].group, dayEnd: own.at(-1).group }
  })
  return {
    id: course.programId, version: '2026-12-31-v1', title: course.title,
    subtitle: `${course.subtitle} · ${entries.length} 词`,
    sourceTitle: course.sourceTitle,
    sourceEdition: course.sourceEdition,
    totalPlannedEntries: entries.length,
    structure: { dayCount: groups.length, weekCount: groups.at(-1).week, stages },
    groups, entries,
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const publish = process.argv.includes('--publish')
  const db = new DatabaseSync(process.env.QUESTION_BANK_DB || path.join(rootDir, 'data/question-bank.sqlite'), { readOnly: !publish })
  try {
    const { words } = JSON.parse(readFileSync(path.join(rootDir, 'data/vocabulary/otter-3000/otter-3000-v1.json'), 'utf8'))
    const program = buildOtter3000Program(db, words)
    console.log(JSON.stringify({ entries: program.entries.length, groups: program.groups.length, lastGroup: program.groups.at(-1),
      sameId: program.entries.length - new Set(program.entries.map((entry) => entry.id)).size,
      withoutPicture: program.entries.filter((entry) => entry.visual.binding?.mode === 'no-picture').map((entry) => entry.headword), stages: program.structure.stages }, null, 1))
    if (publish) console.log(replaceVocabularyProgram(db, program))
  } finally {
    db.close()
  }
}
