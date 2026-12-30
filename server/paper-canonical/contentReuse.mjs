// 备一份卷、定稿一份卷时，完全相同的内容只算一遍（BUB-768、BUB-767）。
//
// 套一张改动单，同一段录音、同一份原卷 PDF、同一张答案图会被从头算三十多遍。这里让第二遍起沿用第一遍的结论，
// 条件是「这一次的全部输入和那一次完全相同」。和 publicationReuse.mjs 是同一套规矩：
//
// - 只有备卷进程和定稿进程的入口用 withContentReuse 打开；跑完或报错都立刻清空。网站和别的命令没有打开，照旧每次都算。
// - 结论只留在这个进程的内存里，不写盘，也不传给别的进程：备卷、定稿、发布各自从盘上完整算一遍。
// - 没通过的（抛错的）不记，下一次照样从头算，由原来的代码给出原来的报错。
// - 共用的结论整个冻住；字节数组冻不了，所以交出去的是副本，或在沿用前重新核一遍它们的校验值。
// - 应急开关：设 EQB_CONTENT_REUSE=off，每一遍都从头算。
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { sha256, useDigestReuse } from '../../shared/paper-canonical/stable.mjs'
import { deepFreezeInPlace } from './publicationReuse.mjs'

// 算校验值沿用时，拿来比的是自己留的副本。副本合计有上限，超出就丢掉最久没用的，只会多算，不会算错。
// 特别大的文件（几十 MB 的原始录音、早年的听力规则证据）不留副本，一段一段读着算，免得内存涨上去。
const MAX_KEPT_BYTES = 64 * 1024 * 1024
const MAX_COPY_BYTES = 16 * 1024 * 1024
const activeReuse = new AsyncLocalStorage()
const current = () => { const reuse = activeReuse.getStore(); return reuse && !reuse.closed ? reuse : null }

export function contentReuseEnabled(environment = process.env) {
  return environment.EQB_CONTENT_REUSE !== 'off'
}

/** 在 run 期间打开沿用。`onStats` 收到每一类各算了几遍、沿用了几遍。 */
export async function withContentReuse(run, { onStats } = {}) {
  const reuse = { digests: new Map(), digestBytes: 0, copies: new Map(), results: new Map(), stats: {}, closed: false }
  useDigestReuse(digestOfSameBytes)
  try {
    return await activeReuse.run(reuse, run)
  } finally {
    reuse.closed = true
    for (const copy of reuse.digests.values()) giveBack(copy)
    reuse.digests.clear()
    reuse.copies.clear()
    reuse.results.clear()
    onStats?.(reuse.stats)
  }
}

function count(reuse, kind, what) {
  reuse.stats[kind] ??= { made: 0, reused: 0 }
  reuse.stats[kind][what] += 1
}

// stable.mjs 的 sha256 遇到大块字节时来问。传进来的那块内存可能在两次之间被就地改过，所以只和自己的副本逐字节比，不认是不是同一个对象。
function digestOfSameBytes(bytes, compute) {
  const reuse = current()
  if (!reuse) return compute(bytes)
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  for (const [digest, copy] of reuse.digests) {
    if (copy.length !== view.length || !copy.equals(view)) continue
    reuse.digests.delete(digest)
    reuse.digests.set(digest, copy)
    count(reuse, 'sha256', 'reused')
    return digest
  }
  if (view.length > MAX_COPY_BYTES) return compute(bytes)
  return keepDigest(reuse, Buffer.from(view), compute)
}

// 自己留的副本不再用时，内存当场还回去，不等垃圾回收：定稿的内存峰值就在沿用结束之后（BUB-767）。
// 只在它独占一块内存时这么做；很小的 Buffer 和别人合住一块。
function giveBack(copy) {
  if (copy.byteLength === copy.buffer.byteLength) copy.buffer.transfer(0)
}

/** 把算校验值用的副本先还回去，结论照留：等别的程序出 PDF 的那几十秒里用不着（BUB-767）。之后再遇到，从头算。 */
export function giveBackCopies() {
  const reuse = current()
  if (!reuse) return
  for (const copy of reuse.digests.values()) giveBack(copy)
  reuse.digests.clear()
  reuse.digestBytes = 0
}

// `copy` 只有这里拿着，别处改不到它。
function keepDigest(reuse, copy, compute) {
  const digest = compute(copy)
  count(reuse, 'sha256', 'made')
  reuse.digests.set(digest, copy)
  reuse.digestBytes += copy.length
  for (const [oldest, kept] of reuse.digests) {
    if (reuse.digestBytes <= MAX_KEPT_BYTES) break
    reuse.digests.delete(oldest)
    reuse.digestBytes -= kept.length
    giveBack(kept)
  }
  return digest
}

