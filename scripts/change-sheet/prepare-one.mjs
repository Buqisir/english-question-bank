// 按一张改动单备好一份卷（BUB-768）。一份卷一个子进程：不联网、不上传、不碰数据库，只读底稿文件夹，只写工作文件夹。
// 用法：node prepare-one.mjs <任务文件>，结果写在任务文件旁边的 result.json。格式见 README「改动单」。
// 怎么改由返修命令 repair-from-walk 定，这里不另写规则：只管底稿变了没有、哪几条要退、答案有没有批准。
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { PRODUCT_MANIFEST } from '../../server/paper-import/frozenProducts.mjs'
import { pdfFollowsEnabled } from '../../server/paper-import/pdfBehind.mjs'
import { contentReuseEnabled, withContentReuse } from '../../server/paper-canonical/contentReuse.mjs'
import { withPdfRegionsKept } from '../../server/paper-canonical/pdfRegionRaster.mjs'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { freezeProducts } from '../import-pipeline/lib-freeze-replan.mjs'
import { recordPdfBehind } from '../import-pipeline/lib-pdf-behind.mjs'
import { REVIEWED_NOTE_RULE } from '../import-pipeline/lib-reviewed-note.mjs'
import { classifyFindings, repairFromWalk } from '../import-pipeline/repair-from-walk.mjs'
import { hydratedEvidenceBase } from '../import-pipeline/review.mjs'
import { answersOf, changedAnswers, conflictOf, takeApart, unapprovedAnswers, wronglyChanged } from './compare.mjs'
import { readSheet, refuseSheet, withFiles } from './sheet.mjs'

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const giveBack = (code, message) => { throw Object.assign(new Error(message), { returned: { code } }) }
const said = list => list.map(({ key, reason }) => `${key} ${reason}`).join('；')

function openBase(directory) {
  // 底稿写着自己从哪里来，返修命令拿环境变量和它对照。
  process.env.QUESTION_BANK_IMPORT_OPS_ORIGIN = readJson(path.join(directory, 'signals/review-restore.json')).origin
  return { directory, revision: hydratedEvidenceBase(directory).revision }
}

const mustPrint = why => { throw Object.assign(new Error(why), { mustPrint: true }) }

/** 只改了正文错字时不重出 PDF：底稿的 PDF 原样留着，写明落后。判下来不行就停，由叫它的人腾出内存再用 now 重来，这里不自己出。 */
function followingFreeze({ base, pdf }) {
  if (!pdfFollowsEnabled()) mustPrint('「PDF 后跟」没有打开')
  if (readJson(path.join(base.directory, PRODUCT_MANIFEST)).behind) mustPrint('底稿的 PDF 已经落后，这次一起补上')
  return args => {
    const bundle = args[args.indexOf('--paper-dir') + 1]
    cpSync(path.join(base.directory, 'products'), path.join(bundle, 'products'), { recursive: true })
    try {
      recordPdfBehind({ beforeDirectory: base.directory, afterDirectory: bundle })
      pdf.behind = true
      return { status: 0, stdout: '{}', stderr: '' }
    } catch (error) {
      if (!/^PDF_FOLLOW_/u.test(error.code ?? '')) throw error
      mustPrint(error.message)
    }
  }
}

/** 从头套一遍。有改不成的就在出 PDF 之前停下，还回是哪几条。 */
async function applyOnce({ sheet, base, before, findings, workDirectory, freeze, spoil }) {
  const work = mkdtempSync(path.join(workDirectory, 'run-'))
  cpSync(base.directory, path.join(work, 'sealed'), { recursive: true })
  const findingsFile = path.join(work, 'findings.json')
  writeFileSync(findingsFile, JSON.stringify({ schemaVersion: 'walk-findings-v1', paperId: sheet.paperId, revisionId: base.revision.id, findings }))
  let dropped = null
  const beforePrint = (bundle, applied) => {
    dropped = [...applied.skipped, ...applied.owner]
    if (dropped.length) throw Object.assign(new Error('有几条改不成'), { code: 'SOME_NOT_APPLIED' })
    spoil?.(bundle, applied)
    const after = answersOf(bundle), changed = changedAnswers(before, after)
    const unapproved = unapprovedAnswers({ before, after, answerItems: applied.answerItems, findings })
    if (unapproved.length) giveBack('ANSWER_NOT_APPROVED', `答案会变，却没有批准记录：${unapproved.join('、')}`)
    if (sheet.revisionId !== base.revision.id && changed.length) giveBack('BASE_CHANGED', `底稿已经换了一版，改答案的单子要按现在这一版重写：${changed.join('、')}`)
  }
  try {
    const result = await repairFromWalk({ paperId: sheet.paperId, findingsFile, round: 1, work, dryRun: true, freeze, afterRepairs: beforePrint,
      recordingCheck: sheet.recordingCheck, pageLimits: sheet.pageLimits })
    const quiet = findings.filter(({ key }) => !result.fixed.includes(key)).map(({ key }) => key)
    if (quiet.length) giveBack('STOPPED', `返修命令没说这几条改成了没有：${quiet.join('、')}`)
    return { dropped: [], ready: result.ready ?? giveBack('NOTHING_APPLIED', '套完和底稿一样，没有要发的') }
  } catch (error) {
    if (error.code === 'SOME_NOT_APPLIED') { rmSync(work, { recursive: true, force: true }); return { dropped } }
    if (error.code === 'REPAIR_STOPPED') giveBack('STOPPED', error.message)
    throw error
  }
}

