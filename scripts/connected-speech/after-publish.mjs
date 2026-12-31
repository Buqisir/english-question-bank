#!/usr/bin/env node
// 软发布后，线上这份卷的连读标注还对不对得上；对不上就按线上现行版重算（BUB-704）。
//   after-publish.mjs <paperId>            只查。对不上的记进待重算名单
//   after-publish.mjs <paperId> --redo     对不上时取这一卷的讲评和录音，本机算（约 6 分钟）、上传、读回
//   after-publish.mjs <paperId> --before   发布前记下现在哪些句子有标注，发完才比得出少没少
//   after-publish.mjs --pending            整批发完后，把名单里的一份一份重算；还有没清的就失败，列出是哪几份
//   加 --accept-fewer "原因"（和 --redo 一起）  标注变少、人看过没问题时，写明原因放行
// 标注按「原文 + 第一遍起止时间」对句，返修改了原文或切点，那几句就不显示、也不报错。没算成之前不动线上旧标注，没变的句子照常显示。
// 名单默认在 imports/ 下，会随检出和云端会话一起没掉：批量发卷要设 EQB_CONNECTED_SPEECH_PENDING，见 docs/cuts/remote-repair/connected-speech.md。
// 只处理刚发布的卷，不要拿去遍历题库。退出码：0 对得上，1 对不上或名单没清完，2 没查成或没补成。
import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { digestJson } from '../../shared/paper-canonical/stable.mjs'

const root = path.resolve(import.meta.dirname, '../..')
const COMMAND = 'node scripts/connected-speech/after-publish.mjs'
const modelPython = env => env.EQB_CONNECTED_SPEECH_PYTHON || path.join(os.homedir(), '.local/share/eqb-connected-speech/bin/python')

// ---- 待重算名单：{ [paperId]: { revisionId, relabelConnectedSpeech, before, reason, at } } ----

const pendingFile = env => env.EQB_CONNECTED_SPEECH_PENDING || path.join(root, 'imports/connected-speech-pending.json')

export function pendingList(env = process.env) {
  const file = pendingFile(env)
  const read = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {})
  const write = (list) => {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(`${file}.tmp-${process.pid}`, `${JSON.stringify(list, null, 2)}\n`)
    renameSync(`${file}.tmp-${process.pid}`, file)
  }
  return {
    file,
    all: read,
    get: paperId => read()[paperId] ?? null,
    set: (paperId, entry) => { const list = read(); write({ ...list, [paperId]: { ...list[paperId], ...entry, at: new Date().toISOString() } }) },
    clear: (paperId) => { const { [paperId]: gone, ...rest } = read(); if (gone) write(rest) },
  }
}

// ---- 线上现状 ----

const bindingOf = ({ en, passes }) => digestJson([en, passes[0].start, passes[0].end])

/** 有时间的句子才标得了（和 label.py sentences_of 同一条件）；一句都没有时间的段另列，标不了。 */
export function markable(analysis) {
  const timed = {}
  const untimed = []
  for (const [segment, { sentences }] of Object.entries(analysis?.materials ?? {})) {
    const own = (sentences ?? []).filter(({ id, en, passes }) => id && en && passes?.[0] && passes[0].end > passes[0].start)
    if (own.length) timed[segment] = own
    else untimed.push(segment)
  }
  return { timed, untimed }
}

/**
 * get(target) → { status, body }。没有听力讲评的卷只读一次。
 * relabelConnectedSpeech 和合稿回执里的同名字段一个写法：segment 是讲评 materials 的键，sentences 是句 id。
 * marked 是有标注的句子：{ [segment]: { [句 id]: 原文加时间的摘要 } }。
 */
