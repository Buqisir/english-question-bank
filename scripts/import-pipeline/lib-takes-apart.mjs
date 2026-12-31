// Before a paper is uploaded: can it be kept by question group (scripts/loose-leaf) and put back byte for byte?
// The website keeps a paper it cannot take apart whole, so nothing would say so there; a new paper stops here (BUB-759).
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { LOOSE_LEAF_PROGRAM } from '../loose-leaf/bind.mjs'
import { splitPaper } from '../loose-leaf/split.mjs'
import { ObjectStore } from '../loose-leaf/store.mjs'
import { repairsOnlineVersion } from './lib-listening-lecture-review.mjs'

export const TAKES_APART_FILE = 'takes-apart.json'
export const CANNOT_TAKE_APART = '不能按题组拆开存'

const readJson = file => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null
/** The last result for this paper, or null. It holds for one bundle under one version of the table and the program. */
export const readTakesApart = fast => readJson(path.join(fast, TAKES_APART_FILE))

function tryIt(directory, manifest) {
  const work = mkdtempSync(path.join(tmpdir(), 'eqb-takes-apart-'))
  try {
    // The working folder also holds files that are not uploaded.
    const dir = path.join(work, 'bundle')
    for (const { path: file } of manifest.files) cpSync(path.join(directory, file), path.join(dir, file))
    const { catalog } = splitPaper({ dir, manifest, objects: new ObjectStore(path.join(work, 'objects')) })
    return { ok: true, pages: catalog.pages.length }
  } catch (error) {
    return { ok: false, unregistered: error.unregistered === true, reason: error.message }
  } finally { rmSync(work, { recursive: true, force: true }) }
}

/**
 * Takes the paper apart and puts it back, unless this very bundle already went through.
 * @param online this repairs a version already online: the done sheet does not call the repair unfinished for it
 */
function takesApart({ directory, manifest, fast, online }) {
  const { bundleDigest } = manifest
  const last = readTakesApart(fast)
  if (last?.ok && last.bundleDigest === bundleDigest && last.program === LOOSE_LEAF_PROGRAM) return last
  const result = { bundleDigest, program: LOOSE_LEAF_PROGRAM, checkedAt: new Date().toISOString(), online, ...tryIt(directory, manifest) }
  mkdirSync(fast, { recursive: true })
  writeFileSync(path.join(fast, TAKES_APART_FILE), `${JSON.stringify(result, null, 2)}\n`)
  return result
}

export const takesApartText = ({ reason, unregistered }) => `这份卷${CANNOT_TAKE_APART}：${reason}\n${unregistered
  ? '多半是新字段、新文件：在本机检出的 scripts/loose-leaf/ownership-table.mjs 按同类的写法登记它归谁，重跑这条命令（不用重做 PDF）；通过就照常送审，再把这一行交给「把试卷改成按题组存」线程收进 main。'
  : '这不是少登记一个字段，不要改登记绕过去：停下，把上面这句和卷名交给「把试卷改成按题组存」线程。'}`

/** Stops the upload of a new paper that cannot be taken apart. A version already online may be one of the few that cannot be: repairing it does not wait for that. */
export function assertTakesApart({ directory, manifest, paperDir, fast }, warn = console.error) {
  const online = repairsOnlineVersion({ paperDir, state: readJson(path.join(fast, 'state.json')) ?? {} })
  const result = takesApart({ directory, manifest, fast, online })
  if (result.ok) return
  if (!online) throw new Error(takesApartText(result))
  warn(`⚠ ${takesApartText(result)}\n这是在改已上线的版本，不拦。`)
}
