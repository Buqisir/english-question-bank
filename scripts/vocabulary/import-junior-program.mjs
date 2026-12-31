// 初中词汇（过生词第四套词，BUB-793）：新版人教初中 6 册单元词表里的黑体词，按七上到九下、一单元一组。
// 词和意思在 data/vocabulary/junior/junior-words-v1.json。带 base 的词从库里中考、高中两套词借读音、录音、图和例句，所以要先有那两套；其余的都写在数据里。
// 用法：QUESTION_BANK_DB=<库> node scripts/vocabulary/import-junior-program.mjs [--publish]（不带 --publish 只检查）
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { getVocabularyProgram, replaceVocabularyProgram } from '../../server/vocabulary/vocabularyStore.mjs'
import { wordAudioUrl } from '../../shared/paper-dictionary/audioUrl.mjs'

const rootDir = path.resolve(import.meta.dirname, '../..')
const PROGRAM_ID = 'junior-pep-2024-v1'
const BASE_PROGRAMS = ['wanwei-round-one-v1', 'gaokao-curriculum-3000-frequency-v1']
const BOOKS = { '7a': '七年级上册', '7b': '七年级下册', '8a': '八年级上册', '8b': '八年级下册', '9a': '九年级上册', '9b': '九年级下册' }

export function ownAudio(id, ids) {
  const variant = (accent, voice) => ({
    // 还没录的词先占位，放的时候页面会说放不了
    key: `${id}:${accent}`, version: 'word-audio-v1', path: wordAudioUrl(ids?.[accent]) ?? '/api/word-audio/not-recorded.mp3', voice,
  })
  const american = variant('american', 'Jessica')
  return { audio: american, audioVariants: { american, british: variant('british', 'George') } }
}

export function buildJuniorProgram(db, words) {
  const byId = new Map()
  const byWord = new Map()
  for (const programId of BASE_PROGRAMS) {
    const program = getVocabularyProgram(db, programId)
    if (!program) throw new Error(`库里没有 ${programId}，先导入。`)
    for (const entry of program.entries) {
      byId.set(entry.id, entry)
      if (!byWord.has(entry.headword)) byWord.set(entry.headword, entry)
    }
  }
  const need = (map, key) => map.get(key) ?? (() => { throw new Error(`两套词里都没有 ${key}`) })()
  const groups = []
  const usedBases = new Set()
  const entries = words.map((word, index) => {
    const base = word.base ? need(byId, word.base) : null
    const sourceOrder = index + 1
    const stage = BOOKS[word.book]
    const sourceLabel = `${stage} ${word.unit}`
    let group = groups.at(-1)
    if (group?.sourceLabel !== sourceLabel) {
      const number = groups.length + 1
      group = { id: `junior-group-${String(number).padStart(2, '0')}`, stage, week: Object.keys(BOOKS).indexOf(word.book) + 1, // 选进度时一册一格
        group: number, sourceLabel, startOrder: sourceOrder, endOrder: sourceOrder }
      groups.push(group)
    }
    group.endOrder = sourceOrder
    const id = `junior-${String(sourceOrder).padStart(4, '0')}-${word.word.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '')}`
    const example = word.example ?? base.example
    const teachingSense = word.senses.join('；') // 和中考那套一样合成一条：词表页只印第一条意思，分开存会漏掉后面的
    const picture = word.visual === undefined ? base.visual
      : word.visual?.likeWord ? need(byWord, word.visual.likeWord).visual : word.visual
    const phonetics = word.phonetics ?? base.phonetics
    // lie、mean 两个意思分在两册，借的是同一条录音：一套词里录音编号不能重复，后一个换成自己的编号
    const again = base && usedBases.has(base.id)
    if (base) usedBases.add(base.id)
    const audioOf = (asset, accent) => (asset && again ? { ...asset, key: `${id}:${accent}` } : asset)
    const parts = (accent) => [{ spelling: word.word, phonetic: phonetics[accent] }]
    return {
      id, groupId: group.id, headword: word.word,
      phonetic: base?.phonetic ?? phonetics.british, phonetics, partOfSpeech: word.partOfSpeech,
      sourceMeanings: word.senses, teachingSense, teachingSenses: [teachingSense], examFrequency: 0,
      ...(base
        ? { pronunciationMode: base.pronunciationMode, syllables: base.syllables, pronunciationParts: base.pronunciationParts,
          audio: audioOf(base.audio, 'american'),
          ...(base.audioVariants ? { audioVariants: { american: audioOf(base.audioVariants.american, 'american'), british: audioOf(base.audioVariants.british, 'british') } } : {}) }
        : { pronunciationMode: 'syllables', syllables: parts('british'), pronunciationParts: { american: parts('american'), british: parts('british') }, ...ownAudio(id, word.audio) }),
      example: { english: example.english, chinese: example.chinese, highlight: example.highlight, reviewStatus: 'approved' },
      visual: picture
        ? { key: id, version: picture.version ?? 'dictionary-sense-v1', path: picture.path, alt: picture.alt }
        : { key: id, version: 'none', path: '/vocabulary-assets/no-picture', alt: '没有配图', binding: { mode: 'no-picture' } },
      source: { stage, day: group.group, sourceOrder, printedPage: word.page, verification: 'index-and-heading-reviewed',
        metadata: { alsoIn: word.alsoIn ?? [], ...(base ? { basedOn: base.id } : {}) } },
    }
  })
  const stages = Object.values(BOOKS).map((stage) => {
    const own = groups.filter((group) => group.stage === stage)
    return { key: stage, label: stage, entryCount: own.at(-1).endOrder - own[0].startOrder + 1, dayStart: own[0].group, dayEnd: own.at(-1).group }
  })
  return {
    id: PROGRAM_ID, version: '2026-12-31-v1', title: '初中词汇',
    subtitle: `新版人教七上到九下，按单元 · ${entries.length} 词`,
    sourceTitle: '人教版初中英语（2024 年起新版）单元词表里的黑体词',
    sourceEdition: '七年级上册至九年级下册，共 6 册',
    totalPlannedEntries: entries.length,
    structure: { dayCount: groups.length, weekCount: groups.at(-1).week, stages },
    groups, entries,
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const publish = process.argv.includes('--publish')
  const wordsPath = path.join(rootDir, 'data/vocabulary/junior/junior-words-v1.json')
  const db = new DatabaseSync(process.env.QUESTION_BANK_DB || path.join(rootDir, 'data/question-bank.sqlite'), { readOnly: !publish })
  try {
    const program = buildJuniorProgram(db, JSON.parse(readFileSync(wordsPath, 'utf8')).words)
    console.log(JSON.stringify({ entries: program.entries.length, withoutPicture: program.entries.filter((entry) => entry.visual.binding).length,
      groups: program.groups.map((group) => `${group.group} ${group.sourceLabel} ${group.endOrder - group.startOrder + 1}`) }, null, 1))
    if (publish) console.log(replaceVocabularyProgram(db, program))
  } finally {
    db.close()
  }
}
