// 找题页的搜索记录（BUB-631）：POST /api/search/log。发出去就不管了，失败不影响找题，也不打扰老师。
import { apiFetch, apiPath } from './httpClient.ts'
import type { SearchLogEntry } from '../concierge/searchTrail.ts'

export function sendSearchLog(entry: SearchLogEntry): void {
  void apiFetch(apiPath('/api/search/log'), {
    body: JSON.stringify(entry),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
    keepalive: true,
  }).catch(() => {})
}
