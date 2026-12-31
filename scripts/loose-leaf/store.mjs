// Pages and kept files by sha256: the same content is stored once, whatever paper or revision it came from.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { sha256 } from '../../shared/paper-canonical/stable.mjs'
import { refuse } from './pages.mjs'

export class ObjectStore {
  constructor(directory) {
    this.directory = directory
    mkdirSync(directory, { recursive: true })
  }

  file(digest) {
    const [, hex] = /^sha256:([0-9a-f]{64})$/u.exec(digest ?? '') ?? refuse(`页的校验值写法不对 ${digest}`)
    return path.join(this.directory, hex.slice(0, 2), hex)
  }

  put(bytes) {
    const digest = sha256(bytes)
    const file = this.file(digest)
    // A file that is there but broken is written again; its name proves nothing.
    if (!existsSync(file) || !readFileSync(file).equals(bytes)) {
      mkdirSync(path.dirname(file), { recursive: true })
      const partial = `${file}.${process.pid}.partial`
      writeFileSync(partial, bytes)
      renameSync(partial, file)
    }
    return { sha256: digest, byteLength: bytes.length }
  }

  /** Bytes are checked every time they are read; a name proves nothing. */
  get({ sha256: digest, byteLength }, what) {
    const file = this.file(digest)
    if (!existsSync(file)) refuse(`缺 ${what}`)
    const bytes = readFileSync(file)
    if (bytes.length !== byteLength || sha256(bytes) !== digest) refuse(`${what} 的内容坏了`)
    return bytes
  }
}

/** The same pages where the server keeps them, among its published blobs. Reading only: they are put there by the blob store itself. */
export class PublishedPages extends ObjectStore {
  file(digest) { return path.join(this.directory, 'eqb-blobs/v1/sha256', path.basename(super.file(digest))) }

  put() { refuse('比对的时候不写页') }
}
