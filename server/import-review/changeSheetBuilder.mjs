// 把一张改动单备成可以发的一版（BUB-767，第 3 步乙块）：子进程里套单子，装进审核库，走和上传一样的定稿检查。
// 只管一张单怎么做；什么时候做、没成怎么办归发布队列（publishQueue.mjs）。每次从头做，做到一半的下次先清掉。
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { deployYield } from '../deployYield.mjs'
import { receiveVerifiedUpload } from '../import-ops/receiveVerifiedUpload.mjs'
import { pdfFollowsEnabled } from '../paper-import/pdfBehind.mjs'
import { changeSheetMemoryGateConfig, promotionMemoryGateConfig, waitForPromotionMemoryHeadroom } from './promotionMemoryGate.mjs'
import { refusedAtAdmission } from './publishQueueRoutes.mjs'
import { runChangeSheetWorker } from './runChangeSheetWorker.mjs'
import { whenReviewWritable } from './reviewWriteGate.mjs'

const program = name => fileURLToPath(new URL(`../../scripts/change-sheet/${name}`, import.meta.url))
export const CHANGE_SHEET_PROGRAMS = Object.freeze({ baseFolder: program('base-folder.mjs'), prepare: program('prepare-one.mjs') })
// 线上每个版本的 data/ 是指向共享目录的软链接，封存检查不认经过软链接的路径（SEALED_PATH_UNSAFE）：先换成真路径。
export const changeSheetsRoot = importOpsPath => path.join(realpathSync(path.dirname(importOpsPath)), 'change-sheets')

// 没开始、或别人正好动了同一份卷：过一会从头再来，不算出错。
const TRY_LATER = new Set(['SERVER_YIELDING', 'IMPORT_REVIEW_PROMOTION_MEMORY_BUSY', 'IMPORT_REVIEW_PROMOTION_BUSY', 'IMPORT_REVIEW_BASE_REVISION_STALE',
  'IMPORT_REVIEW_FILES_CHANGING', 'IMPORT_REVIEW_SHIPPING_IN_PROGRESS'])
const REUSABLE = /^(audio\/|image\/|application\/(?:pdf|json)$)/ // the same media types an upload keeps once per content
const stop = (code, message) => { throw Object.assign(new Error(message), { code }) }

/** 单子和附件放在盘上，一张单一个目录，按单子内容取名；做完或撤下就删。 */
export function createChangeSheetFiles(root) {
  const at = digest => path.join(root, digest.replace(/^sha256:/u, ''))
  return {
    save(digest, sheet, attachments) {
      const target = at(digest), staging = `${target}.saving`
      rmSync(staging, { recursive: true, force: true })
      mkdirSync(path.join(staging, 'files'), { recursive: true })
      writeFileSync(path.join(staging, 'sheet.json'), sheet)
      for (const { name, bytes } of attachments) {
        if (path.basename(name) !== name) throw new Error(`change sheet: bad attachment name ${name}`)
        writeFileSync(path.join(staging, 'files', name), bytes, { flag: 'wx' })
      }
      rmSync(target, { recursive: true, force: true })
      renameSync(staging, target)
    },
    remove(digest) { rmSync(at(digest), { recursive: true, force: true }) },
    /** 只留还没做完的单子；收单收到一半、做完没删掉的都清走。 */
    keepOnly(digests) {
      const keep = new Set([...digests].map(digest => path.basename(at(digest))))
      if (existsSync(root)) for (const name of readdirSync(root)) if (!keep.has(name)) rmSync(path.join(root, name), { recursive: true, force: true })
    },
    sheetFile: digest => path.join(at(digest), 'sheet.json'),
    attachments: digest => path.join(at(digest), 'files'),
    work: digest => path.join(at(digest), 'build'),
    // 临时文件夹不放在单子自己的目录里：Chromium 在里面建套接字，整条路径超过 107 个字节就起不来，PDF 一份也出不了。
    // 一次只备一份，做完就清。
    tmp: path.join(root, 'tmp'),
  }
}

