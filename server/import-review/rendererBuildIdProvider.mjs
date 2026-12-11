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
