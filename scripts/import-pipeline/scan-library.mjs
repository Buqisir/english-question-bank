#!/usr/bin/env node
// Scan every published paper for the faults the import checks look for, and list them paper by paper (BUB-679).
// Same rules as the import (lib-paper-qa.mjs); read only.
//
//   node scripts/import-pipeline/scan-library.mjs --root DIR --out DIR    papers on this machine (DIR/<paperId>/versions/vN)
//   node scripts/import-pipeline/scan-library.mjs --server --out DIR      the production library
//   node scripts/import-pipeline/scan-library.mjs --from library-scan.json --out DIR   list an earlier scan again
//     --papers a,b      only these papers
//     --ignore-joins    judge papers as they came in, before their paragraphs were joined
//     --scripts         also keep the listening transcripts, in listening-scripts.json: later rules on them need no new scan
//     --rule ID         repeatable: list only the rules that start so
//     --queue NAME=LIST[,LOG]  repeatable: a republish list (a paper id in any column) and its log.jsonl, whose
//                       `published` lines mark the papers already sent
//
// --server runs this checkout's rules on the server through Tencent TAT, a few minutes per command at low
// priority, and prints the answers back; it calls no site address and writes nothing there. Code the
// server already has is loaded from its release, the rest travels with the command. Keep clear of the
// night jobs and of republishing (memory: ops-windows).
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib'
import { cloudSecret } from '../lib/cloudEnv.mjs'
import { executeTencentTatCommand } from '../lib/tencentTat.mjs'
import { routeOf } from '../../shared/paper-qa/walkFindings.mjs'
import { gapText } from '../../server/paper-dictionary/vocabGaps.mjs'
import { recordGaps } from '../paper-dictionary/vocab-report/pending.mjs'
import { scanRange } from './lib-library-scan.mjs'
import { openFullDictionary, settleWords } from './lib-paper-qa.mjs'

const ROOT = path.resolve(import.meta.dirname, '../..')
const RELEASE = '/opt/eqb/current'
// docs/ops/tencent-server-operations.md
const SERVER = { region: 'ap-hongkong', instanceId: 'lhins-ifm2s9fx' }
const ENTRY = `import { brotliCompressSync } from 'node:zlib'
import { scanRange } from './scripts/import-pipeline/lib-library-scan.mjs'
const options = JSON.parse(process.env.SCAN)
const result = scanRange(process.env.QUESTION_BANK_PAPER_ASSET_ROOT, options)
process.stdout.write(brotliCompressSync(JSON.stringify(result)).toString('base64'))`

