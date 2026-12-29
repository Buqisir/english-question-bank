// 改动单（BUB-768）：就是走查结果 walk-findings-v1，revisionId 是「按哪一版改的」。这里只看单子写得对不对，不看卷。
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { WALK_FINDINGS_VERSION } from '../../shared/paper-qa/walkFindings.mjs'

const KNOWN = new Set(['schemaVersion', 'paperId', 'version', 'revisionId', 'findings', 'recordingCheck', 'pageLimits'])
const PAGE_LIMITS = new Set(['largeCompletePageLimit', 'largeNoListeningPageLimit'])
// 附件的名字就是内容的 sha256，所以单子不用另写校验值，名字里也放不进路径。
const FILE_NAME = /^([0-9a-f]{64})\.(?:json|png|svg)$/u
const text = value => typeof value === 'string' && value.trim() !== ''

export const refuseSheet = message => { throw Object.assign(new Error(`改动单不合格：${message}`), { code: 'CHANGE_SHEET_REFUSED' }) }

/** 返修命令会去读文件的几处；`set` 把名字换成实际位置。重画的图另写着 sha256，要和名字一致。 */
function fileFields({ key, detail }) {
  const at = (holder, field) => ({ key, name: holder[field], set: value => { holder[field] = value } })
  const found = []
  if (detail?.redrawn) {
    if (detail.redrawn.sha256 !== undefined && String(detail.redrawn.sha256).replace(/^sha256:/u, '') !== String(detail.redrawn.file).split('.')[0]) refuseSheet(`${key} 重画图的 sha256 和文件名不同`)
    found.push(at(detail.redrawn, 'file'))
  }
  if (typeof detail?.block === 'string') found.push(at(detail, 'block'))
  if (detail?.recognition !== undefined) found.push(at(detail, 'recognition'))
  return found
}

function sheetFiles(sheet) {
  return [...sheet.findings.flatMap(fileFields),
    ...(sheet.recordingCheck === undefined ? [] : [{ key: '听力核对记录', name: sheet.recordingCheck, set: value => { sheet.recordingCheck = value } }])]
}

/** @returns { paperId, revisionId, findings, recordingCheck, pageLimits, sha256, files }；files 是要一起交的附件 [{ name, sha256 }] */
export function readSheet(bytes) {
  let sheet
  try { sheet = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) } catch { refuseSheet('不是 JSON') }
  if (sheet?.schemaVersion !== WALK_FINDINGS_VERSION) refuseSheet(`schemaVersion 要写 ${WALK_FINDINGS_VERSION}`)
  const unknown = Object.keys(sheet).filter(key => !KNOWN.has(key))
  if (unknown.length) refuseSheet(`不认识 ${unknown.join('、')}`)
  if (!/^paper-[a-z0-9-]+$/u.test(sheet.paperId ?? '')) refuseSheet('缺卷号')
  if (!/^rev-[a-f0-9-]{36}$/u.test(sheet.revisionId ?? '')) refuseSheet('缺 revisionId，不知道是按哪一版改的')
  if (!Array.isArray(sheet.findings) || !sheet.findings.length) refuseSheet('一条改动都没有')
  const keys = new Set()
  for (const finding of sheet.findings) {
    if (!text(finding?.key) || !text(finding.ruleId)) refuseSheet('有一条没写 key 或 ruleId')
    if (keys.has(finding.key)) refuseSheet(`${finding.key} 有两条`)
    keys.add(finding.key)
    // 返修命令会不声不响地跳过别的 route。
    if (finding.route !== 'repair') refuseSheet(`${finding.key} 的 route 是 ${finding.route}，改动单只收 repair`)
  }
  const { pageLimits = {} } = sheet
  for (const [name, limit] of Object.entries(pageLimits)) if (!PAGE_LIMITS.has(name) || !Number.isInteger(limit)) refuseSheet(`pageLimits 不认识 ${name}`)
  const files = new Map(sheetFiles(sheet).map(({ key, name }) => [name, { name,
    sha256: `sha256:${(FILE_NAME.exec(name ?? '') ?? refuseSheet(`${key} 的附件要用「内容的 sha256.扩展名」做名字，实际是 ${name}`))[1]}` }]))
  return { paperId: sheet.paperId, revisionId: sheet.revisionId, findings: sheet.findings, recordingCheck: sheet.recordingCheck, pageLimits, sha256: sha256(bytes), files: [...files.values()] }
}

/** 同一张单，附件的名字换成 `locate(名字)` 给的位置。 */
export function withFiles(sheet, locate) {
  const placed = structuredClone(sheet)
  for (const { name, set } of sheetFiles(placed)) set(locate(name))
  return placed
}
