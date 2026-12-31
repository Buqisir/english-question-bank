// 自己启动 server/api.mjs 的检查，在第一次用到词典接口之前调用。
// 刚启动时词典还在后台加载：受拦的接口（server/paper-dictionary/otterGate.mjs）最多等 2 秒，还没好就回
// 503 DICTIONARY_LOADING 请客户端重试。CI 机器忙时检查会碰上（2026-12-22 71b263838 的 verify-listening-dictation）。
// 只放过这一个 code；加载失败或别的错误照常让检查自己去断言。headers 要带登录 cookie，没登录会先回 401。
export async function waitForDictionary(origin, headers, { limitMs = 60_000 } = {}) {
  const deadline = performance.now() + limitMs
  for (;;) {
    const response = await fetch(`${origin}/api/paper-dictionary/entry?w=town`, { headers })
    const body = await response.json()
    if (response.status === 401) throw new Error('waitForDictionary needs a signed-in cookie')
    if (body.code !== 'DICTIONARY_LOADING') return
    if (performance.now() > deadline) throw new Error(`the dictionary is still loading after ${limitMs / 1000} s`)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}