export async function readConnectedSpeech(paperId, get) {
  const id = encodeURIComponent(paperId)
  const analysis = await get(`/paper-assets/${id}/latest/analyses/listening-analysis-v1.json`)
  if (analysis.status === 404) return { paperId, sentences: 0, relabelConnectedSpeech: [], untimed: [], marked: {}, timed: {} }
  if (analysis.status !== 200 || !analysis.body) throw new Error(`听力讲评：HTTP ${analysis.status}`)
  const { timed, untimed } = markable(analysis.body)
  const online = await get(`/api/listening-connected-speech?paperId=${id}`)
  if (online.status !== 200 || !online.body?.segments) throw new Error(`连读标注：HTTP ${online.status}`)
  const relabelConnectedSpeech = [], marked = {}, bindings = {}
  for (const [segment, sentences] of Object.entries(timed)) {
    // The server leaves out a sentence whose text or cut changed, and does not count one it never had.
    const stored = online.body.segments[segment]?.sentences ?? {}
    const missing = sentences.filter(sentence => !stored[sentence.id]).map(sentence => sentence.id)
    if (missing.length) relabelConnectedSpeech.push({ segment, sentences: missing })
    bindings[segment] = Object.fromEntries(sentences.map(sentence => [sentence.id, bindingOf(sentence)]))
    const own = sentences.filter(sentence => stored[sentence.id]?.length)
    if (own.length) marked[segment] = Object.fromEntries(own.map(sentence => [sentence.id, bindings[segment][sentence.id]]))
  }
  return { paperId, sentences: Object.values(timed).flat().length, relabelConnectedSpeech, untimed, marked, timed: bindings }
}

const countMarked = marked => Object.values(marked).reduce((sum, own) => sum + Object.keys(own).length, 0)

/**
 * 有标注的句子比发布前少了没有，为什么。
 * changed：句子改过或没了，说得通。unexplained：没改过的句子丢了标注，或整段变空，多半是标注文件空了或漏段，重算能补。
 * gone：整段没有逐句时间了，或整份听力讲评都没了，重算补不回来，要人看。
 */
export function fewerThanBefore(before, now) {
  const counts = { before: countMarked(before), after: countMarked(now.marked) }
  const changed = [], unexplained = [], gone = []
  for (const [segment, own] of Object.entries(before)) {
    const lost = Object.keys(own).filter(id => !now.marked[segment]?.[id])
    if (!lost.length) continue
    if (!now.timed[segment]) {
      gone.push(`${segment} 本来 ${lost.length} 句有标注，现在${now.untimed.includes(segment) ? '没有逐句时间了' : '线上没有这一段了'}`)
      continue
    }
    const same = lost.filter(id => now.timed[segment][id] === own[id])
    const emptied = !now.marked[segment]
    if (emptied) unexplained.push(`${segment} 本来 ${Object.keys(own).length} 句有标注，现在一句都没有`)
    else if (same.length) unexplained.push(`${segment} 有 ${same.length} 句没改过，标注却没了`)
    if (!emptied && lost.length > same.length) changed.push(`${segment} 有 ${lost.length - same.length} 句改过或没了`)
  }
  return counts.after < counts.before || unexplained.length || gone.length ? { ...counts, changed, unexplained, gone } : null
}

export function reportOf({ paperId, sentences, relabelConnectedSpeech: stale, untimed, marked, fewer }) {
  const lost = stale.reduce((sum, row) => sum + row.sentences.length, 0)
  const lines = [!sentences ? `${paperId}：没有能标连读的听力句子`
    : `${lost ? '⚠ ' : ''}${paperId}：连读标注 ${sentences - lost}/${sentences} 句对得上，${countMarked(marked)} 句有标注${lost ? `；对不上的：${stale.map(row => `${row.segment}（${row.sentences.length} 句）`).join('、')}` : ''}`]
  if (untimed.length) lines.push(`  · 没有逐句时间，标不了：${untimed.join('、')}`)
  if (fewer) lines.push(`  · 有标注的句子从 ${fewer.before} 句变成 ${fewer.after} 句：${[...fewer.gone, ...fewer.unexplained, ...fewer.changed].join('；')}`)
  return lines.join('\n')
}

/** 对得上、也没有说不通地变少，才从名单里去掉；否则留在名单上。 */
function settle(result, { pending, revisionId, acceptFewer = null }) {
  const { paperId, relabelConnectedSpeech } = result
  const before = pending.get(paperId)?.before
  const fewer = before && !relabelConnectedSpeech.length ? fewerThanBefore(before, result) : null
  const open = acceptFewer ? [] : [...(fewer?.gone ?? []), ...(fewer?.unexplained ?? [])]
  const ok = !relabelConnectedSpeech.length && !open.length
  if (ok) pending.clear(paperId)
  else pending.set(paperId, { revisionId, relabelConnectedSpeech, reason: open.length ? `标注变少，说不通：${open.join('；')}` : '原文或切点变了，标注对不上' })
  return { ...result, fewer, ok }
}

