// 小学词汇（过生词第三套词，BUB-793）：课标二级词加数词、星期、月份。
// 意思来自教材词表，仓库是公开的，不进仓库：文件在共享文件夹 unit-learning/data/primary-words-v1.json，用 EQB_PRIMARY_WORDS 指过去。读音、录音、图和例句借库里中考、高中两套词的，所以要先有那两套。
// 用法：QUESTION_BANK_DB=<库> EQB_PRIMARY_WORDS=<词表文件> node scripts/vocabulary/import-primary-program.mjs [--publish]（不带 --publish 只检查）
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { getVocabularyProgram, replaceVocabularyProgram } from '../../server/vocabulary/vocabularyStore.mjs'

const rootDir = path.resolve(import.meta.dirname, '../..')
const PROGRAM_ID = 'primary-curriculum-2022-v1'
const MIDDLE = 'wanwei-round-one-v1'
const HIGH = 'gaokao-curriculum-3000-frequency-v1'
const GROUPS_PER_WEEK = 5
const BOOKS = ['三上', '三下', '四上', '四下', '五上', '五下', '六上', '六下']
const GRADE_NAMES = { 三: '三年级', 四: '四年级', 五: '五年级', 六: '六年级' }
const KIND_LABELS = { cardinal: '数词', ordinal: '序数词', weekday: '星期', month: '月份' }

const normalize = (word) => word.toLowerCase().replace(/\(.*?\)/g, '').replace(/[^a-z/]+/g, ' ').trim().replace(/\s*\/\s*/g, '/')

function indexByWord(entries) {
  const index = new Map()
  for (const entry of entries) if (!index.has(normalize(entry.headword))) index.set(normalize(entry.headword), entry)
  for (const entry of entries) for (const part of normalize(entry.headword).split('/')) if (!index.has(part)) index.set(part, entry)
  return index
}

/** 按新版课本第一次出现的单元分组；六年级词少，一册一组；只在旧版有的、课本没有的各成一组。 */
function groupOf(word) {
  if (word.kind !== 'level2') return { stage: 'numbers', order: 900 + Object.keys(KIND_LABELS).indexOf(word.kind), label: KIND_LABELS[word.kind] }
  const place = word.textbook.find((item) => item.edition === '新')
  if (!place) {
    return word.textbook.length
      ? { stage: 'extra', order: 800, label: '只在旧版课本里的词' }
      : { stage: 'extra', order: 801, label: '课本词表没有的词' }
  }
  const grade = GRADE_NAMES[place.book[0]]
  const book = `${grade}${place.book[1]}册`
  const unit = place.book[0] === '六' ? 0 : place.unit
  return { stage: grade, order: BOOKS.indexOf(place.book) * 10 + unit, label: unit ? `${book} Unit ${unit}` : book }
}

