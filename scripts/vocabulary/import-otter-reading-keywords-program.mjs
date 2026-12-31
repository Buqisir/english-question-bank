// 獭獭阅读关键词（过生词第七套词，BUB-793）：给基础差、想短期提分的学生，1,100 个词按名次排，20 个一组。
// 名单在 data/vocabulary/otter-reading-keywords/，每个词的意思、录音、图和例句照獭獭 3000 词的做法拿，所以要先有中考、高中、初中三套。
// 用法：QUESTION_BANK_DB=<库> node scripts/vocabulary/import-otter-reading-keywords-program.mjs [--publish]（不带 --publish 只检查）
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { replaceVocabularyProgram } from '../../server/vocabulary/vocabularyStore.mjs'
import { buildOtter3000Program } from './import-otter-3000-program.mjs'

const rootDir = path.resolve(import.meta.dirname, '../..')
const read = (file) => JSON.parse(readFileSync(path.join(rootDir, 'data/vocabulary', file), 'utf8'))

export function readingKeywords() {
  const known = new Map(read('otter-3000/otter-3000-v1.json').words.map((word) => [word.word, word]))
  return read('otter-reading-keywords/otter-reading-keywords-v1.json').groups.flatMap((group) => group.split(' ')).map((word) => {
    if (!known.has(word)) throw new Error(`獭獭 3000 词里没有 ${word}`)
    return known.get(word)
  })
}

export const buildReadingKeywordsProgram = (db) => buildOtter3000Program(db, readingKeywords(), {
  key: 'otter-reading-keywords', programId: 'otter-reading-keywords-v1', groupSize: 20, stageSize: 400, stageCount: 3,
  title: '獭獭阅读关键词', subtitle: '阅读和七选五里最常用的词，考得多的排前面',
  sourceTitle: '高考真题和模拟卷的阅读、七选五：题干、选项和答案句里每个词出现的题数',
  sourceEdition: '2026 年 12 月排，不含小学词',
})

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const publish = process.argv.includes('--publish')
  const db = new DatabaseSync(process.env.QUESTION_BANK_DB || path.join(rootDir, 'data/question-bank.sqlite'), { readOnly: !publish })
  try {
    const program = buildReadingKeywordsProgram(db)
    console.log(JSON.stringify({ entries: program.entries.length, groups: program.groups.length, lastGroup: program.groups.at(-1), stages: program.structure.stages,
      withoutPicture: program.entries.filter((entry) => entry.visual.binding?.mode === 'no-picture').map((entry) => entry.headword) }, null, 1))
    if (publish) console.log(replaceVocabularyProgram(db, program))
  } finally {
    db.close()
  }
}
