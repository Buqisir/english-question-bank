// Hashing the renderer tree reads the whole built app (~250 MB) synchronously and stalls every
// request. A production process serves one sealed release directory and restarts on each
// deploy, so it hashes once; development keeps rehashing to record new submissions.
// This is only historical receipt identity. Eligibility uses the independently
// computed server target in reviewBuildIdentity.mjs and persisted compatibility.
//
// BUB-476 (2026-12-11): the one production hash ran on the API main thread inside the first
// Review request after every restart (GET pending-publication / agent paper detail / the
// Review list): 10.4–11.4 s event-loop stalls in the production log. `ready()` now hashes the
// same files off the main thread (`computeAsync`, a worker) and fills the same once-per-process
// value; the API starts it at boot and lets staff requests wait for it without blocking the loop.
// The synchronous getter keeps its old behavior as a fallback for any caller that comes first.
export function rendererBuildIdProvider({ explicitBuildId, production, compute, computeAsync = null }) {
  if (explicitBuildId) return explicitBuildId
  if (!production) return compute
  let releaseBuildId = null
  let pending = null
  const provider = () => (releaseBuildId ??= compute())
  provider.ready = () => {
    if (releaseBuildId !== null) return Promise.resolve(releaseBuildId)
    pending ??= Promise.resolve()
      .then(() => (computeAsync ? computeAsync() : compute()))
      .then(value => (releaseBuildId ??= value))
      .catch(error => {
        pending = null // A later ready() may retry; the sync getter still works.
        throw error
      })
    return pending
  }
  provider.isReady = () => releaseBuildId !== null
  return provider
}

// 2026-12-15（Owner 报草稿卷页卡）：重启后渲染版本号要在 worker 里算十几秒。以前 Owner 的所有请求都等它，
// 于是重启后打开草稿卷详情、/api/auth/me 都白等 13 s。只有会读导题 Review 库（eligibility 读渲染版本号）的路由才等：
// 导题与 Review 预览、Agent 接口、Agent 令牌管理、Owner 打开卷（带 Review 摘要）。导题 Agent 账号照旧全等。
const REVIEW_STORE_PREFIXES = ['/api/import-', '/api/agent/', '/api/admin/agent-']
export function rendererBuildIdWaitRoute(pathname, session) {
  if (session?.accountKind === 'import_agent') return true
  if (REVIEW_STORE_PREFIXES.some(prefix => String(pathname).startsWith(prefix))) return true
  return session?.role === 'owner' && pathname === '/api/paper-browse/open'
}
