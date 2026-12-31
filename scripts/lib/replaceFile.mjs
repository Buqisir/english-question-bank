// BUB-527: versions of a paper share identical files on disk (hard links), so a write in place
// would change every version that holds the file. These write a new file and rename it over the
// old name; the other versions keep theirs.
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export function replaceFileSync(file, content) {
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, content, { flag: 'wx' })
    renameSync(temporary, file)
  } finally { rmSync(temporary, { force: true }) }
}

/** Copies every file of `source` into `destination`; files only in `destination` stay. */
export function replaceTreeSync(source, destination) {
  mkdirSync(destination, { recursive: true })
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const [from, to] = [path.join(source, entry.name), path.join(destination, entry.name)]
    if (entry.isDirectory()) replaceTreeSync(from, to)
    else if (entry.isFile()) replaceFileSync(to, readFileSync(from))
    else throw new Error(`Not a regular file: ${from}`)
  }
}
