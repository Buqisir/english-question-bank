import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { CapabilityPreviewBanner } from '../features/admin/CapabilityPreviewBanner.tsx'
import { SESSION_EXPIRED_EVENT } from '../services/httpClient.ts'
import { OPEN_MODE_USER, startStudyOutbox } from '../services/studyOutbox.ts'
import { AppBootShell } from './AppBootShell.tsx'
import { LoginPage } from './LoginPage.tsx'
import { discardPaperBrowseBoot, finishPaperBrowseBootMe, peekPaperBrowseBootMe, readPaperBrowseTarget } from './paperBrowseBoot.ts'
import { readMotionMs } from '../shared-ui/waitDotsMotion.ts'
import { authLeaseScope, currentAuthGeneration, currentAuthGenerationNumber, fetchMe, invalidateAuthGeneration,
  onAuthChange, SESSION_RECHECK_EVENT, type AuthLease, type SessionUser } from './session.ts'

const CurrentUserContext = createContext<SessionUser | null>(null)
export const AuthLeaseContext = createContext<AuthLease | null>(null)

export function useAuthLease() {
  return useContext(AuthLeaseContext)
}

// M0-3 (docs/cuts/m0-3-role-gate/plan.md 2a): the ONLY place that translates
// "open mode" into product semantics. Bootstrap-open mode (empty users table) and
// an authenticated owner both render the full curatorial surface; a member does
// not. Consumers must use this boolean rather than re-deriving it from
// `currentUser === null` (that would misread open mode as "no permissions").
// Defaults to `true` (matches CurrentUserContext's default / pre-M0-2 behavior)
// so any future consumer added before this context reaches its provider fails
// open to the pre-M0-2 single-user shape, not closed to a phantom member view.
const IsOwnerViewContext = createContext<boolean>(true)

// Open-mode consumers (e.g. App.tsx topbar) call this to decide whether to
// render any auth UI at all — it returns null both while loading and in
// bootstrap-open mode, so the default (no context provider reached yet, or
// authRequired: false) safely renders zero auth UI.
export function useCurrentUser(): SessionUser | null {
  return useContext(CurrentUserContext)
}

// M0-3 (plan.md 2a): true for bootstrap-open mode and for an authenticated owner;
// false only for an authenticated member. Use this instead of inspecting
// `useCurrentUser()` for role decisions.
export function useIsOwnerView(): boolean {
  return useContext(IsOwnerViewContext)
}

// 开放模式（authRequired: false，还没有账号的新装 / 验证脚本的临时库）的正面信号（2026-11-16 加）。
// 只有 AuthGate 判定 'open' 时才是 true；没走到 AuthGate 的地方（验收用的单页 harness）默认 false，
// 和上面 IsOwnerViewContext 一样按「单用户 Owner」处理，不会被误当成开放模式。
// 用它而不是 `useCurrentUser() === null`：后者在没有 AuthGate 的 harness 里也是 null。
const IsOpenModeContext = createContext<boolean>(false)

export function useIsOpenMode(): boolean {
  return useContext(IsOpenModeContext)
}

/**
 * 启动壳出了以后至少留 --wait-min-visible（BUB-332，沿用 DESIGN §5 的门槛规则：等 --wait-show-delay 才出，出了至少留 500ms）。
 * 启动壳从页面打开那一刻（performance.now() 的 0 点）开始数，所以按 0 点算它出没出、出了多久。
 * 整卷页不等：它接着画自己的灰块，壳到灰块不算闪，等了只会拖慢开卷。
 */
async function holdBootShell() {
  if (typeof window === 'undefined') return
  if (readPaperBrowseTarget(new URLSearchParams(window.location.search))) return
  const showDelay = readMotionMs('--wait-show-delay')
  const minVisible = readMotionMs('--wait-min-visible')
  if (showDelay === null || minVisible === null) return
  const now = performance.now()
  if (now > showDelay && now < showDelay + minVisible) {
    await new Promise((resolve) => window.setTimeout(resolve, showDelay + minVisible - now))
  }
}

// 401 之后等多久再核登录状态（见 onExpired）。只是让同一次 401 引起的别的核对先走，老师察觉不到。
const EXPIRY_RECHECK_DELAY_MS = 100

type GateState =
  | { status: 'loading' }
  | { status: 'open'; lease: AuthLease }
  | { status: 'authenticated'; user: SessionUser; lease: AuthLease }
  | { status: 'unauthenticated'; expired?: boolean }