/** 单子按的那一版。它就是底稿时不用给。 */
function openAsked({ sheet, askedDirectory, base }) {
  if (sheet.revisionId === base.revision.id) return null
  if (!askedDirectory || !existsSync(askedDirectory)) giveBack('ASKED_MISSING', `单子按 ${sheet.revisionId} 改的，现在是 ${base.revision.id}；没有那一版，比不出动过哪里`)
  const asked = openBase(askedDirectory)
  if (asked.revision.id !== sheet.revisionId || asked.revision.paperId !== sheet.paperId) giveBack('ASKED_MISSING', `给的旧版是 ${asked.revision.id}，单子按的是 ${sheet.revisionId}`)
  return asked
}

/** 归属表有没登记的字段、文件，或排法不合规则的卷，分不成题组，还回 { why }；why 写明是哪个文件的哪一处。 */
function apart(directory, manifest, sealed) {
  try { return takeApart(directory, manifest, sealed) } catch (error) {
    if (error.code !== 'LOOSE_LEAF_REFUSED') throw error
    return { why: error.message }
  }
}

/** 不该变的没变；底稿换过版的，这次动的几处从那一版到现在没有别人动过。 */
function checkPlaces({ sheet, asked, base, bundle, manifest }) {
  const now = apart(base.directory, base.revision.manifest, base)
  if (now.why) {
    if (asked) giveBack('BASE_CHANGED', `底稿已经换了一版，这份卷又分不成题组来比：${now.why}`)
    return now.why
  }
  const after = apart(bundle, manifest, base)
  if (after.why) giveBack('STOPPED', `底稿分得成题组，改完分不成了：${after.why}`)
  const wrong = wronglyChanged(now, after, file => readFileSync(path.join(base.directory, file)).equals(readFileSync(path.join(bundle, file))))
  if (wrong.length) giveBack('STOPPED', `改到了不该改的：${wrong.join('；')}`)
  if (!asked) return null
  const then = apart(asked.directory, asked.revision.manifest, asked)
  if (then.why) giveBack('BASE_CHANGED', `底稿已经换了一版，单子按的那一版分不成题组来比：${then.why}`)
  const conflict = conflictOf(then, now, after)
  if (conflict) giveBack('BASE_CHANGED', `底稿从 ${sheet.revisionId} 换到了 ${base.revision.id}：${conflict}`)
  return null
}