const refused = ({ returned: [reasonCode, reason] }) => ({ outcome: 'returned', reasonCode, reason })
const notTextFirst = error => String(error.code).startsWith('PDF_FOLLOW_')

/**
 * `mayStart()` 说出为什么现在不该动手，能动手就是 null；`begin()` 是登记长活，部署在让路时还回 null。
 * 还回 { outcome: 'ready' | 'returned' | 'later' | 'fault', … }，自己不抛。
 */
export function createChangeSheetBuilder({
  getStore, getBlobStore = () => null, currentPublication, filesRoot, files, programs = CHANGE_SHEET_PROGRAMS, begin = () => deployYield.begin('change-sheet'),
  waitForMemory = waitForPromotionMemoryHeadroom, run = runChangeSheetWorker, now = () => Date.now(),
}) {
  // 已经知道要出 PDF 的单子，和原因：等不到内存放回去的，下次直接按出 PDF 的门等，不再白备一遍。只在内存里，重启就忘。
  const mustPrint = new Map()

  function ocrReceipt(revisionId) {
    const revision = getStore().getRevision(revisionId)
    if (revision?.reviewKind !== 'ocr' || !['approved', 'superseded'].includes(revision.state) || !revision.finalizedAt
      || revision.approval?.schemaVersion !== 'web-import-ocr-review-confirmation-v1') stop('CHANGE_SHEET_OCR_RECEIPT_MISSING', `识别版 ${revisionId} 没有确认回执`)
    return revision.approval
  }
  const sealed = revision => ({ directory: path.join(filesRoot, revision.id), revision: Object.fromEntries(
    ['id', 'paperId', 'reviewKind', 'state', 'finalizedAt', 'bundleDigest', 'sourceDigest', 'candidateDigest', 'manifest'].map(key => [key, revision[key]])) })

  /** 题库里正在用的这一版，仅管理可见才接着做。最近一次发布记录不算数：卷被撤下以后，那条记录还写着已发布。 */
  function inUse(paperId) {
    const current = currentPublication(paperId)
    if (current?.visibility === 'public') return { returned: ['CHANGE_SHEET_PAPER_PUBLIC', '这份卷已公开，新版由 Owner 转正，不走这里'] }
    if (current && current.visibility !== 'staff') return { returned: ['CHANGE_SHEET_WITHDRAWN', '这份卷撤下了，不会因为一张改动单又放上线'] }
    const revisionId = current ? getStore().currentPublicationReceipts([current]).get(paperId)?.revisionId : null
    return revisionId ? { revisionId } : { returned: ['CHANGE_SHEET_NOT_PUBLISHED', '这份卷没有正在用的版本，或对不上是哪一版送审的'] }
  }

  /** 底稿是线上这一版。还有一版传好没发的不动它：按它备会把没发过的改动一起带上线，不按它备又会把它作废。 */
  function baseOf(status) {
    const { revisionId, returned } = inUse(status.paperId)
    if (returned) return { returned }
    const latest = getStore().getRevision(status.latestRevisionId)
    if (latest?.reviewKind !== 'candidate' || revisionId !== latest.id) return { returned: ['CHANGE_SHEET_UNPUBLISHED_REVISION', `有一版传好没发（${latest?.id}），先把它发掉或另备`] }
    return { base: latest }
  }

  /** 和手工排队同一道门：现在就看得出发不了的，不排。 */
  function admitted({ id: revisionId, bundleDigest }, { paperId, actor }) {
    // 备的这几分钟里卷可能被撤下或公开了：定稿了也不排。
    const refused = inUse(paperId).returned ?? refusedAtAdmission(getStore(), { paperId, revisionId, bundleDigest }, actor)
    if (!refused) return { outcome: 'ready', revisionId, bundleDigest }
    return { outcome: refused[0] === 'PUBLISH_QUEUE_REVISION_REPLACED' ? 'later' : 'returned', reasonCode: refused[0], reason: refused[1] }
  }

  async function install(manifest, bundle, actor) {
    const store = getStore(), blobStore = getBlobStore()
    const { revision, missingFiles } = await store.createRevisionUpload(manifest, { blobStore, actor })
    for (const name of missingFiles) {
      const upload = await store.beginFileUpload(revision.id, name)
      try {
        const keep = REUSABLE.test(upload.file.mediaType) ? blobStore?.adoptLocalFile : null
        const received = await receiveVerifiedUpload(createReadStream(path.join(bundle, name)), upload.destination, upload.file,
          { validateTemporaryFile: keep ? (temporary, expected) => keep(temporary, expected) : null })
        await whenReviewWritable(() => store.completeFileUpload(revision.id, name, received))
      } finally { upload.release() }
    }
    return revision.id
  }

  async function voidHalf(revisionId, reason, actor) {
    try { await whenReviewWritable(() => getStore().voidUpload(revisionId, reason, actor)) } catch (error) {
      // 定稿写到一半断的作废不了；它不是最新一版，留着不碍事，和平常上传断了一样。
      if (error.code !== 'IMPORT_REVIEW_UPLOAD_NOT_VOIDABLE') throw error
    }
  }

  async function build(sheet, { rows, mayStart }) {
    const store = getStore()
    const digest = sheet.sheetDigest, work = files.work(digest)
    rmSync(work, { recursive: true, force: true })
    const status = await store.agentPaperStatusAsync(sheet.paperId)
    if (sheet.bundleDigest) {
      // 上次做到装进库这一步断了：已经定稿就接着排，只登记了一半就作废重来。
      const earlier = status.revisions.filter(revision => revision.bundleDigest === sheet.bundleDigest && !revision.voidedUpload)
      const finished = earlier.find(revision => revision.finalizedAt && revision.id === status.latestRevisionId)
      if (finished) return admitted(finished, sheet)
      for (const revision of earlier.filter(({ state }) => state === 'uploading')) await voidHalf(revision.id, `改动单 ${digest} 备到一半断了，从头再备`, sheet.actor)
      rows.forgetBuilt(sheet.id)
    }
    const early = baseOf(status)
    if (early.returned) return refused(early)
    const first = pdfFollowsEnabled() && !mustPrint.has(digest) ? await turn(sheet, { rows, mayStart, pdf: 'later' }) : null
    if (first && !first.print) return first
    if (first) {
      mustPrint.set(digest, first.print)
      rmSync(work, { recursive: true, force: true })
      rows.forgetBuilt(sheet.id)
    }
    return turn(sheet, { rows, mayStart, pdf: 'now' })
  }

  /**
   * 等到内存、拿到锁，备一遍，放锁。PDF 后跟的一遍和一次发布用的内存差不多，按发布的门等；要出 PDF 的多得多，另有一道门。
   * 所以一遍里不许半路改成出 PDF：还回 { print: 原因 }，放了锁再按那道门等。
   */
  async function turn(sheet, { rows, mayStart, pdf }) {
    const store = getStore(), work = files.work(sheet.sheetDigest)
    const { release } = await waitForMemory({ config: pdf === 'now' ? changeSheetMemoryGateConfig() : promotionMemoryGateConfig(), heavy: 'change-sheet' })
    let end = null
    try {
      // 等内存可能等了几分钟：真动手前再问一遍。
      const reason = mayStart()
      if (!reason) end = begin()
      if (!end) return { outcome: 'later', reasonCode: 'SERVER_YIELDING', reason: reason ?? 'deploying' }
      // 等的时候别的发布可能插进来：底稿也在拿到锁以后才定。
      const { base, returned } = baseOf(await store.agentPaperStatusAsync(sheet.paperId))
      if (returned) return refused({ returned })
      const askedRow = sheet.askedRevisionId === base.id ? null : store.getRevision(sheet.askedRevisionId)
      const asked = askedRow?.paperId === base.paperId && askedRow.reviewKind === 'candidate' && existsSync(path.join(filesRoot, askedRow.id)) ? askedRow : null
      try { return await prepareAndInstall(sheet, { rows, base, asked, work, pdf }) } catch (error) {
        // 服务器核下来这份不能「正文先上」：单子没错，和 PDF 一起再备一遍。
        if (pdf === 'now' || !notTextFirst(error)) throw error
        return { print: error.message }
      }
    } finally { end?.(); release?.() }
  }

  async function prepareAndInstall(sheet, { rows, base, asked, work, pdf }) {
    const store = getStore(), digest = sheet.sheetDigest
    const { result, unspoken, peakMb } = await run({ work, tmp: files.tmp, base: sealed(base), asked: asked && sealed(asked), pdf, sheetFile: files.sheetFile(digest),
      attachmentsDirectory: existsSync(files.attachments(digest)) ? files.attachments(digest) : null, programs }, { ocrReceipt, onStep: step => rows.step(sheet.id, step) })
    const items = { applied: result.applied ?? [], returned: result.returned ?? [], pdfBehind: Boolean(result.pdfBehind),
      ...(mustPrint.has(digest) ? { pdfNow: mustPrint.get(digest) } : {}),
      ...Object.fromEntries(['notApart', 'seconds'].filter(key => result[key]).map(key => [key, result[key]])) }
    // 备卷程序自己出错时只写了原因，没写是哪张单：先报它的原因，别被下一句盖住。
    if (result.outcome === 'failed') stop(result.code ?? 'CHANGE_SHEET_BUILD_FAILED', result.reason ?? '备卷没成')
    if (result.paperId !== sheet.paperId || result.sheetSha256 !== digest) stop('CHANGE_SHEET_RESULT_INVALID', '备卷程序给的结果不是这张单的')
    if (result.outcome === 'returned') return { outcome: 'returned', reasonCode: result.code, reason: result.reason, items, peakMb }
    if (result.outcome === 'print' && pdf !== 'now') return { print: result.reason }
    if (result.outcome !== 'ready') stop(result.code ?? 'CHANGE_SHEET_BUILD_FAILED', result.reason ?? '备卷没成')
    if (unspoken.length) {
      return { outcome: 'returned', reasonCode: 'CHANGE_SHEET_UNSPOKEN_LEFT', items, peakMb,
        reason: `录音没有念的句子还在听力原文里：${unspoken.map(({ segmentId, en }) => `${segmentId}「${en}」`).join('、')}` }
    }
    const ready = path.join(work, 'out/ready')
    const manifest = JSON.parse(readFileSync(path.join(ready, 'manifest.json'), 'utf8'))
    // 登记和定稿都拿它和当时的最新版对：不写它，就没人拦住按旧底稿备的卷。
    if (manifest.paperId !== sheet.paperId || manifest.expectedBaseRevisionId !== base.id || manifest.bundleDigest !== result.ready?.bundleDigest) {
      stop('CHANGE_SHEET_RESULT_INVALID', '备好的卷没写对是按哪一版备的')
    }
    rows.built(sheet.id, { baseRevisionId: base.id, bundleDigest: manifest.bundleDigest, items, peakMb })
    const revisionId = await install(manifest, path.join(ready, 'bundle'), sheet.actor)
    rows.step(sheet.id, 'finalize')
    try { return admitted(await store.finalizeUploadedRevision(revisionId), sheet) } catch (error) {
      if (notTextFirst(error)) await voidHalf(revisionId, `正文不能先上（${error.message}），和 PDF 一起再备`, sheet.actor)
      throw error
    }
  }

  return {
    async build(sheet, context) {
      const started = now()
      let outcome
      try { outcome = await build(sheet, context) } catch (error) {
        const later = TRY_LATER.has(error.code) || error.retryable === true
        outcome = { outcome: later ? 'later' : 'fault', reasonCode: error.code ?? 'CHANGE_SHEET_BUILD_FAILED', reason: error.message, error }
      }
      return { ...outcome, buildMs: now() - started }
    },
    /** 这张单完了（备好、退回、没做成或撤下）：盘上的东西都不再要。 */
    clean(sheet) { mustPrint.delete(sheet.sheetDigest); files.remove(sheet.sheetDigest) },
    sweep: open => files.keepOnly(open.map(({ sheetDigest }) => sheetDigest)),
  }
}
