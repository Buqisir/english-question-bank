// 收发 JSON 的两个小函数。
import { readJsonRouteBody } from './router/index.mjs'

export function sendJson(response, status, body) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
  })
  response.end(JSON.stringify(body))
}

export function readJsonBody(request, { maxBytes = 1_000_000 } = {}) {
  return readJsonRouteBody(request, { maxBytes })
}