const PIECE = 1024 * 1024
/** 一个文件的 { sha256, byteLength }。大文件一段一段读出来，和留着的副本比，或直接算，不用整份装进内存。 */
export function fileIdentity(file) {
  const reuse = current()
  const size = reuse ? statSync(file).size : 0
  if (size <= PIECE) {
    const bytes = readFileSync(file)
    return { sha256: sha256(bytes), byteLength: bytes.length }
  }
  const hash = size > MAX_COPY_BYTES ? createHash('sha256') : null
  let same = hash ? [] : [...reuse.digests].filter(([, copy]) => copy.length === size)
  if (hash || same.length) {
    const byteLength = readPieces(file, (piece, at) => {
      hash?.update(piece)
      same = same.filter(([, copy]) => copy.compare(piece, 0, piece.length, at, at + piece.length) === 0)
      return hash || same.length
    })
    if (hash) return { sha256: `sha256:${hash.digest('hex')}`, byteLength }
    if (same.length && byteLength === size) {
      const [digest, copy] = same[0]
      reuse.digests.delete(digest)
      reuse.digests.set(digest, copy)
      count(reuse, 'sha256', 'reused')
      return { sha256: digest, byteLength }
    }
  }
  const bytes = readFileSync(file)
  return { sha256: keepDigest(reuse, bytes, freshDigest), byteLength: bytes.length }
}

const freshDigest = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`

function readPieces(file, take) {
  const buffer = Buffer.allocUnsafe(PIECE), handle = openSync(file, 'r')
  let at = 0
  try {
    for (let read; (read = readSync(handle, buffer, 0, PIECE, at)) > 0; at += read) {
      if (!take(buffer.subarray(0, read), at)) break
    }
  } finally { closeSync(handle) }
  return at
}

export const contentReuseActive = () => Boolean(current())

/**
 * 一份 `bytes` 的副本。打开沿用时，内容相同的大块只存一份，几个结论合用；交出去之前先和这次的内容逐字节比。
 * 它和算校验值用的副本是两份，谁把它改了，下一次比对就会发现，另存一份新的。
 */
export function copyOfBytes(bytes) {
  const reuse = bytes.byteLength > 65536 ? current() : null
  if (!reuse) return new Uint8Array(bytes)
  const digest = sha256(bytes)
  const shared = reuse.copies.get(digest)?.deref()
  if (shared && Buffer.compare(shared, bytes) === 0) return shared
  const copy = new Uint8Array(bytes)
  reuse.copies.set(digest, new WeakRef(copy))
  return copy
}

// JSON.stringify 会悄悄丢掉或改写的东西，不能写进键里。
function plain(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return Object.keys(value).length === value.length && value.every(plain)
  if (typeof value !== 'object') return false
  const prototype = Object.getPrototypeOf(value)
  return (prototype === Object.prototype || prototype === null) && typeof value.toJSON !== 'function' && Object.values(value).every(plain)
}

/** 把输入写成键：`data` 是普通数据，`bytes` 是字节数组（没有就写 null）。有认不出的就返回 null，不沿用。 */
export function contentKey(data, bytes = []) {
  if (!plain(data) || bytes.some(item => item !== null && !(item instanceof Uint8Array))) return null
  return sha256(JSON.stringify([data, bytes.map(item => item && sha256(item))]))
}

// 冻不了的字节数组：记下各自在哪、校验值是多少，沿用之前再算一遍。
function looseBytes(value, seen = new Set(), found = []) {
  if (!value || typeof value !== 'object' || seen.has(value)) return found
  seen.add(value)
  if (ArrayBuffer.isView(value)) { found.push([value, sha256(new Uint8Array(value.buffer, value.byteOffset, value.byteLength))]); return found }
  const children = value instanceof Map ? [...value.keys(), ...value.values()] : value instanceof Set ? [...value] : []
  for (const child of [...children, ...Object.values(value)]) looseBytes(child, seen, found)
  return found
}

// 给自己会核输入的缓存用（nck1MaterializationAdapter 的源稿）：同一套规矩管它活多久，只留最近一份。
class RecentMap extends Map {
  set(key, value) {
    this.delete(key)
    super.set(key, deepFreezeInPlace(value))
    if (this.size > 1) this.delete(this.keys().next().value)
    return this
  }
}
export function reusedMap(kind) {
  const reuse = current()
  if (!reuse) return null
  if (!reuse.results.has(kind)) reuse.results.set(kind, new RecentMap())
  return reuse.results.get(kind)
}

/**
 * `compute` 的结果只能取决于 `key` 里写全的东西。没有打开沿用时等于直接调用它。
 * `key` 是函数，返回 null 表示输入里有认不出的东西，这一次不沿用。`keep` 是这一类最多留几份。
 * `passed` 说这个结论算不算通过，没通过的不记。
 * `copied` 写明调用的地方只把字节数组的副本交出去，沿用前就不用再核。
 */
export function reuseByContent(kind, key, compute, { keep = 32, copied = false, passed = () => true } = {}) {
  const reuse = current()
  const name = reuse ? key() : null
  if (name === null) return compute()
  if (!reuse.results.has(kind)) reuse.results.set(kind, new Map())
  const entries = reuse.results.get(kind)
  const kept = entries.get(name)
  entries.delete(name)
  if (kept && kept.loose.every(([bytes, digest]) => sha256(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)) === digest)) {
    entries.set(name, kept)
    kept.uses += 1
    count(reuse, kind, 'reused')
    return kept.value
  }
  const computed = compute()
  count(reuse, kind, 'made')
  if (!passed(computed)) return computed
  const value = deepFreezeInPlace(computed)
  entries.set(name, { value, uses: 0, loose: copied ? [] : looseBytes(value) })
  if (entries.size > keep) {
    // 沿用过的先留着：底稿后面还要用好几次，改到一半的那几版多半不会再来。
    const spare = [...entries].slice(0, -1).reduce((least, entry) => entry[1].uses < least[1].uses ? entry : least)
    entries.delete(spare[0])
  }
  return value
}
