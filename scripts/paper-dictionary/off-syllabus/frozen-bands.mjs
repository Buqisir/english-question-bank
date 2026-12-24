#!/usr/bin/env node
// 冻结的阅读难度（BUB-596，临时做法，见 server/paper-dictionary/otterInsights.mjs frozenBandsOf）。
// 只读一份出现索引（otter.sqlite，生产库、快照都行），用本检出的词条算：
//   node scripts/paper-dictionary/off-syllabus/frozen-bands.mjs --index <otter.sqlite>            报三个数：用上冻结结果的、
//     对不上指纹按现在的词条算的（列出题组）、文件里已没有对应正文的；再报冻结和现算差几篇
//   node scripts/paper-dictionary/off-syllabus/frozen-bands.mjs --index <otter.sqlite> --write    把现算的结果冻结成文件（已有文件时不写，先删掉它）
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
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

export const reportLine = ({ used, missed, unused, moved }) =>
  `用上冻结结果 ${used.length} 篇，对不上指纹按现在的词条算 ${missed.length} 篇，文件里没有对应正文 ${unused.length} 条；冻结挡住的跳档 ${moved.length} 篇`

export const loadLexicon = () => difficultyLexicon(readMatchEntries(rootDir),
  { lemmas: JSON.parse(readFileSync(path.join(rootDir, 'shared/paper-dictionary/data/ecdict-lemmas.json'), 'utf8')).lemmas })

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2)
  const file = args[args.indexOf('--index') + 1]
  if (!args.includes('--index') || !file) throw new Error('要给 --index <otter.sqlite>')
  const db = new DatabaseSync(file, { readOnly: true })
  const rows = currentBands({ db, ready: true }, loadLexicon())
  if (args.includes('--write')) {
    // 推了新词条以后误跑，会把想保住的结果盖掉。
    if (existsSync(FROZEN_BANDS_FILE)) throw new Error('已有冻结文件；确实要重冻结就先删掉它')
    if (rows.length === 0) throw new Error('这份索引里没有会分档的正文')
    const passages = {}
    for (const row of rows) {
      const value = [row.coverage, row.band]
      // 同一篇正文出现在几份卷里，算出来应该一样；不一样说明指纹没包住影响难度的东西。
      if (passages[row.fingerprint] && String(passages[row.fingerprint]) !== String(value)) throw new Error(`同一正文两个难度：${row.groupId}`)
      passages[row.fingerprint] = value
    }
    const lines = Object.keys(passages).sort().map(key => `    ${JSON.stringify(key)}: ${JSON.stringify(passages[key])}`)
    writeFileSync(FROZEN_BANDS_FILE, `{\n  "note": "临时：补词条期间阅读难度照旧显示，见 otterInsights.mjs frozenBandsOf；切换时删掉本文件",\n  "frozenAt": ${JSON.stringify(new Date().toISOString().slice(0, 10))},\n  "bandVersion": ${JSON.stringify(DIFFICULTY_BANDS.version)},\n  "passages": {\n${lines.join(',\n')}\n  }\n}\n`)
    console.log(`冻结 ${rows.length} 篇，${lines.length} 个指纹`)
  } else {
    const frozen = existsSync(FROZEN_BANDS_FILE) && frozenBandsOf(JSON.parse(readFileSync(FROZEN_BANDS_FILE, 'utf8')))
    if (!frozen) console.log('没有冻结文件，或分界线换了版本：全部按现在的词条算')
    else {
      const report = frozenReport(rows, frozen)
      console.log(reportLine(report))
      for (const row of report.missed) console.log(`  按现在的词条算 ${row.groupId} ${row.coverage} ${row.band}`)
    }
  }
}