/** @param spoil 只给检查用：出 PDF 之前把改好的卷弄坏，看后面拦不拦 */
export async function prepareOne(job, { freeze = freezeProducts, spoil } = {}) {
  if (!['now', 'later'].includes(job.pdf)) throw new Error(`任务里的 pdf 只能是 now 或 later，实际是 ${job.pdf}`)
  const pdf = {}
  const started = Date.now(), seconds = {}
  const lap = name => { seconds[name] = Math.round((Date.now() - started) / 100) / 10 }
  const sheetBytes = readFileSync(job.sheetFile)
  const known = { sheetSha256: sha256(sheetBytes) }
  const returned = []
  let every = []
  try {
    const written = readSheet(sheetBytes)
    Object.assign(known, { paperId: written.paperId, askedRevisionId: written.revisionId })
    every = written.findings.map(({ key }) => key)
    const sheet = withFiles(written, name => path.join(path.resolve(job.attachmentsDirectory ?? refuseSheet(`没有给附件 ${name}`)), name))
    for (const file of written.files) {
      const at = path.join(job.attachmentsDirectory, file.name)
      if (!existsSync(at) || sha256(readFileSync(at)) !== file.sha256) refuseSheet(`附件 ${file.name} 没有，或内容和名字对不上`)
    }
    if (existsSync(job.workDirectory)) throw new Error(`工作文件夹 ${job.workDirectory} 已经在了，重来要先删掉`)
    mkdirSync(job.workDirectory, { recursive: true })
    const base = openBase(job.baseDirectory)
    known.baseRevisionId = base.revision.id
    if (base.revision.paperId !== sheet.paperId) refuseSheet(`单子是 ${sheet.paperId} 的，底稿是 ${base.revision.paperId}`)
    const asked = openAsked({ sheet, askedDirectory: job.askedDirectory, base })
    const products = job.pdf === 'later' ? followingFreeze({ base, pdf }) : freeze
    lap('opened')

    const drop = list => {
      // 一条可能报两次；说得出是哪一条才拿得掉。
      const lost = [...new Map(list.map(({ key, reason }) => [key, { key, reason }])).values()]
      if (!lost.length || lost.some(({ key }) => !left.some(finding => finding.key === key))) giveBack('STOPPED', `有改不成的，但认不出是哪一条：${said(lost)}`)
      returned.push(...lost)
      if (asked) giveBack('BASE_CHANGED', `底稿已经换了一版，有几条在现在这一版上套不上：${said(lost)}`)
      if (sheet.findings.some(({ ruleId }) => ruleId === REVIEWED_NOTE_RULE)) giveBack('STOPPED', `说明要和正文一起改，有几条没改成，整张不套：${said(lost)}`)
      left = left.filter(({ key }) => !lost.some(entry => entry.key === key))
      if (!left.length) giveBack('NOTHING_APPLIED', '一条都没套上')
    }
    let left = sheet.findings, run = null
    const before = answersOf(base.directory)
    const { skipped, owner } = classifyFindings({ findings: left })
    if (skipped.length || owner.length) drop([...skipped, ...owner])
    while (!run?.ready) {
      run = await applyOnce({ sheet, base, before, findings: left, workDirectory: job.workDirectory, spoil, freeze: products })
      if (run.dropped.length) drop(run.dropped)
    }
    lap('prepared')
    const manifest = readJson(path.join(run.ready, 'manifest.json'))
    const notApart = checkPlaces({ sheet, asked, base, bundle: path.join(run.ready, 'bundle'), manifest })
    lap('compared')
    const directory = path.join(path.resolve(job.workDirectory), 'ready')
    const { changedFiles } = readJson(path.join(run.ready, 'repair-receipt.json'))
    renameSync(run.ready, directory)
    return { outcome: 'ready', ...known, applied: left.map(({ key }) => key), returned, ready: { directory, bundleDigest: manifest.bundleDigest, changedFiles }, pdfBehind: pdf.behind === true, ...(notApart ? { notApart } : {}), seconds }
  } catch (error) {
    if (error.mustPrint) return { outcome: 'print', ...known, applied: [], returned: [], reason: error.message, seconds }
    const code = error.code === 'CHANGE_SHEET_REFUSED' ? 'SHEET_INVALID' : error.returned?.code
    if (!code) throw error
    const reasons = new Map(returned.map(({ key, reason }) => [key, reason]))
    return { outcome: 'returned', ...known, applied: [], returned: every.map(key => ({ key, reason: reasons.get(key) ?? '整张没套' })), code, reason: error.message, seconds }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = path.resolve(process.argv[2])
  const out = path.join(path.dirname(file), 'result.json')
  rmSync(out, { force: true })
  const prepare = () => withPdfRegionsKept(() => prepareOne(JSON.parse(readFileSync(file, 'utf8'))))
  let result
  try { result = await (contentReuseEnabled() ? withContentReuse(prepare) : prepare()) } catch (error) {
    result = { outcome: 'failed', applied: [], returned: [], code: error.code ?? error.reasonCode ?? error.name, reason: error.stack ?? String(error) }
  }
  writeFileSync(`${out}.tmp`, JSON.stringify({ schemaVersion: 'change-sheet-result-v1', ...result, peakMiB: Math.round(process.resourceUsage().maxRSS / 1024) }))
  renameSync(`${out}.tmp`, out)
}
