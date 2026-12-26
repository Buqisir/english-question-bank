#!/usr/bin/env node
// 冻结的阅读难度（BUB-596，临时做法，见 server/paper-dictionary/otterInsights.mjs frozenBandsOf）。
// 只读一份出现索引（otter.sqlite，生产库、快照都行），用本检出的词条算：
//   node scripts/paper-dictionary/off-syllabus/frozen-bands.mjs --index <otter.sqlite>            报三个数：用上冻结结果的、
//     对不上指纹按现在的词条算的（列出题组）、文件里已没有对应正文的；再报冻结和现算差几篇
//   node scripts/paper-dictionary/off-syllabus/frozen-bands.mjs --index <otter.sqlite> --write    把现算的结果冻结成文件（已有文件时不写，先删掉它）
//   node scripts/paper-dictionary/off-syllabus/frozen-bands.mjs --index <otter.sqlite> --add <输出>   只补新篇：文件里没有的正文
//     按本检出的词条补进去，已有的一条不改；写到 <输出>，拿它替换 otter-data/frozen-bands.json。要用线上那一版的检出跑
//     （服务器上直接跑 /opt/eqb/current 里的这个脚本），这样补进去的就是现在显示的档
//   node scripts/paper-dictionary/off-syllabus/frozen-bands.mjs --index <otter.sqlite> --check        推词条或全量重建之前跑：
//     库里有没冻结的正文就报错退出，先 --add 再推
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { readMatchEntries } from '../../../server/paper-dictionary/otterIndexer.mjs'
import { BANDED_TYPES, DIFFICULTY_BANDS, bandFingerprint, difficultyLexicon, frozenBandsOf, passageDifficulty } from '../../../server/paper-dictionary/otterInsights.mjs'
import { FROZEN_BANDS_FILE } from '../../../server/paper-dictionary/otterInsightsEngine.mjs'

const rootDir = path.resolve(import.meta.dirname, '../../..')

/** 现算每一篇会分档的正文 → [{ paperId, groupId, fingerprint, coverage, band }]。index = { db, ready }。 */
export function currentBands(index, lexicon) {
  const rows = []
  const texts = index.db.prepare("SELECT text FROM block WHERE paper_id = ? AND group_id = ? AND block_kind = 'paragraph' ORDER BY ordinal")
  for (const { paper_id: paperId } of index.db.prepare("SELECT paper_id FROM paper_index WHERE status = 'indexed' ORDER BY paper_id").all()) {
    for (const passage of passageDifficulty(index, paperId, { viewer: { staff: true }, lexicon: { ...lexicon, frozen: null } })?.passages ?? []) {
      if (!BANDED_TYPES.has(passage.groupType)) continue
      rows.push({ paperId, groupId: passage.groupId, coverage: passage.coverage, band: passage.band,
        fingerprint: bandFingerprint(texts.all(paperId, passage.groupId).map(row => row.text)) })
    }
  }
  return rows
}

/** 三个数：used 用上冻结结果的篇，missed 对不上按现在的词条算的篇，unused 文件里没有对应正文的指纹；moved 冻结挡住的跳档。 */
export function frozenReport(rows, frozen) {
  const used = rows.filter(row => frozen.has(row.fingerprint))
  const seen = new Set(used.map(row => row.fingerprint))
  return { used, missed: rows.filter(row => !frozen.has(row.fingerprint)), unused: [...frozen.keys()].filter(key => !seen.has(key)),
    moved: used.filter(row => frozen.get(row.fingerprint).band !== row.band) }
}

/** 现算的每篇 → { 指纹: [覆盖率, 档位] }。 */
export function passagesOf(rows) {
  const passages = {}
  for (const row of rows) {
    const value = [row.coverage, row.band]
    // 同一篇正文出现在几份卷里，算出来应该一样；不一样说明指纹没包住影响难度的东西。
    if (passages[row.fingerprint] && String(passages[row.fingerprint]) !== String(value)) throw new Error(`同一正文两个难度：${row.groupId}`)
    passages[row.fingerprint] = value
  }
  return passages
}

