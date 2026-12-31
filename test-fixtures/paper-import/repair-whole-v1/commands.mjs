// Runs the other repair commands (repair, mark-redo, lecture-redo, search-metadata-redo, repair-listening-transcript) as
// they are typed, on the sealed invented paper. The review site is a server on this machine that only hands the paper
// out, so a command that tries to upload fails. The PDFs are blank ones (freeze-stand-in.mjs).
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { PAPER_ID } from './fixture.mjs'
import { open } from './run.mjs'

const scripts = path.resolve(import.meta.dirname, '../../../scripts/import-pipeline')
const readJson = file => JSON.parse(readFileSync(file, 'utf8'))

/** Hands out one sealed paper at a time, as the review site does. */
async function reviewSite() {
  const site = { paper: null, refused: [], promotion: null, told: [], cut: '' }
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://site'), send = (status, body) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
    }
    const { sealedRevision: revision } = site.paper.read('signals/review-restore.json')
    if (request.method === 'GET' && url.pathname === `/api/import-agent-reviews/papers/${PAPER_ID}`) {
      return send(200, { latest: revision, revisions: [revision], files: revision.manifest.files, promotion: site.promotion })
    }
    const file = url.pathname === `/api/import-agent-reviews/revisions/${revision.id}/files` && revision.manifest.files.find(entry => entry.path === url.searchParams.get('path'))
    if (request.method === 'GET' && file) return response.end(readFileSync(path.join(site.paper.directory, file.path)))
    // What a command says about PDFs that follow later (BUB-766).
    if (request.method === 'POST' && url.pathname === `/api/import-agent-reviews/pdf-follow/${PAPER_ID}`) {
      return request.setEncoding('utf8').toArray().then(parts => {
        const said = JSON.parse(parts.join(''))
        if (site.cut === said.state) { site.cut = ''; return request.socket.destroy() }
        site.told.push(said); send(200, {})
      })
    }
    site.refused.push(`${request.method} ${request.url}`)
    return send(500, { error: `检查里的审卷站不收：${request.method} ${request.url}` })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return Object.assign(site, { origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve)) })
}

export async function commandDesk() {
  const root = mkdtempSync(path.join(tmpdir(), 'repair-commands-'))
  const site = await reviewSite()
  mkdirSync(path.join(root, 'home'))
  let desks = 0
  return {
    close: async () => { await site.close(); rmSync(root, { recursive: true, force: true }) },
    /**
     * One work folder on one sealed paper.
     * @param command the script, without `.mjs`
     * @param pages page counts other than the usual ones, { 'answerOnly.pdf': 3 }
     * @param spoils a file that is saved again in another form on the way, which no command may let through
     * @param outgrown an edition whose page breaks set by hand no longer fit
     * @param online whether the site says the sealed version is the one online
     * @param cut the state whose first telling the site hangs up on, as it does on a connection it had closed
     * @param issue what the import finds wrong with the changed paper
     */
    on(paper, command, { pages = {}, spoils = '', outgrown = '', issue = '', online = true, cut = '' } = {}) {
      const place = path.join(root, `desk-${desks += 1}`), work = path.join(place, 'work'), frozen = path.join(place, 'frozen.jsonl'), asked = path.join(place, 'asked.jsonl')
      mkdirSync(place)
      // Nothing of this machine's own settings: a command under check must not find a real site or its credentials.
      const env = { PATH: process.env.PATH, HOME: path.join(root, 'home'), TMPDIR: place, LANG: 'C.UTF-8', EQB_REVIEW_FILE_CACHE: 'off',
        NODE_OPTIONS: `--import=${pathToFileURL(path.join(import.meta.dirname, 'freeze-stand-in.mjs'))}`, EQB_REPAIR_WHOLE_FROZEN: frozen, EQB_REPAIR_WHOLE_PAGES: JSON.stringify(pages), EQB_REPAIR_WHOLE_SPOILS: spoils, EQB_REPAIR_WHOLE_OUTGROWN: outgrown, EQB_REPAIR_WHOLE_ASKED: asked, EQB_REPAIR_WHOLE_ISSUE: issue,
        QUESTION_BANK_IMPORT_OPS_ORIGIN: site.origin, QUESTION_BANK_IMPORT_OPS_AGENT_TOKEN: 'synthetic' }
      const run = args => new Promise(resolve => {
        const revisionId = paper.read('signals/review-restore.json').revisionId
        Object.assign(site, { paper, told: [], cut, promotion: { state: 'published', revisionId: online ? revisionId : `${revisionId}-older` } })
        execFile(process.execPath, [path.join(scripts, `${command}.mjs`), ...args], { env, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => resolve({ status: error ? error.code : 0, stdout, stderr }))
      })
      return { work,
        /** Writes a file beside the work folder and returns its path. */
        file(name, value) { const file = path.join(place, name); writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); return file },
        /** What the command declared to the shared finish, and which checks of its own it called: { finishRepair, sameContent, … }. */
        asked: () => Object.fromEntries(readFileSync(asked, 'utf8').trim().split('\n').map(line => JSON.parse(line))),
        /** The command must end well. */
        async run(...args) {
          const ran = await run(args)
          if (ran.status !== 0) throw new Error(`${command} ${args[0]} 退出 ${ran.status}：${ran.stderr || ran.stdout}`)
          return ran
        },
        /** The command must refuse, leave nothing to upload, and say why. */
        async refused(...args) {
          const { status, stderr } = await run(args)
          if (status === 0) throw new Error(`${command} ${args[0]} 应该停下，却通过了`)
          if (['ready', 'manifest.json'].some(name => existsSync(path.join(work, name)))) throw new Error('停下以后还留着待上传的卷')
          return stderr
        },
        /** The states the last run gave the site for PDFs that follow later. */
        told: () => site.told,
        /** What the command left to upload: `ready/` of the work folder, or the folder itself. */
        left(ready = path.join(work, 'ready')) {
          const bundle = path.join(ready, 'bundle'), manifest = readJson(path.join(ready, 'manifest.json'))
          const [before, after] = [paper.read('signals/review-restore.json').sealedRevision.manifest, manifest].map(({ files }) => new Map(files.map(file => [file.path, file.sha256])))
          return { manifest, /** The files, other than the PDFs, that the upload would change. */
            changed: [...new Set([...before.keys(), ...after.keys()])].filter(file => before.get(file) !== after.get(file) && !file.startsWith('products/')).sort(), after: open(bundle), receipt: name => readJson(path.join(ready, name)),
            /** How PDFs were made: the arguments after the folder, for each time. */
            frozen: (existsSync(frozen) ? readFileSync(frozen, 'utf8').trim().split('\n').map(line => JSON.parse(line).slice(2)) : []), refused: site.refused }
        },
      }
    },
  }
}
