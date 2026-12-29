// 底稿文件夹（BUB-768）：把服务器上一版封存好的卷，摆成 review.mjs hydrate 取下来的样子，返修命令才认。不联网。
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { reviewBundleDigest } from '../../server/import-review/importReviewStore.mjs'
import { loadNck1ReviewSource } from '../../server/import-review/revisionProjection.mjs'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'
import { LISTENING_BASE_FILE, listeningBase } from '../import-pipeline/lib-listening-recording-check.mjs'

// 这个地址只写在底稿和返修命令之间互相对照，谁也不去连。
export const BASE_ORIGIN = 'https://eqbank.cc'
const REPORT = 'agent-ocr-correction-report-v2.json', LISTENING_REVIEW = 'listening-review-v1.json'
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const jsonText = value => `${JSON.stringify(value, null, 2)}\n`
const fail = message => { throw Object.assign(new Error(`底稿摆不出来：${message}`), { code: 'BASE_FOLDER_REFUSED' }) }

function checkReceipt(report, receipt, { paperId, ocrCorrectionReportDigest }) {
  if (digestJson(report) !== ocrCorrectionReportDigest) fail('校对报告和封存清单对不上')
  const agrees = receipt?.schemaVersion === 'web-import-ocr-review-confirmation-v1' && receipt.paperId === paperId
    && receipt.revisionId === report.ocrRevisionId && receipt.confirmationId === report.ocrConfirmationId && receipt.reviewerKind === 'import_agent'
    && receipt.sourceSetDigest === report.originalSourceSetDigest && receipt.evidenceDigest === report.ocrEvidenceDigest
    && receipt.correctionReport?.sourceSetDigest === report.originalSourceSetDigest && receipt.confirmation
  if (!agrees) fail('OCR 确认收据不是这份卷校对时的那一份')
}

/**
 * @param revision 版本那一行：id、paperId、reviewKind、state、finalizedAt、bundleDigest、sourceDigest、candidateDigest、manifest
 * @param sourceDirectory 这一版的封存文件，压着存的要先解开
 * @param ocrReceipt 校对时的 OCR 确认收据；没有校对报告的卷是 null
 * @param out 摆到哪里，不能已经存在
 */
export function layOutRevision({ revision, sourceDirectory, ocrReceipt = null, out }) {
  const { manifest, paperId } = revision
  if (revision.reviewKind !== 'candidate' || !revision.finalizedAt || manifest?.paperId !== paperId) fail('不是定稿过的版本')
  if (manifest.bundleDigest !== revision.bundleDigest || reviewBundleDigest(manifest) !== revision.bundleDigest
    || ['sourceDigest', 'candidateDigest'].some(key => manifest[key] !== revision[key])) fail('版本和它的封存清单对不上')
  if (existsSync(out)) fail(`${out} 已经存在`)
  const work = `${out}.partial`
  rmSync(work, { recursive: true, force: true })
  const at = name => path.join(work, name)
  try {
    for (const file of manifest.files) {
      const target = path.resolve(work, file.path)
      if (!target.startsWith(`${path.resolve(work)}${path.sep}`) || file.path.startsWith('signals/')) fail(`清单里的路径不对 ${file.path}`)
      mkdirSync(path.dirname(target), { recursive: true })
      copyFileSync(path.join(sourceDirectory, file.path), target)
      const bytes = readFileSync(target)
      if (bytes.length !== file.byteLength || sha256(bytes) !== file.sha256) fail(`${file.path} 和封存清单对不上`)
    }
    mkdirSync(at('signals'), { recursive: true })
    if (existsSync(at(REPORT)) || manifest.ocrCorrectionReportDigest) {
      checkReceipt(readJson(at(REPORT)), ocrReceipt, manifest)
      writeFileSync(at('signals/agent-proofreading-receipt.json'), jsonText(ocrReceipt))
    }
    copyFileSync(at('config.json'), at('signals/review-restore-config.json'))
    writeFileSync(at('signals/review-restore.json'), jsonText({ schemaVersion: 'review-restore-v1', paperId, origin: BASE_ORIGIN, revisionId: revision.id, bundleDigest: revision.bundleDigest,
      sealedRevision: Object.fromEntries(['id', 'paperId', 'reviewKind', 'state', 'finalizedAt', 'bundleDigest', 'sourceDigest', 'candidateDigest', 'manifest'].map(key => [key, revision[key]])) }))
    // 听力原来说了什么、切在哪里，返修命令拿它认出这次动了哪几段。早年的卷读不了就没有，那时每一段都要核。
    if (existsSync(at(LISTENING_REVIEW))) {
      let materialization = null
      try { ({ materialization } = loadNck1ReviewSource(work)) } catch { /* 同 hydrate */ }
      if (materialization) writeFileSync(at(LISTENING_BASE_FILE), jsonText(listeningBase(materialization, readJson(at(LISTENING_REVIEW)), revision.id)))
    }
    renameSync(work, out)
  } finally { rmSync(work, { recursive: true, force: true }) }
}
