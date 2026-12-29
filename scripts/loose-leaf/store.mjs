// Pages and kept files by sha256: the same content is stored once, whatever paper or revision it came from.
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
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
    if (!existsSync(file)) {
      mkdirSync(path.dirname(file), { recursive: true })
      const partial = `${file}.${process.pid}.partial`
      writeFileSync(partial, bytes)
      try { linkSync(partial, file) } catch (error) { if (error.code !== 'EEXIST') renameSync(partial, file) } finally { rmSync(partial, { force: true }) }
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