export function buildPrimaryProgram(db, words) {
  const indexes = new Map([MIDDLE, HIGH].map((id) => {
    const program = getVocabularyProgram(db, id)
    if (!program) throw new Error(`库里没有 ${id}，先导入。`)
    return [id, { entries: program.entries, index: indexByWord(program.entries) }]
  }))
  const find = (programId, word) => {
    const { entries, index } = indexes.get(programId)
    if (word === 'May') return entries.find((entry) => entry.teachingSense.includes('五月'))
    return index.get(normalize(word)) ?? normalize(word).split('/').map((part) => index.get(part)).find(Boolean)
  }
  const placed = words.map((word, order) => ({ word, order, place: groupOf(word) }))
    // 单元里照课本词表的先后
    .sort((left, right) => left.place.order - right.place.order
      || (left.word.unitPosition ?? 0) - (right.word.unitPosition ?? 0) || left.order - right.order)
  const groups = []
  const entries = placed.map(({ word, place }, index) => {
    const base = (word.kind === 'level2' && find(MIDDLE, word.word)) || find(HIGH, word.word) || find(MIDDLE, word.word)
    if (!base) throw new Error(`两套词里都没有 ${word.word}`)
    const visualBase = word.visualFrom ? find(word.visualFrom.program, word.visualFrom.word) : base
    const example = word.example ?? (word.exampleFrom ? find(word.exampleFrom.program, word.exampleFrom.word) : base).example
    const senses = word.senses ?? (base.teachingSenses?.length ? base.teachingSenses : [base.teachingSense])
    const sourceOrder = index + 1
    let group = groups.at(-1)
    if (group?.order !== place.order) {
      const number = groups.length + 1
      group = { id: `primary-group-${String(number).padStart(2, '0')}`, stage: place.stage, week: Math.ceil(number / GROUPS_PER_WEEK),
        group: number, sourceLabel: place.label, startOrder: sourceOrder, endOrder: sourceOrder, order: place.order }
      groups.push(group)
    }
    group.endOrder = sourceOrder
    const headword = word.word === 'Miss' ? 'Miss' : base.headword
    const id = `primary-${String(sourceOrder).padStart(4, '0')}-${headword.toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, '')}`
    return {
      id, groupId: group.id, headword,
      phonetic: base.phonetic, phonetics: base.phonetics,
      partOfSpeech: word.partOfSpeech ?? base.partOfSpeech,
      sourceMeanings: senses, teachingSense: senses[0], teachingSenses: senses.slice(0, 3), // 库里最多存三个核心义，全部意思在 sourceMeanings
      examFrequency: 0,
      pronunciationMode: base.pronunciationMode, syllables: base.syllables, pronunciationParts: base.pronunciationParts,
      example: { english: example.english, chinese: example.chinese, highlight: example.highlight, reviewStatus: 'approved' },
      visual: { key: id, version: visualBase.visual.version, path: visualBase.visual.path, alt: visualBase.visual.alt },
      audio: base.audio, audioVariants: base.audioVariants,
      source: {
        stage: place.stage, day: group.group, sourceOrder, printedPage: word.page ?? 1,
        verification: 'index-and-heading-reviewed',
        metadata: { textbook: word.textbook, addedSenses: word.added ?? [], basedOn: base.id },
      },
    }
  })
  const stages = [...new Set(groups.map((group) => group.stage))].map((key) => {
    const own = groups.filter((group) => group.stage === key)
    return { key, label: { extra: '课本外和旧版', numbers: '数词、星期、月份' }[key] ?? key,
      entryCount: own.at(-1).endOrder - own[0].startOrder + 1, dayStart: own[0].group, dayEnd: own.at(-1).group }
  })
  return {
    id: PROGRAM_ID, version: '2026-12-31-v1', title: '小学词汇',
    subtitle: `人教版新旧课本意思 · ${entries.length} 词`,
    sourceTitle: '义务教育英语课程标准（2022年版）二级词，加数词、星期、月份',
    sourceEdition: '意思取自人教版（PEP）新旧两版单元词表',
    totalPlannedEntries: entries.length,
    structure: { dayCount: groups.length, weekCount: groups.at(-1).week, daysPerWeek: GROUPS_PER_WEEK, stages },
    groups: groups.map(({ order: _order, ...group }) => group),
    entries,
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const publish = process.argv.includes('--publish')
  const wordsPath = process.env.EQB_PRIMARY_WORDS
  if (!wordsPath) throw new Error('先用 EQB_PRIMARY_WORDS 指定小学词汇的词表文件。')
  const db = new DatabaseSync(process.env.QUESTION_BANK_DB || path.join(rootDir, 'data/question-bank.sqlite'), { readOnly: !publish })
  try {
    const program = buildPrimaryProgram(db, JSON.parse(readFileSync(wordsPath, 'utf8')).words)
    console.log(JSON.stringify({ entries: program.entries.length, groups: program.groups.map((group) => `${group.group} ${group.sourceLabel} ${group.endOrder - group.startOrder + 1}`) }, null, 1))
    if (publish) console.log(replaceVocabularyProgram(db, program))
  } finally {
    db.close()
  }
}
