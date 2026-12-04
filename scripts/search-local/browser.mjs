import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { accessSync, constants, createReadStream, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const browserPath = process.argv[2]
assert(browserPath, 'Usage: node scripts/search-local/browser.mjs /absolute/path/to/existing/chromium')
accessSync(browserPath, constants.X_OK)
const project = fileURLToPath(new URL('../..', import.meta.url))
const html = `<!doctype html><meta charset="utf-8"><script type="importmap">
{"imports":{"minisearch":"/scripts/search-local/node_modules/minisearch/dist/es/index.js"}}
</script><title>Offline search measurement</title>`
const modules = new Set([
  '/scripts/search-local/evaluate.mjs', '/scripts/search-local/parseEvidence.mjs', '/scripts/search-local/node_modules/minisearch/dist/es/index.js',
  '/test-fixtures/search-local/golden-draft.json', '/test-fixtures/search-local/corpus.mjs',
  '/shared/search/query.mjs', '/shared/search/documentSearch.mjs', '/shared/search/teachingFacetLabels.mjs',
  '/shared/topics/topicTaxonomy.mjs',
])
const server = createServer((request, response) => {
  const route = request.url
  const headers = {
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-embedder-policy': 'require-corp',
    'cache-control': 'no-store',
  }
  if (route === '/') {
    response.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8' })
    response.end(html)
  } else if (modules.has(route)) {
    response.writeHead(200, { ...headers, 'content-type': route.endsWith('.json') ? 'application/json' : 'text/javascript' })
    createReadStream(join(project, route)).pipe(response)
  } else {
    response.writeHead(404)
    response.end()
  }
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = `http://127.0.0.1:${server.address().port}`
const profile = mkdtempSync(join(tmpdir(), 'eqb-bub324-chromium-'))
const chrome = spawn(browserPath, [
  '--headless=new', '--no-first-run', '--disable-background-networking', '--remote-debugging-port=0',
  `--user-data-dir=${profile}`, origin,
], { stdio: 'ignore' })
let socket
try {
  let startupError
  chrome.once('error', (error) => { startupError = error })
  let endpoint
  const endpointFile = join(profile, 'DevToolsActivePort')
  const deadline = Date.now() + 8000
  while (!endpoint && Date.now() < deadline) {
    if (startupError) throw startupError
    if (chrome.exitCode !== null || chrome.signalCode !== null) throw new Error('Chromium exited during startup')
    try {
      const [portLine] = readFileSync(endpointFile, 'utf8').split('\n')
      if (/^\d+$/u.test(portLine)) endpoint = `http://127.0.0.1:${portLine}`
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    if (!endpoint) await sleep(30)
  }
  assert(endpoint, 'Chromium did not write DevToolsActivePort')
  console.error(`Browser PID ${chrome.pid}; local server ${origin}; CDP ${endpoint}`)
  const fetchLocal = (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(5000) })
  async function evaluateInFreshTab(options) {
    const opened = await fetchLocal(`${endpoint}/json/new?about:blank`, { method: 'PUT' })
    assert(opened.ok, 'Unable to create isolated benchmark page')
    const tab = await opened.json()
    socket = new WebSocket(tab.webSocketDebuggerUrl)
    let commandId = 0
    const cdp = (method, params) => new Promise((resolve, reject) => {
      const id = ++commandId
      const onMessage = ({ data }) => {
        const reply = JSON.parse(data)
        if (reply.id !== id) return
        clearTimeout(timer)
        socket.removeEventListener('message', onMessage)
        if (reply.error || reply.result.exceptionDetails) reject(new Error(JSON.stringify(reply)))
        else resolve(reply.result)
      }
      const timer = setTimeout(() => {
        socket.removeEventListener('message', onMessage)
        reject(new Error(`CDP timed out: ${method}`))
      }, 10000)
      socket.addEventListener('message', onMessage)
      socket.send(JSON.stringify({ id, method, params }))
    })
    try {
      await once(socket, 'open', { signal: AbortSignal.timeout(5000) })
      await cdp('Page.enable', {})
      const loaded = once(socket, 'message', { signal: AbortSignal.timeout(5000) })
      await cdp('Page.navigate', { url: origin })
      // Navigation and the Runtime execution context are asynchronous.
      await loaded
      let ready = false
      const navigationDeadline = Date.now() + 4000
      while (!ready && Date.now() < navigationDeadline) {
        try {
          const reply = await cdp('Runtime.evaluate', { expression: `location.origin === ${JSON.stringify(origin)} && document.readyState === 'complete'`, returnByValue: true })
          ready = reply.result.value
        } catch (error) {
          if (!/context|navigat/iu.test(error.message)) throw error
        }
        if (!ready) await sleep(25)
      }
      assert(ready, 'Benchmark HTML did not finish navigation')
      const expression = `(async () => {
        const rows = await fetch('/test-fixtures/search-local/golden-draft.json').then(response => response.json());
        const { benchmark } = await import('/scripts/search-local/evaluate.mjs');
        return {
          browser: navigator.userAgent, mainThread: window === globalThis, isolated: crossOriginIsolated,
          draft: rows.status, rounds: ${options.rounds}, results: await benchmark(rows.queries, ${JSON.stringify(options)})
        };
      })()`
      const { result } = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      const report = result.value
      assert(report.mainThread && report.isolated && report.results.length === 1, 'One isolated main-thread measurement per page required')
      return { tabId: tab.id, ...report }
    } finally {
      socket.close()
      const closedTab = await fetchLocal(`${endpoint}/json/close/${tab.id}`)
      await closedTab.text()
    }
  }

  const timings = []
  const engines = ['posting-index', 'MiniSearch 7.2.0']
  for (const groupCount of [100, 300, 1000]) {
    for (const engineName of engines) {
      timings.push(await evaluateInFreshTab({ groupCount, engineName, rounds: 3 }))
    }
  }
  const coldProbes = []
  for (const coldProbe of ['stress-common', 'stress-chinese', 'stress-relax']) {
    for (const engineName of engines) {
      coldProbes.push(await evaluateInFreshTab({ groupCount: 1000, engineName, coldProbe, rounds: 1 }))
    }
  }
  console.log(JSON.stringify({ timings, coldProbes }, null, 2))
  const atScale = [...timings, ...coldProbes].flatMap(({ results }) => results).filter(({ size }) => size === 1000)
  if (atScale.some(({ allQueries }) => allQueries.worst.ms >= 16)) process.exitCode = 1

} finally {
  socket?.close()
  if (chrome.exitCode === null && chrome.signalCode === null) {
    const closed = once(chrome, 'exit')
    const forceStop = setTimeout(() => chrome.kill('SIGKILL'), 1000)
    chrome.kill('SIGTERM')
    try { await closed } finally { clearTimeout(forceStop) }
  }
  server.close()
  server.closeAllConnections()
  rmSync(profile, { force: true, recursive: true })
}