export async function checkConnectedSpeech(paperId, get, { pending = pendingList(), revisionOf } = {}) {
  return settle(await readConnectedSpeech(paperId, get), { pending, revisionId: await revisionOf(paperId, get) })
}

/** 发布前记一笔。这一笔一直留在名单上，直到发布后查过、对得上；中途断了也不会漏。 */
export async function noteBefore(paperId, get, { pending = pendingList(), revisionOf } = {}) {
  const { marked } = await readConnectedSpeech(paperId, get)
  // Published twice before the marks were redone: the first count is the one to come back to.
  pending.set(paperId, { revisionId: await revisionOf(paperId, get), before: pending.get(paperId)?.before ?? marked, reason: '发布前记的，发布后还没查过' })
}

const run = (file, args, options) => new Promise((resolve, reject) => {
  execFile(file, args, { maxBuffer: 16 * 1024 * 1024, ...options }, (error, stdout, stderr) =>
    error ? reject(new Error(`标注失败：${String(stderr || error.message).trim().split('\n').at(-1)}`)) : resolve(stdout))
})

// asr-slot.py：和听力识别、找图模型共用一个占位，同一台机器一次只跑一个。
const labelOnThisMachine = ({ paperId, analysis, audio, out }) => run('python3', [path.join(root, 'scripts/import-pipeline/asr-slot.py'),
  modelPython(process.env), path.join(import.meta.dirname, 'label.py'), '--analysis', analysis, '--audio', audio, '--out', out, '--paper-id', paperId],
{ env: { ASR_RUN_TIMEOUT: '1800', ...process.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_VERBOSITY: 'error' } })

/**
 * 按线上现行版整卷重算、上传、读回。算的时候线上换了版本就作废，按新版重来，最多 attempts 次。
 * 上传是整份替换，只在算成之后做；在那之前线上旧标注不动。
 */
export async function redoConnectedSpeech(paperId, get, { label = labelOnThisMachine, pending = pendingList(), revisionOf, attempts = 2, acceptFewer = null } = {}) {
  const base = `/paper-assets/${encodeURIComponent(paperId)}/latest`
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const revisionId = await revisionOf(paperId, get)
    const online = await readConnectedSpeech(paperId, get)
    // Labelling again helps a stale sentence or an emptied segment, not one that lost its times or its lecture.
    const lost = fewerThanBefore(pending.get(paperId)?.before ?? {}, online)
    if (!online.relabelConnectedSpeech.length && (acceptFewer || !lost?.unexplained.length)) {
      const settled = settle(online, { pending, revisionId, acceptFewer })
      if (!settled.ok) throw new Error(`重算补不回来，要人看。${reportOf(settled)}`)
      return settled
    }
    const work = mkdtempSync(path.join(os.tmpdir(), 'eqb-connected-speech-'))
    try {
      const files = { paperId, analysis: path.join(work, 'analysis.json'), audio: path.join(work, 'playback.mp3'), out: path.join(work, 'marks.json') }
      await get.file(`${base}/analyses/listening-analysis-v1.json`, files.analysis)
      await get.file(`${base}/listening/playback.mp3`, files.audio)
      await label(files)
      const document = JSON.parse(readFileSync(files.out, 'utf8'))
      if (await revisionOf(paperId, get) !== revisionId) continue
      const { status, body } = await get.put(`/api/listening-connected-speech/${encodeURIComponent(paperId)}`, document)
      if (status !== 200) throw new Error(`上传失败：HTTP ${status}${body?.error ? `，${body.error}` : ''}`)
      const after = settle(await readConnectedSpeech(paperId, get), { pending, revisionId, acceptFewer })
      if (!after.ok) throw new Error(`重算后还不对。${reportOf(after)}`)
      return after
    } finally { rmSync(work, { recursive: true, force: true }) }
  }
  throw new Error(`算的时候线上又换了版本，${attempts} 次都作废了`)
}

/** 名单里的一份一份重算。一份没成不耽误下一份；返回还没清的。 */
export async function redoPending(get, { pending = pendingList(), say = console.log, redo = redoConnectedSpeech, revisionOf } = {}) {
  for (const paperId of Object.keys(pending.all())) {
    try { say(reportOf(await redo(paperId, get, { pending, revisionOf }))) } catch (error) {
      const reason = error.message.split('\n')[0]
      if (pending.get(paperId)) pending.set(paperId, { reason })
      say(`⚠ ${paperId}：${reason}`)
    }
  }
  return pending.all()
}