/** One module for the server: files whose code, imports included, equals the deployed release stay there. */
async function serverModule(deployed) {
  const { build } = createRequire(path.join(ROOT, 'server/package.json'))('esbuild')
  const options = { stdin: { contents: ENTRY, resolveDir: ROOT }, bundle: true, minify: true, charset: 'utf8', platform: 'node', format: 'esm', write: false, metafile: true, absWorkingDir: ROOT,
    define: { 'import.meta.dirname': JSON.stringify(`${RELEASE}/scripts/import-pipeline`) } }
  const { metafile: { inputs } } = await build(options)
  const changed = new Set(execFileSync('git', ['diff', '--name-only', deployed, '--'], { cwd: ROOT, encoding: 'utf8' }).split('\n')
    .concat(execFileSync('git', ['ls-files', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' }).split('\n')))
  const kept = new Map()
  // A release file finds its own packages there; a file that travels brings them along.
  const isPackage = file => file.includes('node_modules/')
  const same = file => {
    if (isPackage(file)) return !changed.has('server/package-lock.json')
    if (!kept.has(file)) {
      kept.set(file, true)
      kept.set(file, !changed.has(file) && file.endsWith('.mjs') && inputs[file].imports.every(entry => entry.external || entry.path.endsWith('.json') && !changed.has(entry.path) || same(entry.path)))
    }
    return kept.get(file)
  }
  for (const file of Object.keys(inputs)) if (file !== '<stdin>' && !isPackage(file)) same(file)
  const onServer = { name: 'release', setup: ({ onResolve }) => onResolve({ filter: /^\.\.?\// }, ({ path: name, resolveDir }) => {
    const file = path.relative(ROOT, path.resolve(resolveDir, name))
    return kept.get(file) ? { path: `${RELEASE}/${file}`, external: true } : null
  }) }
  const { outputFiles } = await build({ ...options, plugins: [onServer] })
  return Buffer.from(outputFiles[0].contents)
}

async function scanServer({ deployed, ...options }) {
  const code = brotliCompressSync(await serverModule(deployed)).toString('base64')
  const configuration = { ...SERVER, secretId: cloudSecret('TENCENTCLOUD_SECRET_ID'), secretKey: cloudSecret('TENCENTCLOUD_SECRET_KEY') }
  const reports = []
  const usage = { commands: 0, ms: 0, peakMb: 0 }
  for (let from = 0; from !== null;) {
    // The release is named after its commit; other code there would mean other rules.
    const command = `#!/usr/bin/env bash
set -euo pipefail
case "$(readlink -f ${RELEASE})" in *${deployed}*) ;; *) echo "RELEASE $(readlink -f ${RELEASE})"; exit 3;; esac
set -a; . /opt/eqb/shared/.env; set +a
cd /
export SCAN='${JSON.stringify({ ...options, from, budgetMs: 100_000, maxPacked: 16_000 })}'
runuser -u eqb --preserve-environment -- nice -n 19 ionice -c3 node --max-old-space-size=600 --no-warnings --input-type=module -e "$(echo ${code} | base64 -d | node -e 'process.stdin.toArray().then(b=>process.stdout.write(require("zlib").brotliDecompressSync(Buffer.concat(b))))')"
`
    const { taskStatus, exitCode, output } = await executeTencentTatCommand({ command, commandName: 'eqb-readonly-library-scan', description: 'Read-only scan of published papers', configuration })
    if (taskStatus !== 'SUCCESS') throw new Error(`服务器上的扫描没跑成（${taskStatus}，${exitCode}）：${output.slice(0, 500)}`)
    const part = JSON.parse(brotliDecompressSync(Buffer.from(output.trim(), 'base64')))
    reports.push(...part.reports)
    usage.commands += 1; usage.ms += part.ms; usage.peakMb = Math.max(usage.peakMb, part.peakMb)
    console.log(`已扫 ${part.next ?? part.total}/${part.total} 份（这一批 ${Math.round(part.ms / 1000)} 秒，内存峰值 ${part.peakMb} MB）`)
    from = part.next
  }
  return { reports, ...usage }
}

/** Which republish lists name a paper, and which of them have already republished it. */
export function queuePlaces(queues) {
  const places = new Map()
  for (const { name, text, log = '' } of queues) {
    const sent = new Set(log.split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(({ step }) => step === 'published').map(({ paperId }) => paperId))
    for (const paperId of new Set(text.split('\n').flatMap(line => /\bpaper-[a-z0-9-]+/u.exec(line) ?? []))) {
      places.set(paperId, [...(places.get(paperId) ?? []), sent.has(paperId) ? `${name}（已发）` : name])
    }
  }
  return places
}

/** The part of the paper a finding stands in; a script and a model answer are repaired by other rules than the page. */
const placeOf = ({ at = '', message }) => {
  const [, part, index] = /^\/listening\/(transcript|questions)\/(\d+)/u.exec(at) ?? []
  return part === 'transcript' ? `听力原文第 ${Number(index) + 1} 段` : part ? '听力题' : /officialModelAnswer/u.test(at) ? '范文' : /^[^/]/u.test(at) ? at : at ? '题面' : /听力(?:第 \d+ 段的)?原文/u.test(message) ? '听力原文' : ''
}

const cell = value => String(value ?? '').replace(/[\t\r\n]+/gu, ' ')

/** A reminder, never a fault of the paper: the tables ship with the code (BUB-634). */
export function vocabLines(reports) {
  const known = reports.filter(({ vocab }) => vocab)
  if (!known.length) return []
  const open = known.filter(({ vocab }) => vocab.gaps?.length)
  const unread = known.filter(({ vocab }) => vocab.unread)
  return ['', '## 词汇报告缺判（提醒）', `缺 ${open.length} 份卷、${open.reduce((sum, { vocab }) => sum + vocab.gaps.length, 0)} 篇；没查 ${unread.length} 份。判完随下次推送上线，之前页面显示待核。`,
    ...open.map(({ paperId, version, vocab }) => `- ${paperId}（${version}）：${vocab.gaps.map(gapText).join('；')}`), ...unread.map(({ paperId, vocab }) => `- ${paperId}：没查，${vocab.unread}`)]
}

/** One list, paper by paper: must-fix first inside a paper, the papers with most must-fix first. */
export function libraryList({ reports, places = new Map(), rules = [] }) {
  const wanted = issue => !rules.length || rules.some(rule => issue.ruleId.startsWith(rule))
  const papers = reports.map(report => ({ ...report, issues: report.issues.filter(wanted).sort((a, b) => (a.level === b.level ? a.ruleId.localeCompare(b.ruleId) : a.level === 'fail' ? -1 : 1)) }))
    .map(report => ({ ...report, fails: report.issues.filter(({ level }) => level === 'fail').length, queued: places.get(report.paperId) ?? [] }))
    .sort((a, b) => b.fails - a.fails || b.issues.length - a.issues.length || a.paperId.localeCompare(b.paperId))
  const byRule = new Map()
  for (const { paperId, issues } of papers) {
    for (const { ruleId, level } of issues) {
      const row = byRule.get(ruleId) ?? { ruleId, level, count: 0, papers: new Set() }
      row.count += 1; row.papers.add(paperId)
      byRule.set(ruleId, row)
    }
  }
  const summary = [...byRule.values()].map(row => ({ ...row, papers: row.papers.size, route: routeOf(row.ruleId).route })).sort((a, b) => b.papers - a.papers)
  const tsv = [['卷号', '版本', '规则', '级别', '归谁改', '已在哪张重发表', '原文', '说明', '编号', '没查', '位置'].join('\t'),
    ...papers.flatMap(({ paperId, version, queued, issues, unchecked }) => (issues.length || !unchecked.length ? issues : [{ ruleId: '', excerpt: '', message: '', key: '' }]).map(issue => [paperId, version, issue.ruleId, !issue.ruleId ? '没查全' : issue.level === 'fail' ? '须处理' : '提醒',
      issue.ruleId && routeOf(issue.ruleId).route, queued.join('、') || '没排', issue.excerpt, issue.message, issue.key, unchecked.join('、'), placeOf(issue)].map(cell).join('\t')))].join('\n')
  const dirty = papers.filter(({ issues }) => issues.length)
  const markdown = [`# 全库扫描`, '', `共 ${papers.length} 份；有须处理的 ${papers.filter(({ fails }) => fails).length} 份，只有提醒的 ${dirty.filter(({ fails }) => !fails).length} 份，没查全的 ${papers.filter(({ unchecked }) => unchecked.length).length} 份。PDF 版面和录音切点不在这里查。`,
    '', '| 规则 | 级别 | 处数 | 卷数 | 归谁改 |', '| --- | --- | --- | --- | --- |',
    ...summary.map(row => `| ${row.ruleId} | ${row.level === 'fail' ? '须处理' : '提醒'} | ${row.count} | ${row.papers} | ${row.route} |`),
    ...vocabLines(reports),
    ...dirty.flatMap(({ paperId, version, queued, issues, unchecked }) => {
      const grouped = Map.groupBy(issues, ({ ruleId }) => ruleId)
      return ['', `## ${paperId}（${version}）`, `重发表：${queued.join('、') || '没排'}${unchecked.length ? `；没查：${unchecked.join('、')}` : ''}`,
        ...[...grouped].flatMap(([ruleId, list]) => [`- ${ruleId} ×${list.length}`, ...list.slice(0, 5).map(({ excerpt }) => `  - 「${cell(excerpt).slice(0, 90)}」`), ...(list.length > 5 ? [`  - 另 ${list.length - 5} 处见 library-scan.tsv`] : [])])]
    }),
    ...(papers.some(({ issues, unchecked }) => !issues.length && unchecked.length) ? ['', '## 没查出问题、但没查全的卷', ...papers.filter(({ issues, unchecked }) => !issues.length && unchecked.length).map(({ paperId, unchecked }) => `- ${paperId}：${unchecked.join('、')}`)] : []), ''].join('\n')
  return { summary, tsv: `${tsv}\n`, markdown }
}

async function main() {
  const { values } = parseArgs({ options: { root: { type: 'string' }, server: { type: 'boolean' }, out: { type: 'string' }, papers: { type: 'string' },
    'ignore-joins': { type: 'boolean' }, scripts: { type: 'boolean' }, from: { type: 'string' }, rule: { type: 'string', multiple: true, default: [] }, queue: { type: 'string', multiple: true, default: [] } } })
  if (!values.out || [values.root, values.server, values.from].filter(Boolean).length !== 1) throw new Error('用法：scan-library.mjs --root DIR、--server 或 --from library-scan.json，加 --out DIR')
  const options = { papers: values.papers?.split(',') ?? null, ignoreJoins: Boolean(values['ignore-joins']), scripts: Boolean(values.scripts) }
  const places = queuePlaces(values.queue.map(entry => {
    const [name, files] = [entry.slice(0, entry.indexOf('=')), entry.slice(entry.indexOf('=') + 1)]
    const [list, log] = files.split(',')
    return { name, text: readFileSync(list, 'utf8'), log: log && readFileSync(log, 'utf8') }
  }))
  const earlier = values.from && JSON.parse(readFileSync(values.from, 'utf8'))
  const result = earlier ? { ...earlier, reports: earlier.reports.filter(({ paperId }) => !options.papers || options.papers.includes(paperId)) } : values.server
    ? await scanServer({ ...options, deployed: execFileSync('git', ['rev-parse', 'origin/main'], { cwd: ROOT, encoding: 'utf8' }).trim() })
    : scanRange(path.resolve(values.root), options)
  const heard = result.reports.filter(report => report.heard).map(({ paperId, version, heard }) => ({ paperId, version, heard }))
  for (const report of result.reports) delete report.heard
  // Asked here as well: the server has no full dictionary.
  const isKnown = openFullDictionary() ?? (() => false)
  if (!openFullDictionary()) console.error('本机没有整本词典：「a lone」这类 WS1 不会自动降成提醒，补上词典后用 --from 重出名单')
  for (const report of result.reports) report.issues = settleWords(report.issues, isKnown)
  const { summary, tsv, markdown } = libraryList({ reports: result.reports, places, rules: values.rule })
  mkdirSync(values.out, { recursive: true })
  // An earlier scan stays as it is: --papers may have narrowed it here.
  if (!earlier) writeFileSync(path.join(values.out, 'library-scan.json'), `${JSON.stringify({ scannedAt: new Date().toISOString(), ...options, ...result }, null, 1)}\n`)
  // Into the list the vocabulary judge works from; a paper that lacks nothing any more is taken off it. Only what is online counts.
  if (values.server) for (const { paperId, version, vocab } of result.reports) if (vocab?.gaps) recordGaps({ paperId, version, gaps: vocab.gaps })
  if (!earlier) rmSync(path.join(values.out, 'listening-scripts.json'), { force: true })
  if (heard.length) writeFileSync(path.join(values.out, 'listening-scripts.json'), `${JSON.stringify(heard, null, 1)}\n`)
  writeFileSync(path.join(values.out, 'library-scan.tsv'), tsv)
  writeFileSync(path.join(values.out, 'library-scan.md'), markdown)
  console.table(summary)
  console.log(`共 ${result.reports.length} 份，用时 ${Math.round(result.ms / 1000)} 秒，内存峰值 ${result.peakMb} MB；名单在 ${values.out}`)
  const failed = result.reports.filter(({ failed }) => failed)
  if (failed.length) { console.error(`有 ${failed.length} 份没读成：${failed.map(({ paperId }) => paperId).join('、')}`); process.exitCode = 1 }
}

if (import.meta.filename === process.argv[1]) await main()
