// The new three PDFs of one paper (BUB-524): waiting for the server's one build slot, and what the import
// does with the pack it has just built (BUB-553). The callers bring the network; this file decides.
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { PACK_CHECK_FILE } from '../paper-walk/block-pdf.mjs'

export const PACK_BUSY = 'PDF_UPGRADE_PACK_BUSY'
export const PACK_MEMORY_BUSY = 'PDF_UPGRADE_PACK_MEMORY_BUSY'
/** Exit codes of pdf-upgrade-pack.mjs, for the flow that runs it. */
export const PACK_EXIT = Object.freeze({ busy: 75, lost: 76, none: 77, moved: 78 })
export const isPackBusy = (response, body) => (response.status === 409 && body?.code === PACK_BUSY) || (response.status === 503 && body?.code === PACK_MEMORY_BUSY)

/**
 * Both refusals come before the server starts anything, so sending again is safe: another build in hand
 * (409, every 20 s, 10 min in all: a build is stopped at 10 min) and short memory (503, 3 tries, BUB-542).
 * Any other answer, other 409s included, is returned as it came.
 */
export async function postPack(send, { busyMs = 10 * 60_000, everyMs = 20_000, memoryTries = 3, now = () => Date.now(),
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), log = line => console.error(line) } = {}) {
  const started = now()
  let told = false
  for (let memory = 1; ;) {
    const response = await send()
    const body = await response.json().catch(() => null)
    if (!isPackBusy(response, body)) return { response, body }
    if (body.code === PACK_BUSY) {
      if (now() - started + everyMs > busyMs) return { response, body }
      if (!told) log(`服务器正在出另一份卷的新三款 PDF，每 ${everyMs / 1000} 秒再试，最多等 ${Math.round(busyMs / 60_000)} 分钟`)
      told = true
      await sleep(everyMs)
    } else {
      if (memory >= memoryTries) return { response, body }
      memory += 1
      log(`服务器内存紧张，60 秒后再试（第 ${memory}/${memoryTries} 次）`)
      await sleep(60_000)
    }
  }
}

const reason = error => String(error?.message ?? error).trim().split('\n').slice(-3).join('\n')

/** A pack this flow built and judged is not built or judged again by itself: the same paper gives the same
 * pages, and a new build would put a held pack back in front of readers. */
export const packSettled = (record, revisionId) => record?.revisionId === revisionId && (record.ok === true || record.held !== undefined)

/** This flow built this version's pack and it still needs judging: the check never came (the machine went away),
 * or the pack could not be taken down and may be in front of readers. */
export const packUnjudged = (record, revisionId) => record?.revisionId === revisionId && (record.pending === true || record.held === false)

// `held` says the readers are back on the old PDFs.
async function takeDown({ dir, disable, problems, record }) {
  try {
    const { pack } = await disable()
    // The done sheet reads why from here; a check that ran has written its own.
    if (record && pack?.manifestFile?.sha256) {
      mkdirSync(dir, { recursive: true })
      writeFileSync(path.join(dir, PACK_CHECK_FILE), `${JSON.stringify({ packSha256: pack.manifestFile.sha256, checkedAt: new Date().toISOString(), problems, warnings: [] }, null, 2)}\n`)
    }
    return { ok: false, held: true, problems, warning: problems.join('；') }
  } catch (error) {
    // Nothing of this version is there for readers to see.
    if ([PACK_EXIT.none, PACK_EXIT.moved].includes(error?.exitCode)) return { ok: false, warning: `${problems.join('；')}；${reason(error)}` }
    return { ok: false, held: false, problems, warning: `${problems.join('；')}；停用也没成功，读者现在可能看得到这份包：${reason(error)}` }
  }
}

/**
 * A pack is active from the moment it is built, so one that fails its check, or whose check did not run,
 * is taken down at once. `disable` must touch only the version that was built.
 * @param {{ dir: string, check: () => Promise<{ status: string, reason: string, problems: string[], warnings: string[] }>,
 *   disable: () => Promise<{ pack?: { manifestFile?: { sha256: string } } }> }} input
 * @returns {Promise<{ ok: boolean, held?: boolean, warning?: string, problems?: string[], warnings?: string[] }>}
 */
export async function checkIssuedPack({ dir, check, disable }) {
  let found
  try { found = await check() } catch (error) {
    return takeDown({ dir, disable, record: true, problems: [`核查没跑成：${reason(error)}`] })
  }
  if (found.status !== 'ran') return { ok: false, warning: found.reason }
  return found.problems.length ? takeDown({ dir, disable, problems: found.problems }) : { ok: true, warnings: found.warnings }
}

/**
 * Build, then check. A refused build leaves nothing to take down. A broken connection does not say: the
 * server may finish and put the pack up later, so it is taken down (that waits for the build in hand).
 */
export async function issuePack({ build, ...rest }) {
  try { await build() } catch (error) {
    if (error?.exitCode !== PACK_EXIT.lost) return { ok: false, warning: reason(error) }
    return takeDown({ ...rest, record: true, problems: [`出包时和服务器断了，没核查：${reason(error)}`] })
  }
  return checkIssuedPack(rest)
}
