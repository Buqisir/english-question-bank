// BUB-323 B2: one classification for "try again may work" failures on every
// route that renders through the shared Chromium (draft preview/export, My Space
// save, /api/exports, import-review PDF, vocabulary PDF). Before, only the draft
// routes mapped these to 503 + Chinese + retryable; the others answered 400 or
// 500 with the English Playwright/renderer message.
//
// Only typed signals count (the renderer's RENDER_TIMEOUT, Playwright's
// TimeoutError, SQLite busy/locked) plus Playwright's fixed "closed" phrases.
// Everything else returns null and keeps the route's existing handling.

import { logError } from './observability.mjs'

export const TRANSIENT_ERROR_TEXT = {
  RENDER_TIMEOUT: '排版超时了，稍后再试',
  RENDERER_DISCONNECTED: '排版服务刚断开了，稍后再试',
  DATABASE_BUSY: '数据库正忙，稍后重试',
  RENDERER_BUSY: '排版的人有点多，稍后再试',
  RENDERER_CANCELLED: '请求已取消',
}

export function transientErrorCode(error) {
  const message = error instanceof Error ? error.message : String(error)
  if (error?.code === 'RENDER_TIMEOUT' || error?.name === 'TimeoutError') return 'RENDER_TIMEOUT'
  // B9: the shared Chromium queue refused or dropped a ticket before it ran.
  if (error?.code === 'RENDERER_BUSY' || error?.code === 'RENDERER_CANCELLED') return error.code
  if (/Target page, context or browser has been closed|Browser has been closed|browser has disconnected|Target closed/i.test(message)) {
    return 'RENDERER_DISCONNECTED'
  }
  if (error?.errcode === 5 || error?.errcode === 6 || error?.code === 'SQLITE_BUSY' || error?.code === 'SQLITE_LOCKED'
    || /database is locked|database is busy|database table is locked/.test(message)) return 'DATABASE_BUSY'
  return null
}

// Which step timed out: the renderer tags its own timeouts (`renderStep`:
// fonts, pagedjs); a Playwright TimeoutError names its call ("page.setContent:
// Timeout 30000ms exceeded").
export function renderStepOf(error) {
  if (error?.renderStep) return error.renderStep
  if (error?.name === 'TimeoutError') {
    const call = /^([a-zA-Z]+\.[a-zA-Z]+):/.exec(String(error.message || ''))
    return call ? `playwright:${call[1]}` : 'playwright'
  }
  return undefined
}

/**
 * `{ status: 503, body }` for a transient failure, or null. Logs the original
 * error server-side (the teacher only sees the fixed Chinese text), so a real
 * bug such as our own code closing a page early is not hidden by "稍后再试".
 */
export function transientErrorResponse(error, { lane } = {}) {
  const code = transientErrorCode(error)
  if (!code) return null
  const step = code === 'RENDER_TIMEOUT' ? renderStepOf(error) : undefined
  logError('transient-error', error, { transient: code, ...(lane ? { lane } : {}), ...(step ? { renderStep: step } : {}) })
  return { status: 503, body: { error: TRANSIENT_ERROR_TEXT[code], code, retryable: true } }
}
