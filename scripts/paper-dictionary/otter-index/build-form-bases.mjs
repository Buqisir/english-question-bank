#!/usr/bin/env node
// 生成 otter-data/form-bases.json：同形词（found、left、means…）的原形、叫法、卷子里各判给谁多少次、先列哪几个义项。
// 改了 shared-forms.json、sense-moves.json、这些词的义项，或换了快照、form-example-picks.json 以后重跑；verify-otter-index 会查是否过期。
// 更新快照：form-snapshot-query.mjs 打印的脚本在服务器上跑一次，解出来的 ndjson 用 --snapshot <文件> <取数时间> 写进 form-snapshot.json。
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildFormBases, formBasesPath, formSnapshotFrom, formSnapshotPath, listsBaseFirst } from '../../../server/paper-dictionary/formBases.mjs'

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
// 一个词形一行：重新生成时看得出哪些词变了。
const write = (target, head, forms) => writeFileSync(target, `${JSON.stringify(head).slice(0, -1)},"forms":{\n${Object.entries(forms)
  .sort(([a], [b]) => (a < b ? -1 : 1)).map(([form, item]) => `${JSON.stringify(form)}:${JSON.stringify(item)}`).join(',\n')}\n}}\n`)
const [flag, file, takenAt] = process.argv.slice(2)
if (flag === '--snapshot') {
  if (!file || !takenAt) throw new Error('用法：--snapshot <ndjson 文件> <取数时间，如 2026-12-23 14:00 PT>')
  const { forms, ...head } = formSnapshotFrom(readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line)), takenAt)
  write(formSnapshotPath(rootDir), head, forms)
}
const forms = buildFormBases(rootDir)
write(formBasesPath(rootDir), { version: 1,
  note: '由 scripts/paper-dictionary/otter-index/build-form-bases.mjs 生成，不手改。judged：快照里这个词形判给同形词头（own）和原形（base）的次数；counts：写成这个词形的原形在每份卷里的 [次数, 题组数]；examples：每个义项一句，句里是这个词形。' }, forms)
const derivesFrom = ({ ownId, entryId }) => JSON.parse(readFileSync(path.join(rootDir, 'server/paper-dictionary/otter-data/entries', `${ownId.replace(':', '-')}.json`), 'utf8')).derivedFrom === entryId
const leads = Object.entries(forms).filter(([, item]) => listsBaseFirst(item, derivesFrom(item))).map(([form]) => form)
console.log(`form-bases：${Object.keys(forms).length} 个词形，原形在前 ${leads.length} 个：${leads.join('、')}`)
const bare = Object.entries(forms).flatMap(([form, item]) => item.senses.filter(senseId => !item.examples[senseId]).map(senseId => `${form} ${senseId}`))
console.log(`没有本词形例句的义项 ${bare.length} 个：${bare.join('、')}`)
