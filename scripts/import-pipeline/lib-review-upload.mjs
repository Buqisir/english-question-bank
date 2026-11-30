import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { appendTiming } from './lib-timing.mjs'

const FILE_PART_BYTES = 1024 * 1024

// Only immutable, digest-checked PUTs are replayed. Manifest/finalize remain single-shot.
function retryable(error) {
  return [408, 429, 500, 502, 503, 504].includes(error.status)
    || (error instanceof TypeError && !error.status)
}

function aggregatePutMetrics(timing, metrics) {
  if (!metrics) return
  const aggregate = timing.putMetrics ||= {
    count: 0, totalMs: 0, maxTotalMs: 0, durationsMs: {}, maxDurationsMs: {},
  }
  aggregate.count++
  if (Number.isFinite(metrics.totalMs)) {
    aggregate.totalMs += metrics.totalMs
    aggregate.maxTotalMs = Math.max(aggregate.maxTotalMs, metrics.totalMs)
  }
  for (const [phase, duration] of Object.entries(metrics.durationsMs || {})) {
    if (!Number.isFinite(duration)) continue
    aggregate.durationsMs[phase] = (aggregate.durationsMs[phase] || 0) + duration
    aggregate.maxDurationsMs[phase] = Math.max(aggregate.maxDurationsMs[phase] || 0, duration)
  }
}

function nextFileOffset(result, file, end, revisionId) {
  if (result?.filePart !== undefined) {
    const next = result.filePart?.nextOffset
    if (!Number.isSafeInteger(next) || next < end || next >= file.byteLength || next % FILE_PART_BYTES !== 0) {
      throw new Error(`Invalid Review file part offset for ${file.path}: ${next}`)
    }
    return next
  }
  if (result?.revision?.id !== revisionId || !Array.isArray(result?.files)
    || !result.files.some(item => item?.path === file.path && item.uploadedAt)
    || !Array.isArray(result.missingFiles) || result.missingFiles.includes(file.path)) {
    throw new Error(`Missing completed Review upload status for ${file.path}`)
  }
  return null
}

export function readUploadReceipt(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch (error) {
    if (error.code === 'ENOENT' || error instanceof SyntaxError) return null
    throw error
  }
}

export function writeUploadReceipt(file, receipt) {
  const staging = `${file}.${randomUUID()}`
  try {
    writeFileSync(staging, `${JSON.stringify(receipt, null, 2)}\n`, { flag: 'wx' })
    renameSync(staging, file)
  } finally { rmSync(staging, { force: true }) }
}

export function isVoidedUpload(revision, latestRevisionId) {
  return Boolean(revision.voidedUpload && revision.state === 'superseded'
    && revision.finalizedAt === null && revision.id !== latestRevisionId)
}

// Finalizing an older upload cannot advance the paper's latest revision.
export function supersededUpload({ paperId, latest, latestRevisionId }, row) {
  return Boolean(paperId && row.paperId === paperId
    && row.state === 'uploading' && row.finalizedAt === null
    && latest?.id && latest.id === latestRevisionId && latest.paperId === paperId
    && latest.finalizedAt && latest.state !== 'uploading'
    && Number.isSafeInteger(row.revisionNumber) && row.revisionNumber > 0
    && Number.isSafeInteger(latest.revisionNumber) && latest.revisionNumber > 0
    && row.revisionNumber < latest.revisionNumber)
}

export function reconcileRevision(status, manifest, kind, baseline, stranded = []) {
  const unknown = () => { throw new Error('UNKNOWN: Review 归属、基线或修订状态已变化') }
  if (status?.paperId !== manifest.paperId || !Array.isArray(status.revisions)
    || status.latestRevisionId !== (status.latest?.id ?? null)
    || (status.latestRevisionId && !status.revisions.some(item => item.id === status.latestRevisionId))) unknown()
  let match
  for (const item of status.revisions) {
    if (item?.paperId !== manifest.paperId || !item.id || !['candidate', 'ocr'].includes(item.reviewKind)
      || !item.bundleDigest) unknown()
    if (item.voidedUpload) {
      if (!isVoidedUpload(item, status.latestRevisionId)) unknown()
      continue
    }
    if (item.state === 'uploading' ? item.finalizedAt !== null : !item.finalizedAt) unknown()
    if (item.reviewKind === kind && item.bundleDigest === manifest.bundleDigest) {
      if (match || JSON.stringify(item.manifest?.resolvesIssueIds ?? []) !== JSON.stringify(manifest.resolvesIssueIds ?? [])) unknown()
      match = item
    } else if (item.state === 'uploading' && !supersededUpload(status, item) && !(item.reviewKind === 'candidate'
      && stranded.some(proof => item.id === proof.id && item.bundleDigest === proof.bundleDigest))) unknown()
  }
  if (match?.finalizedAt ? match.id !== status.latestRevisionId : status.latestRevisionId !== baseline) unknown()
  return match
}

