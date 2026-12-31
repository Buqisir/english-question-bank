// The Review website on this machine, answering in the process of the check. The review store and its routes are the
// production ones; publishing and what readers see afterwards are written out here, one entry for each address.
import './site-programs.mjs'
import '../../../scripts/lib/reviewTestLockRoot.mjs'
import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { createImportReviewRoutes } from '../../../server/import-review/importReviewRoutes.mjs'
import { createImportReviewStore } from '../../../server/import-review/importReviewStore.mjs'
import { readJsonRouteBody, runRoutes } from '../../../server/router/index.mjs'

export const TOKEN = 'synthetic-agent-token'
const ACCOUNTS = { 'droid-import': { accountKind: 'import_agent', role: 'user' }, 'agent-cloud': { accountKind: 'user', role: 'owner' }, localqa: { accountKind: 'user', role: 'owner' } }
const LOGIN = '<!doctype html><input autocomplete="username"><input autocomplete="current-password">'
const PAPER = `<!doctype html><main>${'<p>One line of the paper as the browser shows it.</p>'.repeat(60)}</main>`
const sendJson = (response, status, value) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))

/**
 * @param token what the local Review lets the import in with; the public site has accounts instead
 * @param answer the addresses this check answers itself: (request, url, body) → [status, value] or null
 */
export async function openSite({ directory, token = null, password = null, promotionService, port = 0, answer = async () => null }) {
  mkdirSync(directory, { recursive: true })
  const store = createImportReviewStore({ dbPath: path.join(directory, 'review.sqlite'), filesRoot: path.join(directory, 'files'), rendererBuildId: 'import-whole-check' })
  const routes = createImportReviewRoutes({ getStore: () => store, agentToken: token, getBlobStore: () => null, promotionService })
  const requests = []
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    requests.push(`${request.method} ${url.pathname}${url.search}`)
    const username = /eqb_session=([\w-]+)/u.exec(request.headers.cookie)?.[1]
    const session = username ? { username, ...ACCOUNTS[username] } : null
    try {
      if (url.pathname === '/api/auth/login') {
        const body = await readJsonRouteBody(request)
        const account = ACCOUNTS[body.username]
        if (!account || (password && password(body.username) !== body.password)) return sendJson(response, 401, { error: 'invalid_credentials' })
        response.setHeader('set-cookie', `eqb_session=${body.username}; Path=/; HttpOnly`)
        return sendJson(response, 200, { user: { username: body.username, ...account } })
      }
      const own = await answer({ request, url, session })
      if (own) return Buffer.isBuffer(own[1]) ? response.writeHead(own[0]).end(own[1]) : sendJson(response, ...own)
      if (url.pathname === '/') return response.writeHead(200, { 'content-type': 'text/html' }).end(session ? PAPER : LOGIN)
      const context = { readJsonBody: readJsonRouteBody, sendJson, session }
      if (!await runRoutes(routes, { request, response, url, context }) && !response.headersSent) sendJson(response, 404, { error: 'not_in_this_check', path: url.pathname })
    } catch (error) {
      if (!response.headersSent) sendJson(response, error.status ?? 500, { error: error.code ?? 'error', message: error.message })
      if (!error.status) requests.push(`! ${error.stack}`)
    }
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return { origin: `http://127.0.0.1:${server.address().port}`, store, requests, files: revisionId => path.join(directory, 'files', revisionId),
    close: async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); store.close?.() } }
}
