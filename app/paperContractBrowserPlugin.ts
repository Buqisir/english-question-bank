import { execFileSync } from 'node:child_process'
import path from 'node:path'
import type { Plugin } from 'vite'

const DATA = 'virtual:eqb-paper-contracts'
const DATA_ID = '\0' + DATA

export function paperContractBrowserPlugin(appDir: string): Plugin {
  const shared = path.resolve(appDir, '../shared/paper-canonical')
  const browserEntries = new Map([
    [path.join(shared, 'authority.mjs'), path.join(shared, 'authority.browser.mjs')],
    [path.join(shared, 'consumers.mjs'), path.join(shared, 'consumers.browser.mjs')],
    [path.join(shared, 'visibleStructureProfiles.mjs'), path.join(shared, 'visibleStructureProfiles.browser.mjs')],
  ])
  let checkedData: string | undefined
  return {
    name: 'eqb-paper-contract-browser',
    enforce: 'pre',
    buildStart() {
      checkedData = undefined
      // Every build (including programmatic vite.build) rereads every registered
      // contract in a clean Node module graph. Failed builds have no table to load.
      checkedData = execFileSync(process.execPath, [path.join(appDir, 'projectPaperContracts.mjs')], {
        encoding: 'utf8',
        maxBuffer: 1024 * 1024,
      })
    },
    resolveId(source, importer, options) {
      if (options.ssr) return
      if (source === DATA) return DATA_ID
      if (path.isAbsolute(source)) return browserEntries.get(source)
      if (!importer || !source.startsWith('.')) return
      return browserEntries.get(path.resolve(path.dirname(importer), source))
    },
    load(id) {
      if (id !== DATA_ID) return
      if (!checkedData) throw new Error('Browser paper contracts have not passed build validation')
      return 'export default ' + checkedData
    },
  }
}
