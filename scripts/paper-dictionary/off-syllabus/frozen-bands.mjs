#!/usr/bin/env node
// 冻结的阅读难度（BUB-596，临时做法，见 server/paper-dictionary/otterInsights.mjs frozenBandsOf）。
// 只读一份出现索引（otter.sqlite，生产库、快照都行），用本检出的词条算：
//   node scripts/paper-dictionary/off-syllabus/frozen-bands.mjs --index <otter.sqlite>            报各有几篇：按正文用上冻结结果的、
//     改过字按题组编号沿用的（列出，分「只多了文字」和「正文改了」，后一种要人看）、改得太多按现在的词条算的、全新的
//   node scripts/paper-dictionary/off-syllabus/frozen-bands.mjs --index <otter.sqlite> --write    把现算的结果冻结成文件（已有文件时不写，先删掉它）
//   node scripts/paper-dictionary/off-syllabus/frozen-bands.mjs --index <otter.sqlite> --add <输出>   只补：没有冻结结果的篇按本检出的词条
//     补进去，题组表里没有的题组补上，已有的不改（只有改得太多、按现算的那篇，题组记录换成现在的正文）；写到 <输出>，拿它替换 otter-data/frozen-bands.json。要用线上那一版的检出跑
//     （服务器上直接跑 /opt/eqb/current 里的这个脚本），这样补进去的就是现在显示的档
//   node scripts/paper-dictionary/off-syllabus/frozen-bands.mjs --index <otter.sqlite> --check        推词条或全量重建之前跑：
//     有旧篇丢了冻结结果（正文还是那篇，题组编号换了）、或文件里没有题组表，就报错退出，先 --add 再推。按现算的篇只列出来，不算没过
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { readMatchEntries } from '../../../server/paper-dictionary/otterIndexer.mjs'
import { BANDED_TYPES, DIFFICULTY_BANDS, bandFingerprint, difficultyLexicon, frozenBandsOf, frozenGroupMatch, frozenGroupRow, passageDifficulty } from '../../../server/paper-dictionary/otterInsights.mjs'
import { FROZEN_BANDS_FILE } from '../../../server/paper-dictionary/otterInsightsEngine.mjs'

const rootDir = path.resolve(import.meta.dirname, '../../..')

/** 现算每一篇会分档的正文 → [{ paperId, groupId, texts, fingerprint, coverage, band }]。index = { db, ready }。 */
export function currentBands(index, lexicon) {
  const rows = []
  const texts = index.db.prepare("SELECT text FROM block WHERE paper_id = ? AND group_id = ? AND block_kind = 'paragraph' ORDER BY ordinal")
  for (const { paper_id: paperId } of index.db.prepare("SELECT paper_id FROM paper_index WHERE status = 'indexed' ORDER BY paper_id").all()) {
    for (const passage of passageDifficulty(index, paperId, { viewer: { staff: true }, lexicon: { ...lexicon, frozen: null } })?.passages ?? []) {
      if (!BANDED_TYPES.has(passage.groupType)) continue
      const paragraphs = texts.all(paperId, passage.groupId).map(row => row.text)
      rows.push({ paperId, groupId: passage.groupId, coverage: passage.coverage, band: passage.band, texts: paragraphs, fingerprint: bandFingerprint(paragraphs) })
    }
  }
  return rows
}

const lostRow = (row, [groupId, { coverage, band }]) => ({ ...row, from: groupId, old: { coverage, band } })
/**
 * 每篇走哪条路：used 按正文指纹；carried 改过字、按题组编号沿用；recomputed 题组认得、但改得太多，按现在的词条算；
 * lost 正文是别的题组的旧文（编号没见过、那个旧题组库里已经没有了，或两篇互换了编号），标签会丢；fresh 全新的。
 * unused 库里已没有对应正文的指纹；moved 冻结挡住的跳档。
 */