// ---- 发布命令用的两步。都只提醒，不影响发布 ----

const self = fileURLToPath(import.meta.url)
const off = env => env.EQB_SKIP_CONNECTED_SPEECH_CHECK === '1'

function noteFailure(paperId, env, reason) {
  try { pendingList(env).set(paperId, { reason }) } catch { /* the warning below still names the paper */ }
}

export function connectedSpeechBeforePublish(paperId, { env = process.env, exec = execFileSync, warn = message => console.error(message) } = {}) {
  if (off(env)) return 'skipped'
  try {
    exec(process.execPath, [self, paperId, '--before'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 5 * 60_000 })
    return 'ok'
  } catch (error) {
    warn(`⚠ 没记下发布前的连读标注（不影响软发布，发完比不出标注少没少）：${String(error.stderr || error.message).trim().split('\n')[0]}`)
    return 'failed'
  }
}

/** redo：单份返修，装了模型就当场重算。批量发卷不在中间算，只进名单，整批发完跑 --pending。 */
export function connectedSpeechAfterPublish(paperId, { redo = false, env = process.env, exec = execFileSync, installed = existsSync, warn = message => console.error(message) } = {}) {
  if (off(env)) return 'skipped'
  const here = redo && installed(modelPython(env))
  try {
    const report = exec(process.execPath, [self, paperId, ...(here ? ['--redo'] : [])],
      { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: (here ? 90 : 5) * 60_000 })
    if (here || String(report).includes('变成')) warn(String(report).trim())
    return 'ok'
  } catch (error) {
    const again = `已记进待重算名单 ${pendingFile(env)}。整批发完运行 ${COMMAND} --pending（要先装模型：bash scripts/connected-speech/setup.sh）`
    if (error.status === 1 && error.stdout) { warn(`${String(error.stdout).trim()}\n  ${again}`); return 'stale' }
    const reason = String(error.stderr || error.message).trim().split('\n')[0]
    noteFailure(paperId, env, reason)
    warn(`⚠ 连读标注没查成或没补成（不影响软发布）：${reason}。${again}`)
    return 'failed'
  }
}

async function main(argv) {
  const { onlineSession, readOnlineRevision } = await import('../import-pipeline/lib-done-sheet-read.mjs')
  const revisionOf = async (paperId, get) => {
    const { revisionId } = await readOnlineRevision(paperId, get)
    if (!revisionId) throw new Error('读不出线上现在是哪一版')
    return revisionId
  }
  if (argv.length === 1 && argv[0] === '--pending') {
    console.log(`待重算名单：${pendingList().file}`)
    if (!Object.keys(pendingList().all()).length) return console.log('名单是空的')
    const left = Object.entries(await redoPending(await onlineSession({ write: true }), { revisionOf }))
    if (!left.length) return console.log('名单清完了')
    console.error(`⚠ 还有 ${left.length} 份没清（${pendingList().file}）：\n${left.map(([paperId, { reason }]) => `  ${paperId}：${reason}`).join('\n')}`)
    process.exitCode = 1
    return
  }
  const [paperId, mode, accept, acceptFewer] = argv
  if (!/^paper-[a-z0-9._-]+$/u.test(paperId ?? '') || ![undefined, '--redo', '--before'].includes(mode)
    || (accept !== undefined && !(mode === '--redo' && accept === '--accept-fewer' && acceptFewer?.trim() && argv.length === 4))) {
    throw new Error(`用法：${COMMAND} <paperId> [--before | --redo [--accept-fewer "原因"]]，或 ${COMMAND} --pending`)
  }
  const get = await onlineSession({ write: mode === '--redo' })
  if (mode === '--before') return noteBefore(paperId, get, { revisionOf })
  const result = await (mode === '--redo' ? redoConnectedSpeech(paperId, get, { revisionOf, acceptFewer }) : checkConnectedSpeech(paperId, get, { revisionOf }))
  console.log(reportOf(result) + (acceptFewer ? `\n  · 放行：${acceptFewer}` : ''))
  if (!result.ok) process.exitCode = 1
}

if (import.meta.main) main(process.argv.slice(2)).catch((error) => {
  console.error(error.message)
  process.exitCode = 2
})
