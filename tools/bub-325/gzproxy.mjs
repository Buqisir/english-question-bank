// Caddy-like `encode gzip` in front of the API: compress responses the API did not
// already encode. A second Vite (no watcher) on 5310 uses it.
import http from 'node:http'
import { gzipSync } from 'node:zlib'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
http.createServer((req, res) => {
  const up = http.request({ host: '127.0.0.1', port: 9922, path: req.url, method: req.method, headers: req.headers }, r => {
    const chunks = []; r.on('data', c => chunks.push(c)); r.on('end', () => {
      let body = Buffer.concat(chunks); const h = { ...r.headers }
      if (!h['content-encoding'] && /gzip/.test(req.headers['accept-encoding'] || '') && /json|text|multipart|javascript/.test(String(h['content-type'] || '')) && body.length > 1024) {
        body = gzipSync(body); h['content-encoding'] = 'gzip'
      }
      delete h['transfer-encoding']; h['content-length'] = body.length; res.writeHead(r.statusCode, h); res.end(body)
    })
  })
  up.on('error', () => { res.writeHead(502); res.end() })
  req.pipe(up)
}).listen(9933, '127.0.0.1')
process.env.QUESTION_BANK_API_PORT = '9933'
const ROOT = '/home/user/english-question-bank'
const vite = await import(pathToFileURL(path.join(ROOT, 'app/node_modules/vite/dist/node/index.js')).href)
const server = await vite.createServer({ configFile: path.join(ROOT, 'app/vite.config.ts'), root: path.join(ROOT, 'app'),
  logLevel: 'warn', server: { host: '127.0.0.1', port: 5310, strictPort: true, watch: null } })
await server.listen(); console.log('gz rig 5310 -> 9933 -> 9922')