/** 只补新篇：已有的指纹原样留着，返回 { body, added: [指纹] }。 */
export function addPassages(body, rows) {
  if (body.bandVersion !== DIFFICULTY_BANDS.version) throw new Error(`冻结文件是 ${body.bandVersion} 的分界线，现在是 ${DIFFICULTY_BANDS.version}`)
  const fresh = passagesOf(rows.filter(row => !Object.hasOwn(body.passages, row.fingerprint)))
  return { body: { ...body, passages: { ...body.passages, ...fresh } }, added: Object.keys(fresh).sort() }
}

export function bandsText({ note, frozenAt, bandVersion, passages }) {
  const lines = Object.keys(passages).sort().map(key => `    ${JSON.stringify(key)}: ${JSON.stringify(passages[key])}`)
  return `{\n  "note": ${JSON.stringify(note)},\n  "frozenAt": ${JSON.stringify(frozenAt)},\n  "bandVersion": ${JSON.stringify(bandVersion)},\n  "passages": {\n${lines.join(',\n')}\n  }\n}\n`
}

export const reportLine = ({ used, missed, unused, moved }) =>
  `用上冻结结果 ${used.length} 篇，对不上指纹按现在的词条算 ${missed.length} 篇，文件里没有对应正文 ${unused.length} 条；冻结挡住的跳档 ${moved.length} 篇`

export const loadLexicon = () => difficultyLexicon(readMatchEntries(rootDir),
  { lemmas: JSON.parse(readFileSync(path.join(rootDir, 'shared/paper-dictionary/data/ecdict-lemmas.json'), 'utf8')).lemmas })

// 服务器上从 /opt/eqb/current（软链接）跑：不展开就对不上，什么都不查也退出 0，像是通过了。
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2)
  const file = args[args.indexOf('--index') + 1]
  if (!args.includes('--index') || !file) throw new Error('要给 --index <otter.sqlite>')
  if (['--write', '--add', '--check'].filter(flag => args.includes(flag)).length > 1) throw new Error('--write、--add、--check 一次只给一个')
  const addTo = args.includes('--add') ? args[args.indexOf('--add') + 1] : null
  if (args.includes('--add') && (!addTo || addTo.startsWith('--'))) throw new Error('--add 要给输出文件')
  const db = new DatabaseSync(file, { readOnly: true })
  const rows = currentBands({ db, ready: true }, loadLexicon())
  if (rows.length === 0) throw new Error('这份索引里没有会分档的正文')
  if (args.includes('--write')) {
    // 推了新词条以后误跑，会把想保住的结果盖掉。
    if (existsSync(FROZEN_BANDS_FILE)) throw new Error('已有冻结文件；要补新篇用 --add，确实要重冻结就先删掉它')
    const passages = passagesOf(rows)
    writeFileSync(FROZEN_BANDS_FILE, bandsText({ note: '临时：补词条期间阅读难度照旧显示，见 otterInsights.mjs frozenBandsOf；切换时删掉本文件',
      frozenAt: new Date().toISOString().slice(0, 10), bandVersion: DIFFICULTY_BANDS.version, passages }))
    console.log(`冻结 ${rows.length} 篇，${Object.keys(passages).length} 个指纹`)
  } else if (addTo) {
    const { body, added } = addPassages(JSON.parse(readFileSync(FROZEN_BANDS_FILE, 'utf8')), rows)
    writeFileSync(addTo, bandsText(body))
    const report = frozenReport(rows, frozenBandsOf(body))
    console.log(`补了 ${added.length} 个指纹；${reportLine(report)}`)
  } else {
    const frozen = existsSync(FROZEN_BANDS_FILE) && frozenBandsOf(JSON.parse(readFileSync(FROZEN_BANDS_FILE, 'utf8')))
    if (!frozen) {
      console.log('没有冻结文件，或分界线换了版本：全部按现在的词条算')
      // 切换口径以后就不该再跑 --check；这时报错，免得把「没冻结」当成「都冻结了」。
      if (args.includes('--check')) process.exitCode = 1
    } else {
      const report = frozenReport(rows, frozen)
      console.log(reportLine(report))
      for (const row of report.missed) console.log(`  按现在的词条算 ${row.groupId} ${row.coverage} ${row.band}`)
      if (args.includes('--check') && report.missed.length) {
        console.error(`有 ${report.missed.length} 篇没冻结，推词条或全量重建会让它们跳档：先用 --add 补`)
        process.exitCode = 1
      }
    }
  }
}