export function frozenReport(rows, frozen) {
  const report = { used: [], carried: [], recomputed: [], lost: [], fresh: [], moved: [] }
  const live = new Set(rows.map(row => row.groupId))
  const gone = [...frozen.groups].filter(([groupId]) => !live.has(groupId))
  const seen = new Set()
  for (const row of rows) {
    const same = frozen.passages.get(row.fingerprint)
    if (same) { seen.add(row.fingerprint); report.used.push(row); if (same.band !== row.band) report.moved.push(row); continue }
    const group = frozen.groups.get(row.groupId)
    if (group) {
      const match = { ...row, ...frozenGroupMatch(group, row.texts), old: { coverage: group.coverage, band: group.band } }
      if (!match.carries) {
        // 同卷两篇互换了编号：正文是另一个题组的旧文，也算编号换了。
        const moved = [...frozen.groups].find(([groupId, old]) => groupId !== row.groupId && frozenGroupMatch(old, row.texts).carries)
        if (moved) report.lost.push(lostRow(row, moved))
        else report.recomputed.push(match)
        continue
      }
      report.carried.push(match)
      if (group.band !== row.band) report.moved.push(row)
      continue
    }
    const from = gone.find(([, old]) => frozenGroupMatch(old, row.texts).carries)
    if (from) report.lost.push(lostRow(row, from))
    else report.fresh.push(row)
  }
  return { ...report, unused: [...frozen.passages.keys()].filter(key => !seen.has(key)) }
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

/** 只补：已有的指纹、还在沿用的题组原样留着；题组编号换了的沿用旧结果。返回 { body, added: [指纹], groups: [题组编号] }。 */
export function addPassages(body, rows) {
  if (body.bandVersion !== DIFFICULTY_BANDS.version) throw new Error(`冻结文件是 ${body.bandVersion} 的分界线，现在是 ${DIFFICULTY_BANDS.version}`)
  const frozen = frozenBandsOf(body)
  const { used, carried, recomputed, lost, fresh } = frozenReport(rows, frozen)
  const missing = [...recomputed, ...fresh, ...lost.map(row => ({ ...row, ...row.old }))]
  // 查档先看指纹：同一正文有别的题组正在沿用旧档，或几篇要补的结果不一样，指纹就不写，只记各自的题组，免得改掉别人的标签。
  const results = new Map(carried.map(row => [row.fingerprint, new Set(['carried', 'keep'])]))
  for (const row of missing) (results.get(row.fingerprint) ?? results.set(row.fingerprint, new Set()).get(row.fingerprint)).add(`${row.coverage} ${row.band}`)
  const passages = passagesOf(missing.filter(row => results.get(row.fingerprint).size === 1))
  // 改得太多的那篇换成新正文：下次再改字，要和现在这份比。
  const groups = Object.fromEntries([...used.filter(row => !frozen.groups.has(row.groupId)).map(row => ({ ...row, ...frozen.passages.get(row.fingerprint) })), ...missing]
    .map(row => [row.groupId, frozenGroupRow(row.texts, row)]))
  return { body: { ...body, passages: { ...body.passages, ...passages }, groups: { ...body.groups, ...groups } }, added: Object.keys(passages).sort(), groups: Object.keys(groups).sort() }
}

const lines = map => Object.keys(map).sort().map(key => `    ${JSON.stringify(key)}: ${JSON.stringify(map[key])}`).join(',\n')
export const bandsText = ({ note, frozenAt, bandVersion, passages, groups = {} }) =>
  `{\n  "note": ${JSON.stringify(note)},\n  "frozenAt": ${JSON.stringify(frozenAt)},\n  "bandVersion": ${JSON.stringify(bandVersion)},\n  "passages": {\n${lines(passages)}\n  },\n  "groups": {\n${lines(groups)}\n  }\n}\n`

export const reportLine = ({ used, carried, recomputed, lost, fresh, unused, moved }) =>
  `按正文用上冻结结果 ${used.length} 篇，改过字按题组沿用 ${carried.length} 篇，改得太多按现在的词条算 ${recomputed.length} 篇，全新 ${fresh.length} 篇，题组编号换了 ${lost.length} 篇；文件里没有对应正文 ${unused.length} 条，冻结挡住的跳档 ${moved.length} 篇`
const percent = number => `${Math.round(number * 100)}%`
export const reportRows = ({ carried, recomputed, lost, fresh }) => [
  ...carried.filter(row => row.kept < 1).map(row => `  沿用，正文改了，要人看 ${row.groupId} ${row.old.coverage} ${row.old.band}（现算 ${row.coverage} ${row.band}，旧句子还在 ${percent(row.kept)}）`),
  ...carried.filter(row => row.kept === 1).map(row => `  沿用，只多了文字 ${row.groupId} ${row.old.coverage} ${row.old.band}（现算 ${row.coverage} ${row.band}，旧词数占 ${percent(row.share)}）`),
  ...recomputed.map(row => `  按现在的词条算 ${row.groupId} ${row.coverage} ${row.band}（原来 ${row.old.coverage} ${row.old.band}，旧句子还在 ${percent(row.kept)}，旧词数占 ${percent(row.share)}）`),
  ...lost.map(row => `  题组编号换了 ${row.groupId} 原来是 ${row.from} ${row.old.coverage} ${row.old.band}，现在会按 ${row.coverage} ${row.band} 显示`),
  ...fresh.map(row => `  全新 ${row.groupId} ${row.coverage} ${row.band}`),
]

export const loadLexicon = () => difficultyLexicon(readMatchEntries(rootDir),
  { lemmas: JSON.parse(readFileSync(path.join(rootDir, 'shared/paper-dictionary/data/ecdict-lemmas.json'), 'utf8')).lemmas })

// 服务器上从 /opt/eqb/current（软链接）跑：不展开就对不上，什么都不查也退出 0，像是通过了。
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2)
  const file = args[args.indexOf('--index') + 1]
  if (!args.includes('--index') || !file) throw new Error('要给 --index <otter.sqlite>')
  if (['--write', '--add', '--check'].filter(flag => args.includes(flag)).length > 1) throw new Error('--write、--add、--check 一次只给一个')
  // 默认用本检出的冻结文件；--frozen 换一份来查、来补（检查脚本用）。
  const frozenFile = args.includes('--frozen') ? args[args.indexOf('--frozen') + 1] : FROZEN_BANDS_FILE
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
      frozenAt: new Date().toISOString().slice(0, 10), bandVersion: DIFFICULTY_BANDS.version, passages,
      groups: Object.fromEntries(rows.map(row => [row.groupId, frozenGroupRow(row.texts, row)])) }))
    console.log(`冻结 ${rows.length} 篇，${Object.keys(passages).length} 个指纹`)
  } else if (addTo) {
    const { body, added, groups } = addPassages(JSON.parse(readFileSync(frozenFile, 'utf8')), rows)
    writeFileSync(addTo, bandsText(body))
    const report = frozenReport(rows, frozenBandsOf(body))
    console.log(`补了 ${added.length} 个指纹、${groups.length} 个题组；${reportLine(report)}`)
  } else {
    const frozen = existsSync(frozenFile) && frozenBandsOf(JSON.parse(readFileSync(frozenFile, 'utf8')))
    if (!frozen) {
      console.log('没有冻结文件，或分界线换了版本：全部按现在的词条算')
      // 切换口径以后就不该再跑 --check；这时报错，免得把「没冻结」当成「都冻结了」。
      if (args.includes('--check')) process.exitCode = 1
    } else {
      // 没有题组表就认不出改过字的旧篇，查了等于没查。
      if (args.includes('--check') && frozen.groups.size === 0) throw new Error('冻结文件没有题组表：先用 --add 补')
      const report = frozenReport(rows, frozen)
      console.log(reportLine(report))
      for (const line of reportRows(report)) console.log(line)
      const open = report.recomputed.length + report.fresh.length
      if (open) console.log(`${open} 篇按现算显示、没有冻结，推词条后可能换档；要保住就先 --add`)
      if (args.includes('--check') && report.lost.length) {
        console.error(`有 ${report.lost.length} 篇换了题组编号，丢了冻结结果，标签会跳档：先用 --add 补`)
        process.exitCode = 1
      }
    }
  }
}
