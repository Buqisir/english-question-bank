// 冷启动的启动壳（BUB-332）：獭石标志加两条灰块。index.html 里有一份一模一样的静态标记，入口代码还没到时就显示；
// 入口代码到了、登录还在核对时 AuthGate 渲染这一份，接得上，不闪白。两份要一起改。
// 样式只在 index.css（入口样式，首屏就有）和 waiting.css（.eqb-skeleton），不新造：
// 整块等 --wait-show-delay（300ms）再出（和 .public-vocabulary-boot-skeleton 同一个门槛动画），出了以后至少留 --wait-min-visible（AuthGate 等）。
export function AppBootShell() {
  return (
    <div className="auth-gate-loading app-boot-shell" role="status" aria-busy="true">
      <span className="visually-hidden">正在打开獭石</span>
      <div className="app-boot-shell-body" aria-hidden="true">
        <img className="app-boot-shell-mark" src="/brand/mark.svg" alt="" />
        <span className="eqb-skeleton app-boot-shell-line" />
        <span className="eqb-skeleton app-boot-shell-line" data-short="" />
      </div>
    </div>
  )
}