// Single mount point for the whole app's auth boundary (plan.md decision 7 /
// pa.md MF-3): wraps `<App />` at the createRoot().render() call in
// main.tsx, so the whole app sits behind this gate — it must show the login
// page rather than content when forced mode is on and the visitor has no
// session.
// reading-analysis-retire (2026-07-16): this gate used to also wrap a
// second RootComponent branch (`ReadingAnalysisDemoRoute`, mounted on
// `?view=reading-analysis`). That branch and its route parser are retired;
// main.tsx now self-heals the old URL to the home route before render, so
// `<App />` is the only child this gate ever wraps.
export function AuthGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>({ status: 'loading' })
  const confirmedLease = useRef<AuthLease | null>(null)

  useEffect(() => {
    let revision = 0
    let checking = false
    let focusPending = false
    // 某个接口回了 401（BUB-332）：这次核对如果确认已经掉线，登录页顶上说「登录已过期」。
    let expiryPending = false
    // 收到 401 时的核对序号：只有这之后发出的核对，才能说明「过期提示」已经不需要了。
    let expiryRevision = 0

    async function checkSession(hideCurrentView: boolean, initial = false) {
      const request = ++revision
      const generation = currentAuthGeneration()
      checking = true
      focusPending = false
      if (hideCurrentView) setState({ status: 'loading' })
      try {
        // Skip the effect instance that StrictMode synchronously retires.
        await Promise.resolve()
        if (request !== revision || generation.aborted) return
        const me = await ((initial && peekPaperBrowseBootMe()) || fetchMe(generation))
        if (initial) await holdBootShell()
        if (request !== revision || focusPending || generation.aborted) return
        finishPaperBrowseBootMe()
        const generationNumber = currentAuthGenerationNumber()
        const candidate: AuthLease | null = !me.authRequired
          ? { authMode: 'open', user: null, generation, generationNumber }
          : me.user ? { authMode: 'enforced', user: me.user, generation, generationNumber } : null
        const prior = confirmedLease.current
        if (prior?.generation === generation && authLeaseScope(prior) !== authLeaseScope(candidate)) {
          invalidateAuthGeneration()
        }
        const current = currentAuthGeneration()
        const lease = candidate && (prior?.generation === current && authLeaseScope(prior) === authLeaseScope(candidate)
          ? prior : { ...candidate, generation: current, generationNumber: currentAuthGenerationNumber() })
        confirmedLease.current = lease
        if (!lease) {
          discardPaperBrowseBoot()
          setState({ status: 'unauthenticated', expired: expiryPending })
        } else if (lease.authMode === 'open') {
          setState({ status: 'open', lease })
        } else {
          if (lease.user.accountKind === 'import_agent') discardPaperBrowseBoot()
          setState({ status: 'authenticated', user: me.user ?? lease.user, lease })
        }
        if (request > expiryRevision) expiryPending = false
      } catch {
        if (request > expiryRevision) expiryPending = false
        // A failed background check must preserve the teacher's current work.
        if (request === revision && !focusPending && !generation.aborted && hideCurrentView) {
          discardPaperBrowseBoot()
          setState({ status: 'unauthenticated' })
        }
      } finally {
        if (request === revision) {
          if (focusPending) void checkSession(hideCurrentView)
          else checking = false
        }
      }
    }

    const refresh = () => { void checkSession(true) }
    const onFocus = () => {
      // The in-flight response may predate the session change while away.
      if (checking) focusPending = true
      else void checkSession(false)
    }
    // 不直接换登录页：先核一次登录状态，个别接口回 401 但会话还在时不打断老师。
    // 稍等一下再核：整卷页、听力题本收到 401 自己也会叫 refreshSession，那次核对已经够了，不重复问 /api/auth/me。
    const onExpired = () => {
      expiryPending = true
      const seen = revision
      expiryRevision = revision
      window.setTimeout(() => { if (revision === seen) onFocus() }, EXPIRY_RECHECK_DELAY_MS)
    }
    const unsubscribe = onAuthChange(refresh)
    window.addEventListener(SESSION_RECHECK_EVENT, onFocus)
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired)
    window.addEventListener('focus', onFocus)
    void checkSession(true, true)

    return () => {
      revision += 1
      unsubscribe()
      window.removeEventListener(SESSION_RECHECK_EVENT, onFocus)
      window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired)
      window.removeEventListener('focus', onFocus)
    }
  }, [])

  // 学习记录待发箱（BUB-654）：没发出去的作答、听写、复习在这里补发，不挂在某一页；换了人只发现在这个人的。
  // layout effect 先于页面的 effect：页面进来读数据前，待发箱已经知道是谁。
  const learnerId = state.status === 'authenticated' ? state.user.id : state.status === 'open' ? OPEN_MODE_USER : null
  useLayoutEffect(() => startStudyOutbox(learnerId), [learnerId])

  if (state.status === 'loading') {
    // 和 index.html 里的启动壳同一个样子（BUB-332）：入口代码到了、登录还在核对时接着显示，不闪白。
    return <AppBootShell />
  }

  if (state.status === 'unauthenticated') {
    return <LoginPage expired={state.expired === true} />
  }

  const currentUser = state.status === 'authenticated' ? state.user : null
  // plan.md 2a: open mode (`state.status === 'open'`) and an owner both render the
  // full surface; only an authenticated member does not.
  const isOwnerView = state.status !== 'authenticated' || state.user.role === 'owner'
  return (
    <CurrentUserContext.Provider value={currentUser} key={state.lease.generationNumber}>
      <IsOwnerViewContext.Provider value={isOwnerView}>
        <IsOpenModeContext.Provider value={state.status === 'open'}>
          <AuthLeaseContext.Provider value={state.lease}>
            {currentUser?.preview ? <CapabilityPreviewBanner label={currentUser.preview.label} /> : null}
            {children}
          </AuthLeaseContext.Provider>
        </IsOpenModeContext.Provider>
      </IsOwnerViewContext.Provider>
    </CurrentUserContext.Provider>
  )
}