export async function uploadReviewBundle({
  paperDir, manifest, api, resolveReviewFile, timelinePath, localOrigin, observe,
  concurrency = Number(process.env.QUESTION_BANK_IMPORT_UPLOAD_CONCURRENCY ?? 4),
}) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 6) {
    throw new Error('QUESTION_BANK_IMPORT_UPLOAD_CONCURRENCY must be an integer from 1 to 6')
  }
  const timing = { paperId: manifest.paperId, startedAt: new Date().toISOString(),
    manifestFiles: manifest.files.length, uploadedFiles: 0, uploadedBytes: 0,
    putSeconds: 0, putWallSeconds: 0, putAttempts: 0, putRetries: 0,
    finalizeSeconds: 0, putMode: concurrency === 1 ? 'serial' : 'parallel',
    putConcurrency: concurrency, completed: false }
  const uploadId = localOrigin && randomUUID()
  try {
    const previous = observe && await observe()
    if (previous?.finalizedAt) return { revision: previous, reconciled: true }
    const created = await api('/api/import-agent-reviews/revisions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(manifest),
    })
    if (observe && (created.revision?.bundleDigest !== manifest.bundleDigest
      || created.revision.paperId !== manifest.paperId || created.revision.state !== 'uploading'
      || (previous && (created.created !== false || previous.id !== created.revision.id))
      || !Array.isArray(created.missingFiles))) throw new Error('UNKNOWN: 登记回执与目标包不一致')
    const check = async () => {
      const current = await observe()
      if (current?.id !== created.revision.id || current.state !== 'uploading') throw new Error('UNKNOWN: 上传目标变化')
    }
    if (created.metrics) timing.registerMetrics = created.metrics
    const filesByPath = new Map(manifest.files.map(file => [file.path, file]))
    const missing = [...new Set(created.missingFiles || [])].map(relativePath => {
      const file = filesByPath.get(relativePath)
      if (!file) throw new Error(`Server requested an unknown file: ${relativePath}`)
      return file
    })
    timing.reusedFiles = manifest.files.length - missing.length
    timing.reusedBytes = manifest.files.reduce((sum, file) => sum + file.byteLength, 0)
      - missing.reduce((sum, file) => sum + file.byteLength, 0)
    const revisionPath = `/api/import-agent-reviews/revisions/${encodeURIComponent(created.revision.id)}`
    const put = async (pathname, headers, body, metricsTarget, firstPart) => {
      for (let attempt = 0; ; attempt++) {
        if (observe && firstPart) await check()
        const started = performance.now()
        // Count one initial attempt per file plus any retransmissions.
        if (firstPart || attempt > 0) timing.putAttempts++
        try {
          const result = await api(pathname, { method: 'PUT', headers, body })
          aggregatePutMetrics(metricsTarget, result?.metrics)
          return result
        } catch (error) {
          aggregatePutMetrics(metricsTarget, error.metrics)
          if (observe || attempt >= 2 || !retryable(error)) throw error
          timing.putRetries++
        } finally {
          // Include all requests in the sum; wall time is tracked separately.
          timing.putSeconds += (performance.now() - started) / 1000
        }
        await delay(250 * 2 ** attempt)
      }
    }
    let next = 0
    let failure = null
    const worker = async () => {
      while (!failure && next < missing.length) {
        const file = missing[next++]
        const segmented = created.filePartBytes === FILE_PART_BYTES && file.byteLength > FILE_PART_BYTES
        const metricsTarget = segmented ? {} : timing
        try {
          const bytes = readFileSync(resolveReviewFile(paperDir, file.path))
          const pathname = `${revisionPath}/files?path=${encodeURIComponent(file.path)}`
          const headers = { 'content-type': file.mediaType }
          if (segmented) {
            if (bytes.byteLength !== file.byteLength) {
              throw new Error(`Review file length does not match the manifest: ${file.path}`)
            }
            for (let start = 0; start !== null;) {
              const end = Math.min(start + FILE_PART_BYTES, file.byteLength)
              const result = await put(pathname, {
                ...headers,
                'content-length': String(end - start),
                'content-range': `bytes ${start}-${end - 1}/${file.byteLength}`,
              }, bytes.subarray(start, end), metricsTarget, start === 0)
              start = nextFileOffset(result, file, end, created.revision.id)
            }
          } else {
            await put(pathname, { ...headers, 'content-length': String(file.byteLength) }, bytes, metricsTarget, true)
          }
          timing.uploadedFiles++
          timing.uploadedBytes += file.byteLength
        } catch (error) {
          failure ||= error
        } finally {
          if (segmented) aggregatePutMetrics(timing, metricsTarget.putMetrics)
        }
      }
    }
    const putStarted = performance.now()
    await Promise.all(Array.from({ length: Math.min(concurrency, missing.length) }, worker))
    timing.putWallSeconds = (performance.now() - putStarted) / 1000
    // Drain active workers before reporting failure or writing the final timing receipt.
    if (failure) throw failure
    const finalizeStarted = performance.now()
    try {
      if (observe) await check()
      const result = await api(`${revisionPath}/finalize`, { method: 'POST' })
      const completed = observe && await observe()
      if (observe && (completed?.id !== created.revision.id || !completed.finalizedAt
        || result.revision?.id !== created.revision.id || !result.revision.finalizedAt)) throw new Error('UNKNOWN: finalize 回执未闭合')
      if (result.metrics) timing.finalizeMetrics = result.metrics
      timing.completed = true
      if (uploadId) {
        timing.localReceipt = { uploadId, origin: localOrigin, revisionId: result.revision?.id }
        return { ...result, localUploadId: uploadId }
      }
      return result
    } catch (error) {
      if (error.metrics) timing.finalizeMetrics = error.metrics
      throw error
    } finally {
      timing.finalizeSeconds = (performance.now() - finalizeStarted) / 1000
    }
  } finally {
    appendTiming(timelinePath, { ...timing, finishedAt: new Date().toISOString() })
  }
}
