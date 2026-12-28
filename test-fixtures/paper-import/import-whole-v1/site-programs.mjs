// First import of site.mjs: the Review store starts programs of its own (sealing and reading a revision). They load
// compiled code and pages already drawn, like the programs of the import.
import { mkdtempSync, rmSync } from 'node:fs'
import { enableCompileCache } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const folder = mkdtempSync(path.join(os.tmpdir(), 'eqb-import-whole-site-'))
process.env.EQB_IMPORT_WHOLE_PAGES = path.join(folder, 'pages')
process.env.NODE_COMPILE_CACHE = path.join(folder, 'compiled')
process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --import ${pathToFileURL(path.join(import.meta.dirname, 'pages.mjs')).href}`
enableCompileCache(process.env.NODE_COMPILE_CACHE)
process.on('exit', () => rmSync(folder, { recursive: true, force: true }))
// The store reports every upload as a line of JSON for the server's log.
for (const name of ['log', 'info', 'warn', 'error']) {
  const write = console[name]
  console[name] = (...args) => { if (!String(args[0]).startsWith('{"event"')) write(...args) }
}
await import('./pages.mjs')
