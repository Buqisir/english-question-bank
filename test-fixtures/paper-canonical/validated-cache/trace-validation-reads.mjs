// BUB-504: runs full canonical validations in a fresh process with every file
// read recorded from before the validation modules load, and prints the reads.
// validatedConsumptionCache.test.mjs asserts each read outside the version
// directory belongs to the validator identity's file set.
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'

const [assetsDir, jobsJson] = process.argv.slice(2)
const reads = new Set()
const record = (kind, target) => {
  if (typeof target === 'string' || target instanceof URL) reads.add(`${kind}\0${path.resolve(target instanceof URL ? target.pathname : target)}`)
}
for (const name of ['readFileSync', 'openSync', 'readdirSync', 'createReadStream', 'readFile', 'open', 'readdir']) {
  const original = fs[name]
  fs[name] = function traced(target, ...rest) {
    record(name.startsWith('readdir') ? 'dir' : 'file', target)
    return original.call(this, target, ...rest)
  }
}
for (const name of ['readFile', 'open', 'readdir']) {
  const original = fs.promises[name]
  fs.promises[name] = function traced(target, ...rest) {
    record(name === 'readdir' ? 'dir' : 'file', target)
    return original.call(this, target, ...rest)
  }
}
syncBuiltinESMExports()

const { createCapturingValidationCache, createFileSystemCanonicalPublicationStore, loadPaperForConsumptionSync } = await import('../../../server/paper-canonical/publication.mjs')
const dispositions = []
for (const { request, refs } of JSON.parse(jobsJson)) {
  const store = { ...createFileSystemCanonicalPublicationStore({ rootDir: assetsDir, db: null }), readPublishedRefs: () => refs }
  const result = loadPaperForConsumptionSync(request, store, () => {}, createCapturingValidationCache())
  dispositions.push(result.disposition)
}
process.stdout.write(JSON.stringify({ dispositions, reads: [...reads].map(entry => entry.split('\0')) }))
