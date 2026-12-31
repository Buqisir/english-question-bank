// 一次发布里，同样的内容只整套核一遍（BUB-755）。
//
// 发一份卷，同一份封存内容会被 validateCanonicalPublicationBundle 整套核 16 遍：每换一个目录、
// 每换一个使用方都从头核。这里让第二遍起沿用第一遍的结论，条件是「第一遍读过的每一样东西，
// 这一次从盘上重新读出来，校验值都和第一遍相同」。要重读哪些，由第一遍实际读过什么决定，不另列
// 名单，所以以后核对里多读一样文件（录音、新的证据），这里会自动跟着重读。
//
// - 只认这次读到的字节算出来的校验值，不认文件里自己写的 digest。
// - 有一样对不上，就回到整套核对，由它给出原来的报错；没通过的核对不会被记住。
// - 只有发布进程的入口用 withPublicationReuse 打开；记录跟着那一次发布，跑完就清掉。
//   网站进程和别的调用没有打开，照旧每次整套核。
// - 沿用的结论会交给好几处共用，所以整个冻住，谁都改不了。
// - 应急开关：给网站服务设 EQB_PUBLICATION_REUSE=off，下一次发布起每遍都整套核。
import { AsyncLocalStorage } from 'node:async_hooks'
import { digestJson, sha256 } from '../../shared/paper-canonical/stable.mjs'

// 一次发布里会碰到的不同内容只有两三种；每一种都带着整份原卷，不能多留。
const MAX_ENTRIES = 3
const activeReuse = new AsyncLocalStorage()

export function publicationReuseEnabled(environment = process.env) {
  return environment.EQB_PUBLICATION_REUSE !== 'off'
}

/** 在 run 期间打开沿用；run 结束（成功或报错）后记录立刻清空，漏在外面的异步调用也用不到。 */
export async function withPublicationReuse(run, { onStats } = {}) {
  const reuse = { entries: [], full: 0, reused: 0, closed: false }
  try {
    return await activeReuse.run(reuse, run)
  } finally {
    reuse.closed = true
    reuse.entries.length = 0
    onStats?.({ full: reuse.full, reused: reuse.reused })
  }
}

// Validated results are immutable: callers share one object.
// An object that is already frozen is still walked, because its children may not be.
// Byte buffers stay unfrozen because typed arrays cannot be frozen.
export function deepFreezeInPlace(value, seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return value
  if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return value
  seen.add(value)
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (descriptor && 'value' in descriptor) deepFreezeInPlace(descriptor.value, seen)
  }
  if (value instanceof Map) {
    for (const [key, child] of value) {
      deepFreezeInPlace(key, seen)
      deepFreezeInPlace(child, seen)
    }
  } else if (value instanceof Set) {
    for (const child of value) deepFreezeInPlace(child, seen)
  }
  return Object.freeze(value)
}

// digestJson leaves such keys out, so a manifest that has one has no digest of its own.
function hasUndefined(value) {
  if (value === undefined) return true
  return Boolean(value) && typeof value === 'object' && Object.values(value).some(hasUndefined)
}

function sameReads(entry, readArtifact) {
  return entry.reads.every(({ args, digest }) => {
    const bytes = readArtifact(...args)
    return bytes instanceof Uint8Array && sha256(bytes) === digest
  })
}

/**
 * `validate` 是整套核对，结果只取决于清单、原卷字节和它通过 readArtifact 读到的字节。
 * 没有打开沿用时，等于直接调用它。
 */
export function validateWithPublicationReuse({ manifest, sourceAsset, readArtifact }, validate) {
  const reuse = activeReuse.getStore()
  if (!reuse || reuse.closed) return validate({ manifest, sourceAsset, readArtifact })
  let key = null
  try {
    if (sourceAsset instanceof Uint8Array && !hasUndefined(manifest)) key = `${digestJson(manifest)}\n${sha256(sourceAsset)}`
  } catch { /* 清单连校验值都算不出来，交给整套核对报错。 */ }
  const index = key === null ? -1 : reuse.entries.findIndex(entry => entry.key === key)
  if (index >= 0) {
    const [entry] = reuse.entries.splice(index, 1)
    if (sameReads(entry, readArtifact)) {
      reuse.entries.push(entry)
      reuse.reused += 1
      return { ...entry.result, manifest }
    }
  }
  const reads = []
  const { manifest: _manifest, ...result } = validate({ manifest, sourceAsset, readArtifact: (...args) => {
    // Recorded before the read: one that threw matches nothing later, so it is validated in full again.
    const read = { args, digest: null }
    reads.push(read)
    const bytes = readArtifact(...args)
    if (bytes instanceof Uint8Array) read.digest = sha256(bytes)
    return bytes
  } })
  reuse.full += 1
  if (key !== null) {
    reuse.entries.push({ key, reads, result: deepFreezeInPlace(result) })
    if (reuse.entries.length > MAX_ENTRIES) reuse.entries.shift()
  }
  return { ...result, manifest }
}
