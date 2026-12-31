// In place of Playwright: it signs in and opens the paper's address over HTTP and saves a white picture.
// `waitForFunction` answers from what the site sent, so a page that shows no paper fails here as well.
import { writeFileSync } from 'node:fs'
import { whitePng } from './png.mjs'

function page() {
  let origin, body = '', cookie = ''
  const typed = {}
  const field = selector => /autocomplete="(username|current-password)"/u.exec(selector)[1]
  const shown = selector => body.includes(`autocomplete="${field(selector)}"`)
  return {
    async goto(url) {
      origin = new URL(url).origin
      const response = await fetch(url, { headers: { cookie } })
      body = await response.text()
      return response
    },
    locator: selector => ({
      async waitFor({ state = 'visible' } = {}) { if (shown(selector) !== (state === 'visible')) throw new Error('Timeout') },
      async fill(value) { typed[field(selector)] = value },
      count: async () => Number(shown(selector)),
    }),
    keyboard: { async press() {
      const response = await fetch(`${origin}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: typed.username, password: typed['current-password'] }) })
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? ''
      body = response.ok ? '' : body
      typed.done(response)
    } },
    waitForResponse: () => new Promise(resolve => { typed.done = response => resolve({ ok: () => response.ok, status: () => response.status, url: () => response.url }) }),
    async waitForFunction() { if (body.length <= 2000) throw new Error('Timeout') },
    async waitForTimeout() {},
    async screenshot({ path }) { writeFileSync(path, whitePng({ width: 1280, height: 3000 })) },
  }
}
export const chromium = { launch: async () => ({ newPage: async () => page(), close: async () => {} }) }
export default { chromium }
