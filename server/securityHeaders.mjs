// Health check S3 (2026-12-09): security response headers on everything the
// Node server answers (API JSON, print HTML, paper assets, audio). The static
// app shell is served by Caddy, which sets the same set plus HSTS
// (deploy/Caddyfile.release). Values follow the OWASP HTTP Headers Cheat
// Sheet and helmet's defaults, narrowed to what EQB needs:
//
// - Framing is limited with CSP `frame-ancestors 'self'`, enforced: the draft
//   workbench and paper pages embed our own print HTML in same-origin iframes.
// - The full content policy ships as Report-Only first. Violations go to
//   POST /api/csp-report, which only counts them (see securityEvents.mjs),
//   so we can tighten it once a few days of reports are clean.

export const CSP_REPORT_PATH = '/api/csp-report'

export const CONTENT_SECURITY_POLICY_REPORT_ONLY = [
  "default-src 'self'",
  "script-src 'self'",
  "script-src-attr 'none'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "frame-src 'self' blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
  `report-uri ${CSP_REPORT_PATH}`,
].join('; ')

export const SECURITY_HEADERS = Object.freeze({
  'content-security-policy': "frame-ancestors 'self'",
  'content-security-policy-report-only': CONTENT_SECURITY_POLICY_REPORT_ONLY,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy': 'camera=(), geolocation=(), microphone=(), payment=(), usb=()',
  'x-permitted-cross-domain-policies': 'none',
})

export function applySecurityHeaders(response) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!response.hasHeader(name)) response.setHeader(name, value)
  }
}

// POST /api/csp-report: drain at most 16 KB, count one violation, answer 204.
// The report body (page URLs, blocked URLs) is never logged.
export function createCspReportRoute({ defineRoute, noteSecurityEvent }) {
  return defineRoute('POST', /^\/api\/csp-report$/, async ({ request, response }) => {
    let size = 0
    await new Promise((resolve) => {
      request.on('data', (chunk) => {
        size += chunk.length
        if (size > 16_384) request.destroy()
      })
      request.on('end', resolve)
      request.on('close', resolve)
      request.on('error', resolve)
    })
    noteSecurityEvent('csp-violation')
    if (!response.headersSent && !response.destroyed) {
      response.writeHead(204)
      response.end()
    }
  })
}
