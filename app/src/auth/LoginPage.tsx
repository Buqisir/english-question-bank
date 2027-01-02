import { useEffect, useState, type FormEvent } from 'react'
import './LoginPage.css'
import { login } from './session.ts'
import { ApiError } from '../services/httpClient.ts'
import { connectionErrorText, SESSION_EXPIRED_TEXT } from '../features/shared/errorCopy.ts'
import { Button } from '../shared-ui/Button.tsx'
import { usePageName } from '../components/documentTitle.ts'
import otterSvg from './login-otter.svg?raw'

/* 08 雾海（BRAND.md §4.7）：雾是背景图，海獭内联。
   淡入只在这台设备第一次打开登录页时出现，之后直接静态出场（BRAND.md 第 130 条）。 */
const MIST_SRC = '/brand/login-mist.svg'
const DRAWN_KEY = 'eqb.login.otterDrawn'

function hasDrawnBefore(): boolean {
  try {
    return window.localStorage.getItem(DRAWN_KEY) !== null
  } catch {
    return true
  }
}

function MistScene() {
  const [drawing] = useState(() => !hasDrawnBefore())
  // 记号在挂载后再写：StrictMode 会把 useState 初始化跑两遍。
  useEffect(() => {
    try {
      window.localStorage.setItem(DRAWN_KEY, '1')
    } catch {
      // 无痕模式写不进去也无妨，最多每次都淡入一遍。
    }
  }, [])
  return (
    <div className="login-scene-frame" aria-hidden="true">
      <div className="login-scene">
        <img className="login-mist" src={MIST_SRC} alt="" />
        <div className="login-otter-sway">
          <div
            className={drawing ? 'login-otter is-drawing' : 'login-otter'}
            dangerouslySetInnerHTML={{ __html: otterSvg }}
          />
        </div>
      </div>
    </div>
  )
}

// expired：某个接口回了 401、AuthGate 核实已经掉线（BUB-332）。登录成功后整页重载，地址没变，回到原来那页。
export function LoginPage({ expired = false }: { expired?: boolean }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [passwordShown, setPasswordShown] = useState(false)
  usePageName('登录')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting) return
    setError(null)
    setSubmitting(true)
    // 提交时收回成圆点：浏览器按密码框存密码，等的时候也不把密码晾在屏幕上。
    setPasswordShown(false)
    try {
      await login(username, password)
      // Simplest correct option: full reload re-runs AuthGate's fetchMe() and
      // re-mounts the app with fresh session state, avoiding any need to thread
      // login state through the existing (auth-unaware) app reducer.
      window.location.reload()
    } catch (submitError) {
      // 401 是用户名或密码不对；断网和服务器出错分开说（BUB-332），都按 errorCopy 换成中文，不登状态码。
      // 429 是体检 S2 的登录限流：同一账号或同一网络试错太多次。
      setError(submitError instanceof ApiError && submitError.status === 401
        ? '用户名或密码不正确'
        : submitError instanceof ApiError && submitError.status === 429
          ? '尝试次数太多，请过 15 分钟再试'
          : `登录没成功：${connectionErrorText(submitError)}`)
      setSubmitting(false)
    }
  }

  return (
    <main className="login-page">
      <MistScene />
      <div className="login-content">
        <div className="login-brand">
          <img src="/brand/mark.svg" alt="" />
          <img
            className="login-brand-wordmark"
            src="/brand/wordmark-15.png"
            srcSet="/brand/wordmark-15.png 1x, /brand/wordmark.svg 2x"
            width={31}
            height={20}
            alt="獭石"
          />
        </div>
        <section className="login-card" aria-labelledby="login-title">
          <h1 id="login-title">题海三千，只取一瓢</h1>
          <p className="login-subtitle">登录后，接着上次的进度。</p>
          {error
            ? <p className="login-error" role="alert">{error}</p>
            : expired && <p className="login-error" role="status">{SESSION_EXPIRED_TEXT}</p>}
          <form onSubmit={handleSubmit}>
            <div className="login-field">
              <label htmlFor="login-username">用户名</label>
              <input
                id="login-username"
                type="text"
                autoComplete="username"
                placeholder="用户名"
                autoFocus
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                disabled={submitting}
                required
              />
            </div>
            <div className="login-field login-field-password">
              <label htmlFor="login-password">密码</label>
              <input
                id="login-password"
                type={passwordShown ? 'text' : 'password'}
                autoCapitalize="none"
                spellCheck={false}
                autoComplete="current-password"
                placeholder="密码"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                disabled={submitting}
                required
              />
              {/* 显示 / 隐藏密码（BUB-803）。mousedown 拦掉默认：点了焦点还在输入框里，手机键盘不收。 */}
              <Button className="login-password-toggle" tone="subtle" aria-controls="login-password" disabled={submitting}
                aria-label={passwordShown ? '隐藏密码' : '显示密码'}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => setPasswordShown((shown) => !shown)}>
                {passwordShown ? '隐藏' : '显示'}
              </Button>
            </div>
            {/* 胶囊大号 Button（Owner 2026-11-15 定，DESIGN.md §5 Waiting）：样子照原来手写的登录键，
                忙时字不换、宽度不变、字隐去换成所以点，点了不再提交、读屏念「忙」。
                类名 login-submit 留着给 smoke / 截图脚本认（scenarios.mjs、smoke-golden-path.mjs 等）。 */}
            <Button className="login-submit" type="submit" tone="solid" size="pill" busy={submitting}>
              登录
            </Button>
          </form>
        </section>
        <p className="login-footer-hint">账号需邀请开通 · eqbank.cc</p>
      </div>
    </main>
  )
}
